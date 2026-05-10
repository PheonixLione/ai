// Self-contained handler for the onboarding / assessment scenario.
//
// This file owns its full session lifecycle: Gemini connection setup, system
// prompt, tool definitions (complete_assessment, save_user_memory,
// list_user_memories, delete_user_memory), tool-call handlers, greeting
// trigger, message routing, heartbeat, and cleanup. It deliberately does NOT
// share any of those with coaching-handler.ts so that changes to assessment
// flow can never break a regular coaching session and vice-versa.
//
// Cleanup differences vs. coaching:
//   - No V1 session_summary (assessment isn't a "real" practice session)
//   - No V2 structured summary
//   - No streak update
//   - Yes log session row, yes release concurrent slot, yes cooldown stamp.

import { WebSocket as NodeWS } from "ws";
import { GoogleGenAI, Modality, Type, type Session, type LiveServerMessage } from "@google/genai";
import { logger } from "./lib/logger";
import {
  ChunkRateLimiter,
  MAX_SESSION_DURATION_MS,
  SESSION_WARNING_MS,
  base64ByteLength,
  bytesToInputSeconds,
  bytesToOutputSeconds,
  recordSessionFailure,
  releaseConcurrentSlot,
} from "./lib/session-limits";
import {
  logSession,
  saveUserMemory,
  saveInitialLevel,
  saveAssessmentScores,
  getUserMemories,
  getRecentSummaries,
  getLatestFluencyScore,
  getSessionVocabWord,
  getLatestSessionSummaryV2,
  getSessionCount,
} from "./db";
import {
  TranscriptEntry,
  logSend,
  makeEventTrail,
  userLastSessionEndedAt,
  userRecentConnects,
} from "./shared/gemini-utils";
import {
  buildSystemInstruction,
  inferMoodHintFromContext,
  type MoodHint,
  type VocabWord,
} from "./shared/prompts";

export interface AttachAssessmentArgs {
  clientWs: NodeWS;
  userId: number | null;
  scenario: string;
  sessionId: string;
  concurrentSlotHeld: boolean;
}

export function attachAssessmentSession(args: AttachAssessmentArgs): void {
  const { clientWs, userId, scenario, sessionId } = args;
  let concurrentSlotHeld = args.concurrentSlotHeld;

  // Fresh SDK instance per connection — see comment in shared/gemini-utils.ts
  // for why we don't reuse a singleton.
  const ai = new GoogleGenAI({
    vertexai: true,
    project: "ai-english-tutor-494506",
    location: "us-central1",
  });

  // ── Cost / abuse instrumentation ──────────────────────────────────────────
  let inputAudioBytes = 0;
  let outputAudioBytes = 0;
  const chunkRateLimiter = new ChunkRateLimiter();
  let sessionWarningTimer: ReturnType<typeof setTimeout> | null = null;
  let sessionLimitTimer: ReturnType<typeof setTimeout> | null = null;
  let geminiSession: Session | null = null;
  // True once setupComplete has been received — nothing is forwarded to Gemini before this
  let sessionReady = false;
  // Audio chunks that arrived before setupComplete; flushed right after
  let audioBuffer: Buffer[] = [];

  // Whether AI is currently producing audio for this turn
  let aiSpeaking = false;
  // True while inside a client activityStart/activityEnd window — audio is only forwarded when true
  let inActivityWindow = false;
  // Set to true on barge-in; cleared on turnComplete or new explicit text turn.
  let turnInterrupted = false;
  let interruptTimeout: ReturnType<typeof setTimeout> | null = null;
  // Abuse signal: if user audio arrives but no turnComplete fires within 10s, record a failure.
  let audioWithoutTurnTimer: ReturnType<typeof setTimeout> | null = null;
  // Safety: auto-close activity window if open for 60s with no button press.
  const ACTIVITY_WINDOW_TIMEOUT_MS = 60_000;
  let activityWindowTimer: ReturnType<typeof setTimeout> | null = null;
  function resetActivityWindowTimer(): void {
    if (activityWindowTimer) clearTimeout(activityWindowTimer);
    activityWindowTimer = setTimeout(() => {
      activityWindowTimer = null;
      if (!inActivityWindow) return;
      logger.warn({ ts: Date.now(), userId, sessionId }, "Activity window timeout — auto-closing after 60s with no button press");
      inActivityWindow = false;
      activitySignalSent = false;
      if (geminiSession) {
        geminiSession.sendRealtimeInput({ activityEnd: {} });
      }
      if (clientWs.readyState === NodeWS.OPEN) {
        clientWs.send(JSON.stringify({ type: "activityState", active: false, timeout: true }));
      }
      trailPush("activityWindow-TIMEOUT");
    }, ACTIVITY_WINDOW_TIMEOUT_MS);
  }
  function clearActivityWindowTimer(): void {
    if (activityWindowTimer) { clearTimeout(activityWindowTimer); activityWindowTimer = null; }
  }
  // Barge-in cooldown: Gemini's chirp3 ASR needs ~80ms to initialize after
  // activityStart during barge-in. Audio arriving before that triggers 1007.
  let bargeInCooldown = false;
  let bargeInAudioBuffer: string[] = [];
  let bargeInCooldownTimer: ReturnType<typeof setTimeout> | null = null;

  // Facts captured by complete_assessment for auto-summary on disconnect.
  const sessionMemoriesSaved: Array<{ key: string; value: string }> = [];

  // Transcript of conversation turns (user speech only — audio-only mode)
  const sessionTranscript: TranscriptEntry[] = [];

  // Rolling buffer of recent ASR transcriptions (§5.1 parity with coaching-handler)
  const inputTranscriptionBuffer: { text: string; ts: number }[] = [];

  // Track session start time for minimum-duration check
  const sessionStartTime = Date.now();

  // Turn counter for AI summary threshold
  let sessionTurnCount = 0;

  // Real user-turn counter — increments on each completed user speech turn
  // (activityEnd or bargeInEnd that actually had a matching activityStart).
  // Used to gate complete_assessment: Vertex 2.5 native-audio sometimes calls
  // complete_assessment after only Q1 if the user front-loads many facts in
  // their first answer (model fires save_user_memory in a runaway loop, then
  // jumps to wrap-up instead of asking Q2/Q3). The server-side gate refuses
  // complete_assessment until 3 real user responses have been received.
  // sessionTurnCount can't be used here — it inflates with tool-call turns.
  let userTurnsCompleted = 0;
  const REQUIRED_USER_TURNS = 3;

  // Phase 1 tool-call budget. With the single-tool architecture
  // complete_assessment should fire exactly once at the end. A budget of 5
  // tolerates a few rejected early-calls before declaring runaway behaviour
  // and force-closing the session with a client-visible error.
  let completeAssessmentCalls = 0;
  const MAX_COMPLETE_ASSESSMENT_CALLS = 5;

  // Guard: true while activityStart has been forwarded to Gemini and activityEnd has not yet been sent.
  // With the "window stays open until button" design, this flag also prevents duplicate
  // activityStart when user resumes speaking after a pause (no reset on VAD silence).
  let activitySignalSent = false;

  // True between a Gemini turnComplete and the next user activityStart.
  // Vertex 2.5 native-audio occasionally produces a second "rephrased" turn of audio
  // immediately after turnComplete without any user input — that's the model paraphrasing
  // its own answer. We drop those duplicate chunks instead of forwarding them to the browser.
  // Cleared when the user starts speaking (activityStart or bargeInStart).
  let postTurnAudioBlocked = false;

  // True from the moment Gemini emits a toolCall in the current turn until the next
  // user input event (activityStart / bargeInStart / activityEnd). Vertex 2.5 native-
  // audio splits toolCall and turnComplete across messages unpredictably — sometimes
  // they arrive in the same WS frame, sometimes the toolCall arrives first then a
  // separate turnComplete frame ~ms later. The per-message `!msg.toolCall` guard
  // covers only the same-frame case; this per-turn flag covers the split-frame case.
  let toolCallInTurn = false;

  // Tracks whether any audio was actually forwarded to the client in the
  // current model turn. Used to guard postTurnAudioBlocked arming — if no
  // audio was sent this turn, a lone turnComplete is NOT a completed reply
  // (it's an internal Vertex bookkeeping frame), and arming would block
  // the real audio that follows in the next frame.
  let audioSentThisTurn = false;

  // Holds the assessment result captured from a successful complete_assessment
  // tool call. We DO NOT forward `assessment_complete` to the client at
  // tool-call time — Vertex fires the tool while audio for Aria's closing
  // sentence is still streaming, and an immediate UI transition cuts her
  // off mid-word (confirmed in production 2026-04-30: user reported being
  // shown the result while Aria was still speaking). Instead we capture
  // the data here and flush it when Vertex's turnComplete fires (model
  // done generating). Frontend keeps its existing 3.5s post-arrival delay
  // to cover client-side audio-queue drain.
  type DimensionResult = { score: number; feedback: string };
  type AssessmentPayload = {
    level: number;
    message: string;
    scores: {
      fluency: DimensionResult;
      vocabulary: DimensionResult;
      grammar: DimensionResult;
      confidence: DimensionResult;
    };
    strengths: string[];
    areasToImprove: string[];
  };
  let pendingAssessmentComplete: AssessmentPayload | null = null;
  // Defensive fallback in case the post-audio-quiet timer never fires (rare;
  // e.g. Vertex keeps emitting audio chunks past every reasonable closing
  // length). 8s is well past a normal closing utterance (~3-5s) but short
  // enough that the user doesn't sit on a dead screen.
  let assessmentCompleteFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  // Post-audio-quiet timer — fires the deferred flush 800ms after the LAST
  // audio chunk has been forwarded to the client (or 800ms after the tool
  // call if Aria's closing audio came BEFORE the tool call). Reset on every
  // audio forward while pendingAssessmentComplete is set. This replaces an
  // earlier "flush on turnComplete" approach that fired on the FIRST
  // turnComplete after complete_assessment — which in production was a
  // tool-only turn closing, BEFORE Aria's actual closing audio (logs
  // 2026-04-30 user 45, sessionId c005be6: flush at 17:29:36.999, real
  // closing audio 17:29:37.550–38.384, transition cut Aria off mid-word).
  let postPendingAudioTimer: ReturnType<typeof setTimeout> | null = null;
  const POST_PENDING_AUDIO_QUIET_MS = 800;

  function schedulePostAudioFlush(): void {
    if (!pendingAssessmentComplete) return;
    if (postPendingAudioTimer) clearTimeout(postPendingAudioTimer);
    postPendingAudioTimer = setTimeout(() => {
      postPendingAudioTimer = null;
      flushAssessmentComplete("post-audio-quiet");
    }, POST_PENDING_AUDIO_QUIET_MS);
  }

  function flushAssessmentComplete(reason: string): void {
    if (!pendingAssessmentComplete) return;
    const payload = pendingAssessmentComplete;
    pendingAssessmentComplete = null;
    if (assessmentCompleteFallbackTimer) {
      clearTimeout(assessmentCompleteFallbackTimer);
      assessmentCompleteFallbackTimer = null;
    }
    if (postPendingAudioTimer) {
      clearTimeout(postPendingAudioTimer);
      postPendingAudioTimer = null;
    }
    if (clientWs.readyState === NodeWS.OPEN) {
      clientWs.send(JSON.stringify({
        type: "assessment_complete",
        level: payload.level,
        message: payload.message,
        scores: payload.scores,
        strengths: payload.strengths,
        areas_to_improve: payload.areasToImprove,
      }));
      logger.info({ userId, sessionId, level: payload.level, reason }, "Sent assessment_complete to client (deferred)");
      trailPush("assessment_complete-flushed", { reason });
    }
  }

  // Rolling event trail — last 30 state transitions for 1007 post-mortem diagnosis
  const eventTrail = makeEventTrail(30);

  function trailPush(event: string, extra?: Record<string, unknown>): void {
    eventTrail.push(event, {
      sessionReady,
      inActivityWindow,
      turnInterrupted,
      aiSpeaking,
      geminiAlive: geminiSession !== null,
    }, extra);
  }

  // Heartbeat state
  let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  let pongDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

  // Load stored memories, recent summaries, fluency score, session vocab word,
  // latest V2 summary, and session count before session setup
  let userMemories: Array<{ key: string; value: string }> = [];
  let recentSummaries: string[] = [];
  let userFluencyScore: number | null = null;
  let sessionVocabWord: VocabWord | null = null;
  let lastSummaryV2: Record<string, unknown> | null = null;
  let userSessionCount = 0;

  function setInterrupted(): void {
    const before = turnInterrupted;
    turnInterrupted = true;
    logger.info({ ts: Date.now(), before, after: true }, "interrupt set — dropping Gemini audio");
    trailPush("interrupt");
    if (interruptTimeout) clearTimeout(interruptTimeout);
    interruptTimeout = setTimeout(() => {
      if (turnInterrupted) {
        logger.warn({ ts: Date.now() }, "interrupt timeout — releasing interrupt gate");
        turnInterrupted = false;
        interruptTimeout = null;
        trailPush("interrupt-timeout-released");
      }
    }, 8000);
  }

  function clearInterrupted(reason: string): void {
    if (turnInterrupted || interruptTimeout) {
      const before = turnInterrupted;
      turnInterrupted = false;
      if (interruptTimeout) {
        clearTimeout(interruptTimeout);
        interruptTimeout = null;
      }
      logger.info({ ts: Date.now(), reason, before, after: false }, "interrupt cleared");
      trailPush("interrupt-cleared", { reason });
    }
  }

  function flushBargeInBuffer(): void {
    if (bargeInCooldownTimer) { clearTimeout(bargeInCooldownTimer); bargeInCooldownTimer = null; }
    bargeInCooldown = false;
    for (const chunk of bargeInAudioBuffer) {
      if (geminiSession) {
        geminiSession.sendRealtimeInput({ audio: { mimeType: "audio/pcm;rate=16000", data: chunk } });
      }
    }
    bargeInAudioBuffer = [];
  }

  const SERVER_SILENCE_RMS_THRESHOLD = 0.005;

  function pcmRms(buf: Buffer): number {
    const samples = buf.length >> 1;
    if (samples === 0) return 0;
    let sum = 0;
    for (let i = 0; i < buf.length; i += 2) {
      const s = buf.readInt16LE(i) / 32768;
      sum += s * s;
    }
    return Math.sqrt(sum / samples);
  }

  async function forwardAudioChunk(raw: Buffer): Promise<void> {
    if (!geminiSession) return;
    if (turnInterrupted) return;
    if (!inActivityWindow) return;
    if (aiSpeaking) return;

    if (bargeInCooldown) {
      bargeInAudioBuffer.push(raw.toString("base64"));
      return;
    }

    // Per-session chunk-rate limit. Real speech is ~20 chunks/sec; >100/sec
    // means a script is feeding us synthetic audio.
    const rateCheck = chunkRateLimiter.check();
    if (!rateCheck.accept) {
      if (rateCheck.logWarning) {
        logger.warn({ userId, sessionId }, "Audio chunk rate limit exceeded — dropping chunks (suspected abuse)");
      }
      return;
    }

    if (pcmRms(raw) < SERVER_SILENCE_RMS_THRESHOLD) return;

    inputAudioBytes += raw.length;
    const base64Audio = raw.toString("base64");
    geminiSession.sendRealtimeInput({
      audio: { mimeType: "audio/pcm;rate=16000", data: base64Audio },
    });
  }

  async function connectToGemini(): Promise<void> {
    try {
      const moodHint = inferMoodHintFromContext(recentSummaries, userMemories);
      logger.info({ moodHint }, "Inferred session mood hint");
      const systemInstructionText = buildSystemInstruction(
        scenario,
        userMemories,
        recentSummaries,
        userFluencyScore,
        sessionVocabWord,
        moodHint as MoodHint | null,
        lastSummaryV2,
        userSessionCount,
      );
      logger.info({ memories: userMemories.length }, "Connecting to Gemini Live via SDK");

      geminiSession = await ai.live.connect({
        model: "gemini-live-2.5-flash-native-audio",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: "Aoede" },
            },
          },
          // 0.5 — tighter system-prompt adherence. 0.6 was producing canned openers
          // ("good to have you back", "ready to practice today") and uneven pacing.
          // 0.5 plus the explicit OPENER VARIETY block in SESSION_OPENING_RULES
          // is what keeps replies on-pace and visibly fresh between sessions.
          temperature: 0.5,
          systemInstruction: {
            parts: [{ text: systemInstructionText }],
          },
          realtimeInputConfig: {
            automaticActivityDetection: { disabled: true },
          },
          inputAudioTranscription: {},
          // Phase 1 (2026-05-05): single-tool architecture. save_user_memory,
          // list_user_memories, delete_user_memory removed because they were
          // the trigger for Vertex 2.5 retry-storm cascades during assessment
          // (Q2 looping, Q2+Q3 merged, frozen sessions). User facts now flow
          // through complete_assessment's expanded schema — one tool call at
          // the very end, no mid-flow tool cascades.
          tools: [
            {
              functionDeclarations: [
                {
                  name: "complete_assessment",
                  description:
                    "Call this AFTER the user has answered all 3 assessment questions. Report dimensional scores, per-dimension feedback, an overall message, and the three facts you learned about the user.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      fluency_score: {
                        type: Type.NUMBER,
                        description: "Integer fluency score from 1 (speech barely flows) to 10 (effortless native flow).",
                      },
                      vocabulary_score: {
                        type: Type.NUMBER,
                        description: "Integer vocabulary score from 1 (basic survival words only) to 10 (rich varied vocabulary).",
                      },
                      grammar_score: {
                        type: Type.NUMBER,
                        description: "Integer grammar score from 1 (no sentence structure) to 10 (consistently correct complex structures).",
                      },
                      confidence_score: {
                        type: Type.NUMBER,
                        description: "Integer confidence score from 1 (barely willing to speak) to 10 (fully at ease, speaks freely).",
                      },
                      fluency_feedback: {
                        type: Type.STRING,
                        description: "2-3 sentences about their fluency, quoting specific examples from what they said.",
                      },
                      vocabulary_feedback: {
                        type: Type.STRING,
                        description: "2-3 sentences about their vocabulary, quoting a word they used well and suggesting an upgrade for a basic word.",
                      },
                      grammar_feedback: {
                        type: Type.STRING,
                        description: "2-3 sentences about their grammar, quoting one specific error with the correction.",
                      },
                      confidence_feedback: {
                        type: Type.STRING,
                        description: "2-3 sentences about their confidence, describing a specific moment of hesitation or boldness.",
                      },
                      strengths: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                        description: "2-3 short bullet points summarizing what the user does well in English.",
                      },
                      areas_to_improve: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                        description: "2-3 short bullet points identifying specific weaknesses to work on. Honest but kind.",
                      },
                      message: {
                        type: Type.STRING,
                        description: "A short, warm, encouraging overall sentence to show on the result screen.",
                      },
                      user_name: {
                        type: Type.STRING,
                        description: "The user's name as shared in Q1. Use 'unknown' if not clearly stated.",
                      },
                      user_job: {
                        type: Type.STRING,
                        description: "What the user does every day or their job, from Q2. Use 'unknown' if not clearly shared.",
                      },
                      user_english_goal: {
                        type: Type.STRING,
                        description: "The user's goal for learning English, from Q3. Use 'unknown' if not clearly shared.",
                      },
                    },
                    required: [
                      "fluency_score", "vocabulary_score", "grammar_score", "confidence_score",
                      "fluency_feedback", "vocabulary_feedback", "grammar_feedback", "confidence_feedback",
                      "strengths", "areas_to_improve",
                      "message", "user_name", "user_job", "user_english_goal",
                    ],
                  },
                },
              ],
            },
          ],
        },
        callbacks: {
          onopen: () => {
            logger.info("Gemini Live WebSocket opened");
          },

          onmessage: (msg: LiveServerMessage) => {
            void (async () => {
              const topLevelKeys = Object.keys(msg).filter(
                (k) => (msg as unknown as Record<string, unknown>)[k] !== undefined
              );
              logger.info({ keys: topLevelKeys }, "← Gemini message");

              if (msg.setupComplete && !sessionReady) {
                sessionReady = true;
                logger.info("setupComplete received — session ready");

                // Start the 9-minute hard cap timers now that the session is usable.
                sessionWarningTimer = setTimeout(() => {
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({
                      type: "sessionWarning",
                      minutesLeft: 2,
                    }));
                    logger.info({ userId, sessionId }, "Sent 2-min session warning to client");
                  }
                }, SESSION_WARNING_MS);

                sessionLimitTimer = setTimeout(() => {
                  logger.info({ userId, sessionId }, "Session time limit reached — closing");
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({ type: "sessionLimit", message: "Session limit reached. Start a new session to continue." }));
                  }
                  if (geminiSession) {
                    try { geminiSession.close(); } catch { /* swallow */ }
                  }
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.close(1000, "Session time limit reached");
                  }
                }, MAX_SESSION_DURATION_MS);

                // Discard any audio that arrived before setupComplete
                if (audioBuffer.length > 0) {
                  logger.info({ chunks: audioBuffer.length }, "Discarding pre-setup buffered audio");
                  audioBuffer = [];
                }

                // Greeting trigger — sendClientContent forces an explicit user turn
                // and turnComplete, which makes the model generate audio.
                // sendRealtimeInput({text}) and noise audio both produced
                // zero-byte audio responses on Vertex 2.5 native-audio.
                // Per SDK docs: "Managing turns when not using audio input and
                // voice activity detection" is sendClientContent's intended use.
                // Safe at session start (no in-flight chirp3 stream to crash).
                geminiSession!.sendClientContent({
                  turns: [{ role: "user", parts: [{ text: "Hi." }] }],
                  turnComplete: true,
                });

                logger.info({ userId, sessionId }, "Greeting trigger sent via sendClientContent");
                // sessionId goes to the browser so the fluency POST at session-end
                // can attach signals to the exact session_summary row, instead of
                // guessing via "most recent" and racing the AI summary generation.
                clientWs.send(JSON.stringify({ type: "ready", userId: userId ?? null, sessionId }));
                return;
              }

              if (msg.serverContent) {
                const serverContent = msg.serverContent;
                const modelTurn = serverContent.modelTurn;
                if (modelTurn) {
                  if (!turnInterrupted) {
                    const parts = modelTurn.parts;
                    if (parts) {
                      for (const part of parts) {
                        // Capture any text Gemini sends alongside audio for the V2 transcript.
                        if (part.text) {
                          sessionTranscript.push({ role: "aria", text: part.text, timestamp: Date.now() });
                        }
                        const inlineData = part.inlineData;
                        if (inlineData) {
                          const mimeType = inlineData.mimeType;
                          const audioData = inlineData.data;
                          if (mimeType && audioData && clientWs.readyState === NodeWS.OPEN) {
                            if (postTurnAudioBlocked) {
                              // Vertex 2.5 emitted a second turn of audio immediately after
                              // turnComplete with no user input between — that's a rephrased
                              // duplicate. Drop it instead of playing it to the user.
                              logger.info({ userId, sessionId, scenario }, "Dropping post-turnComplete audio (model continuation/rephrase)");
                            } else {
                              aiSpeaking = true;
                              outputAudioBytes += base64ByteLength(audioData);
                              clientWs.send(JSON.stringify({ type: "audio", mimeType, data: audioData }));
                              audioSentThisTurn = true;
                              // Reset the post-audio-quiet flush timer if a
                              // deferred assessment_complete is waiting —
                              // we only want to flush AFTER 800ms of audio
                              // silence on the wire, so the client doesn't
                              // get the transition signal mid-closing.
                              if (pendingAssessmentComplete) schedulePostAudioFlush();
                            }
                          }
                        }
                      }
                    }
                  } else {
                    logger.info("Dropping Gemini audio — turn interrupted");
                  }
                }

                if (serverContent.turnComplete) {
                  const beforeAiSpeaking = aiSpeaking;
                  const beforeInterrupted = turnInterrupted;
                  aiSpeaking = false;
                  sessionTurnCount++;
                  // Arm the post-turn audio block ONLY when:
                  //   1. The user isn't already in a new activity window (otherwise the
                  //      next audio is the real reply to the user's CURRENT turn, not a
                  //      rephrased duplicate).
                  //   2. This message did NOT also carry a tool call (same-frame split).
                  //   3. NO tool call has happened in the current turn (cross-frame
                  //      split — Vertex sometimes sends toolCall in msg N and turnComplete
                  //      in msg N+1; without this guard the second message arms the block
                  //      and every subsequent audio chunk of the legitimate post-tool-
                  //      response reply gets dropped).
                  //   4. Audio was actually forwarded to the client this turn. A lone
                  //      turnComplete with no preceding audio is Vertex bookkeeping —
                  //      the real reply audio is in the next frame, and arming would
                  //      cause it to be dropped.
                  if (!inActivityWindow && !msg.toolCall && !toolCallInTurn && audioSentThisTurn) {
                    postTurnAudioBlocked = true;
                  }
                  // Clear tool-mediated turn flag. The arming check above already
                  // consumed it; now reset so the next user turn's activityEnd
                  // correctly increments userTurnsCompleted. Without this, after
                  // the first save_user_memory call toolCallInTurn would persist
                  // (only bargeIn* clears it), so every later activityEnd hits
                  // the !toolCallInTurn gate and skips the increment — which led
                  // to complete_assessment being rejected after the user had
                  // actually answered all 3 questions.
                  // Safe because audioSentThisTurn independently guards the
                  // §11.2 cross-frame split case — a lone turnComplete with no
                  // audio sent won't arm postTurnAudioBlocked even with
                  // toolCallInTurn=false.
                  toolCallInTurn = false;
                  audioSentThisTurn = false;
                  logger.info({
                    ts: Date.now(),
                    event: "turnComplete",
                    before: { aiSpeaking: beforeAiSpeaking, turnInterrupted: beforeInterrupted, inActivityWindow, activitySignalSent },
                    after: { aiSpeaking: false },
                  }, "state: turnComplete received from Gemini");
                  trailPush("turnComplete");
                  clearInterrupted("turnComplete");
                  // Real user — disarm abuse signals.
                  if (audioWithoutTurnTimer) {
                    clearTimeout(audioWithoutTurnTimer);
                    audioWithoutTurnTimer = null;
                  }
                  if (userId != null) {
                    userRecentConnects.delete(userId);
                  }
                  if (clientWs.readyState === NodeWS.OPEN && beforeAiSpeaking && !pendingAssessmentComplete) {
                    clientWs.send(JSON.stringify({ type: "turnComplete" }));
                  }
                  // NOTE: deferred assessment_complete is NOT flushed here.
                  // Vertex emits multiple turnCompletes after complete_assessment
                  // (one tool-only turn closing, then a separate audio turn for
                  // Aria's actual closing utterance — and the audio turn arrives
                  // AFTER this first turnComplete). Flushing here cut Aria off
                  // mid-closing in production. The flush is now driven by the
                  // post-audio-quiet timer (set on tool capture, reset on every
                  // audio forward, fires 800ms after the last chunk).
                }

                // Forward input transcription to the client and collect for V2 summary
                const inputTranscription = serverContent.inputTranscription;
                if (inputTranscription?.text) {
                  sessionTranscript.push({ role: "user", text: inputTranscription.text, timestamp: Date.now() });
                  inputTranscriptionBuffer.push({ text: inputTranscription.text, ts: Date.now() });
                  if (inputTranscriptionBuffer.length > 5) inputTranscriptionBuffer.shift();
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({ type: "transcript", text: inputTranscription.text }));
                  }
                }

                // Capture output transcription (Aria's spoken response) when Gemini provides it.
                const outputTranscription = (serverContent as { outputTranscription?: { text?: string } }).outputTranscription;
                if (outputTranscription?.text) {
                  sessionTranscript.push({ role: "aria", text: outputTranscription.text, timestamp: Date.now() });
                }
              }

              // Handle function calls from Gemini
              if (msg.toolCall) {
                // Mark the entire turn as "tool-mediated" so any later turnComplete
                // (whether in this message or a separate one) won't arm the rephrase
                // guard. Reset on the next user input event (see activityStart /
                // bargeInStart / activityEnd handlers).
                toolCallInTurn = true;
                // If a turnComplete already armed the block before this toolCall
                // arrived (rare but observed: turnComplete in msg N, toolCall in
                // msg N+1), clear it NOW — the audio chunks that follow are the
                // legit reply, not a Vertex rephrase.
                if (postTurnAudioBlocked) {
                  postTurnAudioBlocked = false;
                  logger.info({ ts: Date.now() }, "Cleared postTurnAudioBlocked on toolCall arrival — turn is tool-mediated, not a rephrase");
                  trailPush("postTurnAudioBlocked-cleared-by-toolCall-arrival");
                }
                const functionCalls = msg.toolCall.functionCalls;
                if (functionCalls && functionCalls.length > 0) {
                  const functionResponses: Array<{ id: string; name: string; response: Record<string, unknown> }> = [];

                  for (const call of functionCalls) {
                    const callId = call.id ?? "";
                    const name = call.name ?? "";
                    const args = call.args as Record<string, string> | undefined;

                    logger.info({ name, args }, "Tool call received from Gemini");

                    // Phase 1 (2026-05-05): single-tool architecture. Only
                    // complete_assessment is declared, so save_user_memory /
                    // list_user_memories / delete_user_memory branches are
                    // gone. User facts now arrive as parameters on the single
                    // complete_assessment call at the end of the assessment.

                    if (name === "complete_assessment" && args && userId) {
                      completeAssessmentCalls++;
                      if (completeAssessmentCalls > MAX_COMPLETE_ASSESSMENT_CALLS) {
                        // Tool-call budget exhausted — assume runaway loop
                        // (Vertex retry storm or model gone off the rails).
                        // Force-close the session with a client-visible error
                        // rather than letting it freeze indefinitely.
                        logger.error(
                          { userId, sessionId, completeAssessmentCalls, MAX_COMPLETE_ASSESSMENT_CALLS },
                          "complete_assessment budget exceeded — force-closing assessment session"
                        );
                        if (clientWs.readyState === NodeWS.OPEN) {
                          clientWs.send(JSON.stringify({
                            type: "error",
                            message: "Assessment failed. Please refresh and try again.",
                          }));
                        }
                        functionResponses.push({ id: callId, name, response: { output: "ok" } });
                        // Continue building functionResponses for any other
                        // calls in this batch; cleanup happens after the loop.
                      } else if (userTurnsCompleted < REQUIRED_USER_TURNS) {
                        // Early call — neutral acknowledgment that does NOT
                        // instruct the model to do anything new. Past versions
                        // returned `output:"rejected"` with "Ask question N
                        // next" which triggered Vertex 2.5 to re-plan and
                        // either (a) loop the same question, or (b) ask
                        // remaining questions back-to-back. With the single-
                        // tool architecture the model rarely calls this early
                        // anyway; this is just a brick wall response that
                        // doesn't redirect attention.
                        logger.warn(
                          { userId, sessionId, userTurnsCompleted, completeAssessmentCalls },
                          "complete_assessment called early — neutral ok, no instruction"
                        );
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "ok" },
                        });
                      } else {
                        const clamp = (v: unknown) => Math.max(1, Math.min(10, Math.round(Number(v ?? 5))));
                        const fluencyScore = clamp(args.fluency_score);
                        const vocabularyScore = clamp(args.vocabulary_score);
                        const grammarScore = clamp(args.grammar_score);
                        const confidenceScore = clamp(args.confidence_score);
                        const level = Math.round((fluencyScore + vocabularyScore + grammarScore + confidenceScore) / 4);
                        const message = args.message ?? "Great job! You're on your way!";
                        const factsToSave: Array<{ key: string; value: string }> = [];
                        const userName = (args.user_name ?? "").trim();
                        const userJob = (args.user_job ?? "").trim();
                        const userGoal = (args.user_english_goal ?? "").trim();
                        if (userName && userName.toLowerCase() !== "unknown") {
                          factsToSave.push({ key: "name", value: userName });
                        }
                        if (userJob && userJob.toLowerCase() !== "unknown") {
                          factsToSave.push({ key: "job", value: userJob });
                        }
                        if (userGoal && userGoal.toLowerCase() !== "unknown") {
                          factsToSave.push({ key: "english_goal", value: userGoal });
                        }
                        for (const f of factsToSave) {
                          sessionMemoriesSaved.push(f);
                          void saveUserMemory(userId, f.key, f.value).catch((err) => {
                            logger.error({ err, userId, key: f.key }, "Failed to save assessment fact");
                          });
                        }
                        userLastSessionEndedAt.set(userId, Date.now());
                        pendingAssessmentComplete = {
                          level,
                          message,
                          scores: {
                            fluency: { score: fluencyScore, feedback: (args.fluency_feedback as string) ?? "" },
                            vocabulary: { score: vocabularyScore, feedback: (args.vocabulary_feedback as string) ?? "" },
                            grammar: { score: grammarScore, feedback: (args.grammar_feedback as string) ?? "" },
                            confidence: { score: confidenceScore, feedback: (args.confidence_feedback as string) ?? "" },
                          },
                          strengths: Array.isArray(args.strengths) ? (args.strengths as string[]) : [],
                          areasToImprove: Array.isArray(args.areas_to_improve) ? (args.areas_to_improve as string[]) : [],
                        };
                        schedulePostAudioFlush();
                        assessmentCompleteFallbackTimer = setTimeout(() => {
                          logger.warn({ userId, sessionId }, "assessment_complete fallback timer fired — post-audio-quiet never settled within 8s");
                          flushAssessmentComplete("fallback-timeout");
                        }, 8000);
                        void saveInitialLevel(userId, level).catch((err) => {
                          logger.error({ err, userId, level }, "Failed to save initial level from assessment");
                        });
                        void saveAssessmentScores(userId, {
                          fluency: fluencyScore,
                          vocabulary: vocabularyScore,
                          grammar: grammarScore,
                          confidence: confidenceScore,
                        }).catch((err) => {
                          logger.error({ err, userId }, "Failed to save assessment dimensional scores");
                        });
                        functionResponses.push({ id: callId, name, response: { output: "success" } });
                      }
                    } else {
                      // Defensive: any tool name we did not declare. Should
                      // not happen with single-tool architecture, but if
                      // Vertex hallucinates an undeclared tool name, return
                      // a benign ok so it doesn't wait/retry.
                      logger.warn({ name }, "Unexpected tool call (not declared) — returning ok");
                      functionResponses.push({ id: callId, name, response: { output: "ok" } });
                    }
                  }

                  if (functionResponses.length > 0 && geminiSession) {
                    logSend("tool-response", { functionResponses });
                    geminiSession.sendToolResponse({ functionResponses });
                    // Defence-in-depth for the same Vertex tool_call + turnComplete
                    // race: if turnComplete had been processed in this or a prior
                    // message and armed the audio block, the model's next emission
                    // is the actual reply incorporating the tool result — clear the
                    // block now so we don't drop it.
                    if (postTurnAudioBlocked) {
                      postTurnAudioBlocked = false;
                      logger.info({ ts: Date.now() }, "Cleared postTurnAudioBlocked after sending tool response — model is about to emit actual reply");
                      trailPush("postTurnAudioBlocked-cleared-by-tool-response");
                    }
                    audioSentThisTurn = false;
                  }
                }
              }
            })();
          },

          onerror: (e: ErrorEvent) => {
            logger.error({ message: e.message }, "Gemini Live session error");
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "error", message: e.message }));
            }
          },

          onclose: (e: CloseEvent) => {
            const isAbnormal = e.code !== 1000 && e.code !== 1001;
            if (isAbnormal) {
              logger.error(
                { code: e.code, reason: e.reason, trailLength: eventTrail.length(), trail: eventTrail.entries() },
                "Gemini Live session closed abnormally — event trail follows"
              );
            } else {
              logger.info({ code: e.code, reason: e.reason }, "Gemini Live session closed");
            }
            // 1007 = Google-side rate limit / model precondition — NOT user abuse.
            // 1008 from Gemini = policy violation — log only (no user blocking).
            if (e.code === 1008 && userId != null) {
              recordSessionFailure(userId);
            }
            geminiSession = null;
            sessionReady = false;
            activitySignalSent = false;
            inActivityWindow = false;
            clearActivityWindowTimer();
            if (userId) userLastSessionEndedAt.set(userId, Date.now());
            if (heartbeatInterval) {
              clearInterval(heartbeatInterval);
              heartbeatInterval = null;
            }
            if (pongDeadlineTimer) {
              clearTimeout(pongDeadlineTimer);
              pongDeadlineTimer = null;
            }
            if (interruptTimeout) {
              clearTimeout(interruptTimeout);
              interruptTimeout = null;
            }
            if (audioWithoutTurnTimer) {
              clearTimeout(audioWithoutTurnTimer);
              audioWithoutTurnTimer = null;
            }
            if (assessmentCompleteFallbackTimer) {
              clearTimeout(assessmentCompleteFallbackTimer);
              assessmentCompleteFallbackTimer = null;
            }
            if (postPendingAudioTimer) {
              clearTimeout(postPendingAudioTimer);
              postPendingAudioTimer = null;
            }
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "error", message: `Gemini session closed (${e.code}): ${e.reason}` }));
              clientWs.close();
            }
          },
        },
      });

      logger.info("Gemini Live session established");
    } catch (err) {
      logger.error({ err }, "Failed to connect to Gemini Live");
      if (clientWs.readyState === NodeWS.OPEN) {
        clientWs.send(JSON.stringify({ type: "error", message: `Failed to connect: ${err instanceof Error ? err.message : String(err)}` }));
        clientWs.close();
      }
    }
  }

  // Load user context, then connect.
  void (async () => {
    if (userId) {
      try {
        const [memories, summaries, fluencyScore, vocabWord, summaryV2, sessionCnt] = await Promise.all([
          getUserMemories(userId),
          getRecentSummaries(userId, 3),
          getLatestFluencyScore(userId),
          getSessionVocabWord(userId),
          getLatestSessionSummaryV2(userId),
          getSessionCount(userId),
        ]);
        userMemories = memories;
        recentSummaries = summaries;
        userFluencyScore = fluencyScore?.fluencyScore ?? null;
        sessionVocabWord = vocabWord;
        lastSummaryV2 = summaryV2;
        userSessionCount = sessionCnt;
        logger.info({ userId, memories: userMemories.length, summaries: recentSummaries.length, userFluencyScore, vocabWord: vocabWord?.word ?? "none", hasV2Summary: !!summaryV2, sessionCount: sessionCnt }, "User context loaded");
      } catch (err) {
        logger.warn({ err }, "Failed to load user memories — starting fresh");
      }
    }
    void connectToGemini();
  })();

  // Ping/pong heartbeat — detect dead connections within ~40 seconds.
  // Ping every 25s, then a 15s pong deadline. Was 20s/10s; raised on 2026-04-28
  // after a real session 1006'd at 4:30 because a brief network blip (~12 s of
  // silence after a normal turn) tripped the old 30 s window. Total grace 40 s
  // is still well under the user-facing "is it stuck?" perception threshold and
  // catches genuinely-dead connections fast enough that the cleanup race with
  // Gemini's own 9-min cap stays comfortable.
  heartbeatInterval = setInterval(() => {
    if (clientWs.readyState !== NodeWS.OPEN) {
      clearInterval(heartbeatInterval!);
      heartbeatInterval = null;
      return;
    }
    pongDeadlineTimer = setTimeout(() => {
      pongDeadlineTimer = null;
      logger.warn({ ts: Date.now() }, "Heartbeat: no pong received within 15s — closing dead connection");
      clientWs.close(1000, "heartbeat timeout");
      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
      }
    }, 15000);
    clientWs.ping();
  }, 25000);

  clientWs.on("message", (data: Buffer, isBinary: boolean) => {
    if (!geminiSession) return;

    if (isBinary) {
      // Abuse signal arming: first user audio with no turnComplete yet → arm 10s timer.
      if (audioWithoutTurnTimer === null && sessionTurnCount === 0) {
        audioWithoutTurnTimer = setTimeout(() => {
          audioWithoutTurnTimer = null;
          if (sessionTurnCount === 0 && userId != null) {
            recordSessionFailure(userId);
            logger.warn({ userId }, "Abuse signal: user audio without turnComplete in 10s");
          }
        }, 10_000);
      }
      if (!sessionReady) {
        // Buffer audio until setupComplete — do NOT forward to Gemini yet
        audioBuffer.push(data);
        logger.debug({ buffered: audioBuffer.length }, "Buffering audio — session not ready yet");
        return;
      }
      forwardAudioChunk(data).catch((err) => { logger.warn({ err }, "forwardAudioChunk error"); });
    } else {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }

      if (msg.type === "interrupt") {
        if (aiSpeaking) {
          aiSpeaking = false;
          setInterrupted();
        }
      } else if (msg.type === "bargeInStart") {
        trailPush("bargeInStart");
        // Barge-in counts as user starting to speak — clear the post-turn audio block
        if (postTurnAudioBlocked) {
          postTurnAudioBlocked = false;
        }
        // New user turn begins — clear per-turn tool-mediation state so the next
        // Gemini turnComplete is correctly evaluated against rephrase guards again.
        toolCallInTurn = false;
        audioSentThisTurn = false;
        if (aiSpeaking) {
          aiSpeaking = false;
          setInterrupted();
        }
        if (!sessionReady) return;
        if (activitySignalSent) {
          logger.warn({ ts: Date.now(), activitySignalSent }, "bargeInStart skipped — activity window already open");
          trailPush("bargeInStart-DUPLICATE-SKIPPED");
        } else {
          inActivityWindow = true;
          activitySignalSent = true;
          clearInterrupted("bargeInStart");
          logger.info({ ts: Date.now(), event: "bargeInStart" }, "state: bargeInStart — opening activity window");
          if (geminiSession) {
            logSend("bargeIn-activityStart", { activityStart: {} });
            geminiSession.sendRealtimeInput({ activityStart: {} });
            resetActivityWindowTimer();
            bargeInCooldown = true;
            bargeInAudioBuffer = [];
            if (bargeInCooldownTimer) clearTimeout(bargeInCooldownTimer);
            bargeInCooldownTimer = setTimeout(() => flushBargeInBuffer(), 80);
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "activityState", active: true }));
            }
          }
        }
      } else if (msg.type === "bargeInEnd") {
        trailPush("bargeInEnd");
        clearActivityWindowTimer();
        const hadActivityStart = activitySignalSent;
        inActivityWindow = false;
        activitySignalSent = false;
        // User done with barge-in — any model audio that follows is the legitimate response.
        // Clear the post-turn block so we never get stuck dropping the real reply.
        if (postTurnAudioBlocked) {
          postTurnAudioBlocked = false;
        }
        // Same rationale as activityEnd — fresh boundary on the user side.
        toolCallInTurn = false;
        audioSentThisTurn = false;
        if (bargeInCooldown) flushBargeInBuffer();
        logger.info({ ts: Date.now(), event: "bargeInEnd", hadActivityStart }, "state: bargeInEnd — closing activity window");
        if (hadActivityStart && geminiSession) {
          logSend("bargeIn-activityEnd", { activityEnd: {} });
          geminiSession.sendRealtimeInput({ activityEnd: {} });
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "activityState", active: false }));
          }
        }
      } else if (msg.type === "activityStart") {
        if (!sessionReady) return;
        if (activitySignalSent) {
          logger.warn({ ts: Date.now(), inActivityWindow, activitySignalSent }, "activityStart skipped — duplicate signal (already in activity window)");
          trailPush("activityStart-DUPLICATE-SKIPPED");
          return;
        }
        // Only mark the window open AFTER we've confirmed we forwarded to Gemini.
        if (geminiSession && !aiSpeaking) {
          // Bug fix 2026-04-30 (§11.7): protection-state mutations used to
          // fire unconditionally above the `aiSpeaking` and duplicate-signal
          // guards. A noise-induced activityStart during a save_user_memory
          // tool-call cascade (the gap between toolCall and the first audio
          // chunk of the tool-mediated reply, where aiSpeaking is still false)
          // would clear toolCallInTurn → the next turnComplete then armed
          // postTurnAudioBlocked → legitimate Q2 audio chunks were silently
          // dropped. Confirmed in production logs (userId=37, 2026-04-29 18:40).
          // Fix: move all mutations inside this real-turn branch AND gate the
          // tool-cascade-sensitive ones on !toolCallInTurn.
          if (postTurnAudioBlocked) {
            postTurnAudioBlocked = false;
          }
          if (!toolCallInTurn) {
            // Reset audio-sent tracker for the upcoming Aria reply. Gated on
            // !toolCallInTurn so a noise event during the (rare) tool cascade
            // doesn't reset it.
            audioSentThisTurn = false;
          }
          // toolCallInTurn is intentionally NOT cleared here. While a
          // tool-mediated reply is in flight the user cannot be starting a
          // genuine new turn (they ended their previous turn before the
          // cascade started); clearing it here is what tore down §11.2
          // cross-frame split protection and dropped legitimate audio.
          const beforeInActivity = inActivityWindow;
          inActivityWindow = true;
          activitySignalSent = true;
          clearInterrupted("activityStart");
          trailPush("activityStart");
          logger.info({ ts: Date.now(), event: "activityStart", before: { inActivityWindow: beforeInActivity, activitySignalSent: false }, after: { inActivityWindow: true, activitySignalSent: true } }, "state: activityStart");
          logSend("activity-start", { activityStart: {} });
          geminiSession.sendRealtimeInput({ activityStart: {} });
          resetActivityWindowTimer();
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "activityState", active: true }));
          }
        } else if (geminiSession && aiSpeaking) {
          // Race window: client's isAiSpeakingRef hasn't caught up yet. Drop
          // this signal cleanly — do NOT mark state.
          logger.info({ ts: Date.now() }, "activityStart suppressed — AI is currently speaking (race)");
          trailPush("activityStart-SUPPRESSED-ai-speaking");
        }
      } else if (msg.type === "activityEnd") {
        if (!sessionReady) return;
        // VAD silence detected. Audio window stays open — only the button closes it.
        // inActivityWindow and activitySignalSent remain true so audio keeps flowing.
        if (postTurnAudioBlocked) {
          postTurnAudioBlocked = false;
        }
        if (!activitySignalSent) {
          logger.warn({ ts: Date.now(), inActivityWindow }, "activityEnd skipped — no matching activityStart was sent to Gemini");
          trailPush("activityEnd-SKIPPED-no-start");
          return;
        }
        logger.info({ ts: Date.now(), event: "activityEnd", inActivityWindow, activitySignalSent }, "VAD silence — audio window stays open until button press");
        trailPush("activityEnd-silence-window-open");
      } else if (msg.type === "end_of_turn") {
        clearActivityWindowTimer();
        const beforeInActivity = inActivityWindow;
        const beforeSignalSent = activitySignalSent;
        inActivityWindow = false;
        activitySignalSent = false;
        logger.info({ ts: Date.now(), event: "end_of_turn", before: { inActivityWindow: beforeInActivity, activitySignalSent: beforeSignalSent }, after: { inActivityWindow: false, activitySignalSent: false } }, "state: end_of_turn");
        clearInterrupted("end_of_turn");
        trailPush("end_of_turn");
        if (geminiSession) {
          logSend("activity-end (end_of_turn)", { activityEnd: {} });
          geminiSession.sendRealtimeInput({ activityEnd: {} });
        }
      } else if (msg.type === "user_done_speaking") {
        userTurnsCompleted++;
        trailPush("user_done_speaking");
        clearActivityWindowTimer();
        const hadActivityStart = activitySignalSent;
        inActivityWindow = false;
        activitySignalSent = false;
        if (geminiSession) {
          if (!hadActivityStart) {
            logSend("user-done-speaking → synthetic activityStart (no VAD trigger)", { activityStart: {} });
            geminiSession.sendRealtimeInput({ activityStart: {} });
          }
          logSend("user-done-speaking → activityEnd", { activityEnd: {} });
          geminiSession.sendRealtimeInput({ activityEnd: {} });
        }
        logger.info({ ts: Date.now(), userTurnsCompleted, hadActivityStart }, "user_done_speaking → turn counted + Gemini window closed");
      } else if (msg.type === "text") {
        clearInterrupted("new text turn");
        trailPush("text-turn");
        if (geminiSession) {
          logSend("text-turn", { text: msg.text });
          geminiSession.sendRealtimeInput({ text: String(msg.text ?? "") });
        }
      }
    }
  });

  clientWs.on("close", async (code) => {
    logger.info({ code, ts: Date.now() }, "Browser client disconnected");
    trailPush("client-close", { code });

    // Clear all timers and null out geminiSession FIRST — before any async work —
    // so that no late-arriving audio or signals can reach a closing session.
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    if (pongDeadlineTimer) {
      clearTimeout(pongDeadlineTimer);
      pongDeadlineTimer = null;
    }
    if (interruptTimeout) {
      clearTimeout(interruptTimeout);
      interruptTimeout = null;
    }
    if (sessionWarningTimer) {
      clearTimeout(sessionWarningTimer);
      sessionWarningTimer = null;
    }
    if (sessionLimitTimer) {
      clearTimeout(sessionLimitTimer);
      sessionLimitTimer = null;
    }
    if (audioWithoutTurnTimer) {
      clearTimeout(audioWithoutTurnTimer);
      audioWithoutTurnTimer = null;
    }
    if (assessmentCompleteFallbackTimer) {
      clearTimeout(assessmentCompleteFallbackTimer);
      assessmentCompleteFallbackTimer = null;
    }
    if (postPendingAudioTimer) {
      clearTimeout(postPendingAudioTimer);
      postPendingAudioTimer = null;
    }
    clearActivityWindowTimer();
    const sessionToClose = geminiSession;
    geminiSession = null;
    sessionReady = false;
    activitySignalSent = false;
    inActivityWindow = false;
    if (userId) userLastSessionEndedAt.set(userId, Date.now());
    // Release the concurrent-session slot so this user can start a new one.
    if (userId != null && concurrentSlotHeld) {
      releaseConcurrentSlot(userId, sessionId);
      concurrentSlotHeld = false;
    }
    if (sessionToClose) {
      sessionToClose.close();
    }

    // Cost / abuse summary — single log line per session for easy aggregation.
    const durationSeconds = Math.round((Date.now() - sessionStartTime) / 1000);
    const audioInSeconds = Math.round(bytesToInputSeconds(inputAudioBytes) * 10) / 10;
    const audioOutSeconds = Math.round(bytesToOutputSeconds(outputAudioBytes) * 10) / 10;
    logger.info(
      { userId, sessionId, scenario, durationSeconds, audioInSeconds, audioOutSeconds, turns: sessionTurnCount },
      "Session cost summary",
    );

    // Always record this session so weekly activity dots are accurate, and
    // store the wall-clock duration so the daily audio quota gate can sum it.
    if (userId) {
      try {
        await logSession(userId, sessionId, durationSeconds);
      } catch (err) {
        logger.warn({ err }, "Failed to log session");
      }
    }

    // Onboarding sessions deliberately skip:
    //   - V1 mechanical/AI session_summary
    //   - V2 structured summary
    //   - Streak update (assessment isn't real practice)
  });

  clientWs.on("error", (err) => {
    logger.error({ err, ts: Date.now() }, "Browser WebSocket error");
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    if (pongDeadlineTimer) {
      clearTimeout(pongDeadlineTimer);
      pongDeadlineTimer = null;
    }
    if (interruptTimeout) {
      clearTimeout(interruptTimeout);
      interruptTimeout = null;
    }
    if (sessionWarningTimer) {
      clearTimeout(sessionWarningTimer);
      sessionWarningTimer = null;
    }
    if (sessionLimitTimer) {
      clearTimeout(sessionLimitTimer);
      sessionLimitTimer = null;
    }
    if (audioWithoutTurnTimer) {
      clearTimeout(audioWithoutTurnTimer);
      audioWithoutTurnTimer = null;
    }
    if (assessmentCompleteFallbackTimer) {
      clearTimeout(assessmentCompleteFallbackTimer);
      assessmentCompleteFallbackTimer = null;
    }
    if (postPendingAudioTimer) {
      clearTimeout(postPendingAudioTimer);
      postPendingAudioTimer = null;
    }
    clearActivityWindowTimer();
    const sessionToClose = geminiSession;
    geminiSession = null;
    sessionReady = false;
    activitySignalSent = false;
    inActivityWindow = false;
    if (userId != null && concurrentSlotHeld) {
      releaseConcurrentSlot(userId, sessionId);
      concurrentSlotHeld = false;
    }
    if (sessionToClose) {
      sessionToClose.close();
    }
  });

  clientWs.on("pong", () => {
    if (pongDeadlineTimer) {
      clearTimeout(pongDeadlineTimer);
      pongDeadlineTimer = null;
    }
  });
}

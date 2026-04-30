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
  getUserMemories,
  deleteUserMemory,
  saveInitialLevel,
  getRecentSummaries,
  getLatestFluencyScore,
  getSessionVocabWord,
  getLatestSessionSummaryV2,
  getSessionCount,
} from "./db";
import {
  MEMORY_KEY_ALLOWLIST,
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

  // Facts saved via save_user_memory this session — used for auto-summary on disconnect
  const sessionMemoriesSaved: Array<{ key: string; value: string }> = [];
  // Set of keys already saved in this session — used to dedup save_user_memory.
  // Without this the model fires save_user_memory many times in a row for facts
  // it has already saved (especially in onboarding where the user often shares
  // many facts in one breath). Each duplicate adds latency and confuses the model
  // into looping. With this set, the second call for the same key returns a clear
  // "already saved" rejection so the model stops retrying.
  const sessionSavedKeys = new Set<string>();
  // Per-Aria-turn save count — caps how many save_user_memory calls can succeed
  // between two activity windows (i.e. inside a single Aria reply). Reset on
  // each user activityStart. Onboarding is especially prone to runaway saves
  // when the user dumps many facts in one answer; the cap forces Aria to pick
  // her battles instead of trying to capture every stated fact at once.
  //
  // Assessment uses 1 (lower than coaching's 2). Production logs (2026-04-29)
  // showed Vertex 2.5 firing 4 save_user_memory calls after Q1 — 2 actual
  // saves + 2 silently-absorbed cap rejections — adding 150-300 ms of
  // tool-roundtrip latency before Aria moved on to ask Q2. With the cap at 1
  // and the system prompt now explicitly saying "save EXACTLY 1 fact per
  // question (name after Q1, job after Q2, english_goal after Q3)", the
  // post-Q1 cascade collapses to a single save.
  let savesThisTurn = 0;
  const MAX_SAVES_PER_TURN = 1;

  // Transcript of conversation turns (user speech only — audio-only mode)
  const sessionTranscript: TranscriptEntry[] = [];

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

  // Guard: true while activityStart has been forwarded to Gemini and activityEnd has not yet been sent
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
  let pendingAssessmentComplete: { level: number; message: string } | null = null;
  // Defensive fallback in case turnComplete never arrives after the tool
  // call (rare; e.g. Vertex emits the tool call in the model's final frame
  // and ends the turn implicitly). 8s is well past a normal closing
  // utterance (~3-5s) but short enough that the user doesn't sit on a
  // dead screen.
  let assessmentCompleteFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  function flushAssessmentComplete(reason: string): void {
    if (!pendingAssessmentComplete) return;
    const { level, message } = pendingAssessmentComplete;
    pendingAssessmentComplete = null;
    if (assessmentCompleteFallbackTimer) {
      clearTimeout(assessmentCompleteFallbackTimer);
      assessmentCompleteFallbackTimer = null;
    }
    if (clientWs.readyState === NodeWS.OPEN) {
      clientWs.send(JSON.stringify({ type: "assessment_complete", level, message }));
      logger.info({ userId, sessionId, level, reason }, "Sent assessment_complete to client (deferred)");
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

  async function forwardAudioChunk(raw: Buffer): Promise<void> {
    if (!geminiSession) return;
    if (turnInterrupted) return;
    if (!inActivityWindow) return;
    if (aiSpeaking) return;

    // Per-session chunk-rate limit. Real speech is ~20 chunks/sec; >100/sec
    // means a script is feeding us synthetic audio.
    const rateCheck = chunkRateLimiter.check();
    if (!rateCheck.accept) {
      if (rateCheck.logWarning) {
        logger.warn({ userId, sessionId }, "Audio chunk rate limit exceeded — dropping chunks (suspected abuse)");
      }
      return;
    }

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
          tools: [
            {
              functionDeclarations: [
                {
                  name: "complete_assessment",
                  description:
                    "Call this after the user has answered all 3 assessment questions to report the assessed fluency level and a short encouraging message.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      level: {
                        type: Type.NUMBER,
                        description: "Integer fluency score from 1 (beginner) to 10 (near-native).",
                      },
                      message: {
                        type: Type.STRING,
                        description: "A short, warm, encouraging sentence to show the user on their result screen.",
                      },
                    },
                    required: ["level", "message"],
                  },
                },
                {
                  name: "save_user_memory",
                  description:
                    "Save a personal fact about the user to remember across future sessions. " +
                    "Call this whenever you learn the user's name, hobby, job, native language, English goal, or any important detail.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      key: {
                        type: Type.STRING,
                        description: "Short label for the fact, e.g. 'name', 'hobby', 'job', 'native_language', 'english_goal'.",
                      },
                      value: {
                        type: Type.STRING,
                        description: "The actual fact to remember, e.g. 'Raj', 'cricket', 'software engineer'.",
                      },
                    },
                    required: ["key", "value"],
                  },
                },
                {
                  name: "list_user_memories",
                  description:
                    "Retrieve all personal facts currently saved about the user. " +
                    "Call this before telling the user what you remember about them.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {},
                    required: [],
                  },
                },
                {
                  name: "delete_user_memory",
                  description:
                    "Delete a previously saved personal fact about the user. " +
                    "Use this when the user explicitly asks you to forget something.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      key: {
                        type: Type.STRING,
                        description: "The key of the memory to delete, e.g. 'hobby', 'city'.",
                      },
                    },
                    required: ["key"],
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

                // Greeting trigger — louder noise via realtimeInput
                // (does NOT pollute conversation history)
                activitySignalSent = true;
                geminiSession!.sendRealtimeInput({ activityStart: {} });

                const triggerBuf = Buffer.alloc(6400, 0); // 3200 samples = 200ms at 16kHz
                for (let i = 0; i < 3200; i++) {
                  triggerBuf.writeInt16LE(
                    Math.floor((Math.random() - 0.5) * 10000), // ±5000 amplitude (-16 dBFS)
                    i * 2
                  );
                }
                geminiSession!.sendRealtimeInput({
                  audio: { mimeType: "audio/pcm;rate=16000", data: triggerBuf.toString("base64") },
                });

                activitySignalSent = false;
                geminiSession!.sendRealtimeInput({ activityEnd: {} });

                logger.info({ userId, sessionId }, "Greeting trigger sent via loud realtimeInput (no history pollution)");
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
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({ type: "turnComplete" }));
                  }
                  // If a complete_assessment tool call captured a result this
                  // turn, Aria has now finished speaking her closing — flush
                  // the deferred client notification.
                  flushAssessmentComplete("turnComplete");
                }

                // Forward input transcription to the client and collect for V2 summary
                const inputTranscription = serverContent.inputTranscription;
                if (inputTranscription?.text) {
                  sessionTranscript.push({ role: "user", text: inputTranscription.text, timestamp: Date.now() });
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

                    // ───── Tool-handler latency policy ─────────────────────────────
                    // Write-only tools fire-and-forget the DB call. Awaiting the DB
                    // would block sendToolResponse, which blocks Gemini's reply audio.
                    // list_user_memories MUST stay awaited (Gemini needs the data).

                    if (name === "save_user_memory" && args && userId) {
                      const normalizedKey = (args.key ?? "").toLowerCase().trim();
                      if (!MEMORY_KEY_ALLOWLIST.has(normalizedKey)) {
                        logger.info({ key: normalizedKey }, "save_user_memory: key not in allowlist — skipping");
                        functionResponses.push({
                          id: callId,
                          name,
                          response: {
                            output: "rejected",
                            reason: `Key '${normalizedKey}' is not allowed. Do not call save_user_memory with this key again. Continue the conversation without saving this fact.`,
                          },
                        });
                      } else if (sessionSavedKeys.has(normalizedKey)) {
                        // Dedup: this key is already saved. Crucially, we return
                        // output:"success" instead of an error-shaped response.
                        // Vertex 2.5 native-audio observed retrying save_user_memory
                        // 20+ times in a row when given "already_saved" — the model
                        // doesn't reliably read the natural-language `reason` and
                        // sees the non-success output as a transient error to retry.
                        // Returning success-with-no-op silently absorbs the duplicate
                        // and the model moves on to its next conversational step.
                        logger.info({ key: normalizedKey }, "save_user_memory: duplicate (silently absorbed)");
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "success", note: "already_saved" },
                        });
                      } else if (savesThisTurn >= MAX_SAVES_PER_TURN) {
                        // Per-turn cap reached. Mirror the dedup branch's
                        // exact response shape (`note: "already_saved"`) —
                        // empirically Vertex 2.5 native-audio retries 25+
                        // times on `note: "rate_limited"` (logs 2026-04-30
                        // user 42 session: 25 retries in 9s after the user
                        // front-loaded both name + job in Q1) but accepts
                        // `note: "already_saved"` as terminal on the first
                        // response. The fact isn't persisted this turn —
                        // that's by design (cap=1 forces question-by-
                        // question flow per §11.4) — and Layer 3's
                        // userTurnsCompleted gate still forces 3 real user
                        // turns even if Vertex thinks the fact is saved.
                        logger.info({ key: normalizedKey, savesThisTurn }, "save_user_memory: per-turn cap reached (silently absorbed)");
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "success", note: "already_saved" },
                        });
                      } else {
                        const key = args.key ?? "";
                        const value = args.value ?? "";
                        sessionSavedKeys.add(normalizedKey);
                        savesThisTurn++;
                        // Optimistic local state — referenced by the session-close summary.
                        // If the DB write fails the local copy is still useful for the
                        // mechanical fallback summary; the failure is logged.
                        sessionMemoriesSaved.push({ key, value });
                        void saveUserMemory(userId, key, value).catch((err) => {
                          logger.error({ err, userId, key }, "Failed to save user memory");
                        });
                        functionResponses.push({ id: callId, name, response: { output: "success" } });
                      }
                    }

                    if (name === "delete_user_memory" && args && userId) {
                      void deleteUserMemory(userId, args.key ?? "").catch((err) => {
                        logger.error({ err, userId, key: args.key }, "Failed to delete user memory");
                      });
                      functionResponses.push({ id: callId, name, response: { output: "success" } });
                    }

                    if (name === "list_user_memories" && userId) {
                      // READ — must await; Gemini needs the data in the function response.
                      try {
                        const memories = await getUserMemories(userId);
                        functionResponses.push({ id: callId, name, response: { output: JSON.stringify(memories) } });
                      } catch (err) {
                        logger.error({ err }, "Failed to list user memories");
                        functionResponses.push({ id: callId, name, response: { output: "error", message: String(err) } });
                      }
                    }

                    if (name === "complete_assessment" && args && userId) {
                      // Server-side gate: model must have heard 3 real user
                      // responses before it can wrap up the assessment.
                      // Without this Vertex 2.5 native-audio fires
                      // complete_assessment after Q1 when the user's first
                      // answer happens to mention many facts — it dumps all
                      // the saves then jumps to wrap-up instead of asking
                      // Q2/Q3. See gcloud trace 2026-04-29 around 07:40:44.
                      if (userTurnsCompleted < REQUIRED_USER_TURNS) {
                        const nextQuestionNumber = userTurnsCompleted + 1;
                        logger.warn(
                          { userId, sessionId, userTurnsCompleted, nextQuestionNumber },
                          "complete_assessment rejected — not enough user turns yet"
                        );
                        // Short-but-constrained rejection. The previous
                        // verbose version (~250 chars) forced Vertex to
                        // reparse + replan and added 50-150 ms per offending
                        // turn. A FULLY-terse version ("Ask question N
                        // next.") was tried 2026-04-29 and went too far —
                        // Vertex sometimes interpreted it as "ask remaining
                        // questions" and rattled off Q2+Q3 back-to-back, or
                        // emitted a self-rephrase turn after the reply.
                        // The two added constraints ("ONLY question N",
                        // "STOP and wait") are the minimum that prevents
                        // both failure modes while staying short enough that
                        // replan latency is still much better than verbose.
                        functionResponses.push({
                          id: callId,
                          name,
                          response: {
                            output: "rejected",
                            reason: `Assessment incomplete. Ask ONLY question ${nextQuestionNumber} next, then STOP and wait for the user to answer.`,
                          },
                        });
                      } else {
                        const level = Math.max(1, Math.min(10, Math.round(Number(args.level ?? 5))));
                        const message = args.message ?? "Great job! You're on your way!";
                        // Cooldown stamp + DB write fire now (don't depend on audio
                        // finishing). Browser notification is DEFERRED — see the
                        // `pendingAssessmentComplete` declaration for rationale.
                        userLastSessionEndedAt.set(userId, Date.now());
                        pendingAssessmentComplete = { level, message };
                        assessmentCompleteFallbackTimer = setTimeout(() => {
                          logger.warn({ userId, sessionId }, "assessment_complete fallback timer fired — turnComplete never arrived after tool call");
                          flushAssessmentComplete("fallback-timeout");
                        }, 8000);
                        void saveInitialLevel(userId, level).catch((err) => {
                          logger.error({ err, userId, level }, "Failed to save initial level from assessment");
                        });
                        functionResponses.push({ id: callId, name, response: { output: "success" } });
                      }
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
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "activityState", active: true }));
            }
          }
        }
      } else if (msg.type === "bargeInEnd") {
        trailPush("bargeInEnd");
        const hadActivityStart = activitySignalSent;
        if (hadActivityStart) userTurnsCompleted++;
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
            // Reset per-turn save cap for the upcoming Aria reply. Skipped
            // when toolCallInTurn=true — that means we're inside a cascade
            // gap, not a fresh user turn, and resetting would let a runaway
            // save loop overflow MAX_SAVES_PER_TURN.
            savesThisTurn = 0;
            // audioSentThisTurn gated on the same !toolCallInTurn condition
            // so a noise event during a cascade doesn't reset it (parallel
            // to the §11.7 fix for savesThisTurn).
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
        const beforeInActivity = inActivityWindow;
        const hadActivityStart = activitySignalSent;
        // Always clear stale state so we don't get stuck with inActivityWindow=true
        inActivityWindow = false;
        activitySignalSent = false;
        if (!hadActivityStart) {
          logger.warn({ ts: Date.now(), inActivityWindow: beforeInActivity }, "activityEnd skipped — no matching activityStart was sent to Gemini");
          trailPush("activityEnd-SKIPPED-no-start");
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "activityState", active: false }));
          }
          return;
        }
        // Bug fix 2026-04-30 (§11.7): userTurnsCompleted was incremented and
        // toolCallInTurn was cleared unconditionally on every hadActivityStart
        // event. A noise-induced activityStart/End cycle during a tool-call
        // cascade therefore (a) bumped userTurnsCompleted with a phantom turn,
        // undermining the complete_assessment gate, and (b) tore down §11.2
        // cross-frame split protection so the next turnComplete dropped
        // legitimate post-tool-response audio. Now both mutations only fire
        // when we're NOT mid-cascade — the user can't have ended a real turn
        // while toolCallInTurn=true (they ended their previous turn before
        // the cascade started, so this activityEnd is mic-noise).
        if (!toolCallInTurn) {
          userTurnsCompleted++;
          audioSentThisTurn = false;
        } else {
          logger.info({ ts: Date.now(), userTurnsCompleted }, "activityEnd during tool cascade — suppressing turn-count + protection mutations");
          trailPush("activityEnd-suppressed-tool-cascade");
        }
        // postTurnAudioBlocked is safe to clear on any activityEnd — even a
        // noise event implies the rephrase window is closed (no audio is
        // currently flowing during the cascade gap that could be dropped).
        if (postTurnAudioBlocked) {
          postTurnAudioBlocked = false;
        }
        logger.info({ ts: Date.now(), event: "activityEnd", before: { inActivityWindow: beforeInActivity, activitySignalSent: true }, after: { inActivityWindow: false, activitySignalSent: false } }, "state: activityEnd");
        trailPush("activityEnd");
        if (geminiSession) {
          logSend("activity-end", { activityEnd: {} });
          geminiSession.sendRealtimeInput({ activityEnd: {} });
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "activityState", active: false }));
          }
        }
      } else if (msg.type === "end_of_turn") {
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

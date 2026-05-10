// Self-contained handler for the coaching scenarios — job_interview,
// casual_chat, and ielts_speaking.
//
// This file owns its full session lifecycle: Gemini connection setup, system
// prompt selection (job_interview vs casual_chat), tool definitions
// (log_grammar_error, save_user_memory, mark_vocabulary_taught,
// delete_user_memory, list_user_memories), tool-call handlers, greeting
// trigger, message routing, heartbeat, and cleanup. It deliberately does NOT
// share any of those with assessment-handler.ts.
//
// Cleanup differences vs. assessment:
//   - Yes V1 mechanical session_summary + AI text upgrade
//   - Yes V2 structured summary
//   - Yes streak update (gated on session_summary persistence)
//   - Yes log session, yes release concurrent slot, yes cooldown stamp.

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
  logGrammarError,
  logSession,
  saveUserMemory,
  getUserMemories,
  deleteUserMemory,
  saveSessionSummary,
  updateSessionSummaryText,
  getRecentSummaries,
  updateUserStreak,
  getLatestFluencyScore,
  getSessionVocabWord,
  markVocabularyTaught,
  saveSessionSummaryV2,
  getLatestSessionSummaryV2,
  getRecentSessionSummariesV2,
  getSessionCount,
  getPastIeltsCueCardTopics,
} from "./db";
import {
  MEMORY_KEY_ALLOWLIST,
  MIN_MEANINGFUL_SESSION_SECONDS,
  TranscriptEntry,
  logSend,
  makeEventTrail,
  userLastSessionEndedAt,
  userRecentConnects,
} from "./shared/gemini-utils";
import { phoneticOverlap, mistakeTypeIsWeakArea } from "./shared/phonetic";
import {
  buildSystemInstruction,
  inferMoodHintFromContext,
  IELTS_SCORING_RUBRIC,
  type MoodHint,
  type VocabWord,
} from "./shared/prompts";

function computeIeltsHints(
  part: string,
  questionText: string,
  summaryV2: Record<string, unknown> | null,
): { part: string; question: string; structure: string[]; tips: string[] } {
  // Sentence starters that help beginners know HOW to start speaking.
  // Part 1: short answer → reason → example. Give actual starter phrases.
  // Part 2: monologue scaffolding with openers for each section.
  // Part 3: opinion → support → counterpoint.
  const structure = part === "part2"
    ? [
        "Start with: \"I'd like to talk about...\"",
        "Describe it: \"It's... / It was...\"",
        "Cover each bullet point — use \"The reason I chose this is...\"",
        "End with: \"Overall, I feel... because...\"",
      ]
    : part === "part3"
    ? [
        "Give your opinion: \"I think... / In my opinion...\"",
        "Explain why: \"Because... / The main reason is...\"",
        "Add another side: \"On the other hand... / However...\"",
        "Wrap up: \"So overall, I believe...\"",
      ]
    : [
        "Start your answer: \"Well... / Actually...\"",
        "Add a reason: \"...because... / ...since...\"",
        "Give an example: \"For example... / Like...\"",
      ];

  const tips: string[] = [];

  if (!summaryV2) {
    tips.push("It's OK to pause and think — take your time");
    return { part, question: questionText, structure, tips };
  }

  const sa = (summaryV2.session_assessment as Record<string, unknown> | undefined) ?? {};
  const grammarBlock = (summaryV2.grammar as Record<string, unknown> | undefined) ?? {};
  const saGrammar = (sa.grammar as Record<string, unknown> | undefined) ?? {};
  const saVocab = (sa.vocabulary as Record<string, unknown> | undefined) ?? {};
  const saConf = (sa.confidence as Record<string, unknown> | undefined) ?? {};
  const saFluency = (sa.fluency as Record<string, unknown> | undefined) ?? {};

  const grammarScore = (saGrammar.score as number | undefined) ?? 10;
  const vocabScore = (saVocab.score as number | undefined) ?? 10;
  const confScore = (saConf.score as number | undefined) ?? 10;
  const fluencyScore = (saFluency.score as number | undefined) ?? 10;
  const weakAreas = Array.isArray(grammarBlock.weak_areas) ? (grammarBlock.weak_areas as string[]) : [];

  if (grammarScore <= 5 && weakAreas.length > 0) {
    tips.push(`Grammar: Watch your ${weakAreas[0]}`);
  }
  if (vocabScore <= 5 && tips.length < 2) {
    tips.push("Vocabulary: Try connectors like 'moreover', 'on the other hand'");
  }
  if (confScore <= 4 && tips.length < 2) {
    tips.push("Pauses between ideas are natural — take your time");
  }
  if (fluencyScore <= 5 && tips.length < 2) {
    tips.push("Speak steadily — clarity beats speed");
  }
  if (tips.length === 0) {
    tips.push("Try to extend your answers with examples and details");
  }

  return { part, question: questionText, structure, tips };
}

export interface AttachCoachingArgs {
  clientWs: NodeWS;
  userId: number | null;
  scenario: string;
  sessionId: string;
  concurrentSlotHeld: boolean;
}

export function attachCoachingSession(args: AttachCoachingArgs): void {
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
  // Safety: auto-close activity window if open with no button press.
  // Prevents forwarding silence to Gemini indefinitely if user walks away.
  // IELTS Part 2 is a 1-2 min monologue, so the IELTS scenario gets a longer
  // ceiling — 60s would fire mid-monologue and (after the timeout closes the
  // window) the next user_done_speaking would fall into the synthetic
  // activityStart+activityEnd pair path that crashes chirp3 with 1007 (§11.9).
  const ACTIVITY_WINDOW_TIMEOUT_MS = scenario === "ielts_speaking" ? 180_000 : 60_000;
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
  // Set by bargeInEnd handler, consumed by user_done_speaking.
  // Prevents synthetic activityStart+activityEnd after bargeInEnd already
  // closed the window — empty activity window crashes chirp3 (§11.9).
  let bargeInJustEnded = false;

  // Facts saved via save_user_memory this session — used for auto-summary on disconnect
  const sessionMemoriesSaved: Array<{ key: string; value: string }> = [];
  // Set of keys already saved in this session — used to dedup save_user_memory.
  const sessionSavedKeys = new Set<string>();
  // Per-Aria-turn save count — caps how many save_user_memory calls can succeed
  // between two activity windows.
  let savesThisTurn = 0;
  const MAX_SAVES_PER_TURN = 2;

  // Transcript of conversation turns — used by V2 summary
  const sessionTranscript: TranscriptEntry[] = [];

  // Rolling buffer of recent ASR transcriptions — used to cross-check
  // log_grammar_error original_text against what the ASR actually heard.
  const inputTranscriptionBuffer: { text: string; ts: number }[] = [];

  // Per-AI-turn dedup state for IELTS send_answer_guidance.
  // The model can chain tool calls across multiple turnCompletes inside what
  // the user perceives as one Aria turn (no user_done_speaking between).
  // When the model rambles — re-reading a Part 2 cue card and re-calling
  // send_answer_guidance each time — we must drop the repeats so:
  //  1. The frontend hint card doesn't flicker on every re-read.
  //  2. The model gets a "duplicate_ignored" response that signals "stop —
  //     you already asked, wait for the user". Returning success would let
  //     Vertex chain another continuation cycle.
  // Reset on real user-input boundaries: user_done_speaking, bargeInEnd,
  // activityStart (fresh user turn).
  let sentAnswerGuidanceThisTurn = false;
  // True once a duplicate send_answer_guidance has been rejected in this
  // AI-turn. Signals "model is rambling — drop further audio chunks until
  // next user input". Don't use sentAnswerGuidanceThisTurn for this gate:
  // Vertex sometimes emits the toolCall BEFORE the question audio in the
  // same logical turn (toolCall+turnComplete in frame 1, audio in frames
  // 2..N after the tool response is sent back). Using the first-call flag
  // would silence the initial greeting/question audio.
  let dropAudioAfterDuplicateGuidance = false;
  // Per-AI-turn dedup state for log_grammar_error.
  // Vertex 2.5 sometimes emits the same correction twice in quick succession
  // (different `corrected_text` wording, identical `original_text`). Without
  // dedup we double-write to DB and double-ping the frontend.
  let lastLoggedGrammarOriginal: string | null = null;
  let lastLoggedGrammarTs = 0;
  const GRAMMAR_DEDUP_WINDOW_MS = 5_000;

  // Track session start time for minimum-duration check
  const sessionStartTime = Date.now();

  // Turn counter for AI summary threshold
  let sessionTurnCount = 0;

  // Guard: true while activityStart has been forwarded to Gemini and activityEnd has not yet been sent
  let activitySignalSent = false;

  // True between a Gemini turnComplete and the next user activityStart.
  let postTurnAudioBlocked = false;

  // True from the moment Gemini emits a toolCall in the current turn until the next
  // user input event. See shared/gemini-utils.ts comment for the cross-frame split rationale.
  let toolCallInTurn = false;

  // True once at least one audio chunk has been forwarded to the client in the
  // current Aria turn. Defence-in-depth gate on postTurnAudioBlocked: a turn
  // that never sent audio cannot have produced a rephrase, so a lone
  // turnComplete (Vertex bookkeeping) must not arm the block — otherwise the
  // real reply audio in the next frame gets dropped. Mirrors the assessment-
  // handler §11.1 hardening that was missing in coaching, which let Vertex's
  // post-turn rephrased audio leak through after the first save_user_memory
  // (because §11.8's `toolCallInTurn` clear-on-turnComplete was also missing
  // here, so once toolCallInTurn=true on the first save it stayed true forever
  // and every later turnComplete skipped the rephrase guard).
  let audioSentThisTurn = false;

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
  let userFluencyBreakdown: { paceScore: number | null; sentenceScore: number | null; vocabScore: number | null } | null = null;
  let sessionVocabWord: VocabWord | null = null;
  let lastSummaryV2: Record<string, unknown> | null = null;
  let recentSummariesV2: Record<string, unknown>[] = [];
  let userSessionCount = 0;
  let pastIeltsCueCards: string[] = [];
  // Weak grammar areas from latest V2 summary — used as a Bayesian prior
  // inside the log_grammar_error phonetic gate. If the model claims a mistake
  // type that matches a known weak area, we lower the phonetic-similarity
  // threshold (model is probably right). If it doesn't match, we raise it.
  let userWeakAreas: string[] = [];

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

  // Server-side silence gate: drop audio frames whose RMS is below this
  // threshold. With inActivityWindow staying open until button press,
  // ambient noise/silence would otherwise flow to Gemini continuously
  // during pauses — risking phantom ASR transcriptions.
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
        pastIeltsCueCards,
        recentSummariesV2,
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
          // 0.5 — tighter system-prompt adherence. See assessment-handler for full rationale.
          temperature: 0.5,
          systemInstruction: {
            parts: [{ text: systemInstructionText }],
          },
          realtimeInputConfig: {
            automaticActivityDetection: { disabled: true },
          },
          inputAudioTranscription: {},
          tools: [
            {
              functionDeclarations: [
                {
                  name: "log_grammar_error",
                  description: "Record a grammar mistake made by the user during the session.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      original_text: {
                        type: Type.STRING,
                        description: "The incorrect sentence or phrase as the user said it.",
                      },
                      corrected_text: {
                        type: Type.STRING,
                        description: "The grammatically correct version of the sentence.",
                      },
                      mistake_type: {
                        type: Type.STRING,
                        description: "Category of the error, e.g. 'subject-verb agreement', 'tense', 'article', 'preposition'.",
                      },
                    },
                    required: ["original_text", "corrected_text", "mistake_type"],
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
                  name: "mark_vocabulary_taught",
                  description:
                    "Record that you have successfully taught a vocabulary word to the user this session. " +
                    "Call this after you have introduced the word, explained its meaning, and encouraged the user to use it.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      word: {
                        type: Type.STRING,
                        description: "The vocabulary word that was taught, e.g. 'articulate'.",
                      },
                    },
                    required: ["word"],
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
                ...(scenario === "ielts_speaking" ? [{
                  name: "send_answer_guidance",
                  description:
                    "Send answer structure guidance to the student's screen after asking a question. " +
                    "Call this immediately after every question you ask.",
                  parameters: {
                    type: Type.OBJECT as const,
                    properties: {
                      part: {
                        type: Type.STRING as const,
                        description: "Which part of the test: part1, part2, or part3",
                      },
                      question_text: {
                        type: Type.STRING as const,
                        description: "The question you just asked or the cue card you just read",
                      },
                    },
                    required: ["part", "question_text"],
                  },
                }] : []),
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
                  // Inject time warning into Gemini so the model can wrap up gracefully.
                  // Uses sendRealtimeInput (not sendClientContent) — sendClientContent
                  // crashes the chirp3 audio pipeline with "audio/x-raw-tokens" error.
                  if (geminiSession) {
                    try {
                      geminiSession.sendRealtimeInput({
                        text: "INSTRUCTIONS: You have about 2 minutes remaining in this session. Finish your current question, then wrap up. Do not begin new questions or topics.",
                      });
                      logger.info({ userId, sessionId }, "Injected 2-min warning into Gemini session");
                    } catch (e) {
                      logger.warn({ err: e }, "Failed to inject time warning into Gemini");
                    }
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
                        if (part.text) {
                          sessionTranscript.push({ role: "aria", text: part.text, timestamp: Date.now() });
                        }
                        const inlineData = part.inlineData;
                        if (inlineData) {
                          const mimeType = inlineData.mimeType;
                          const audioData = inlineData.data;
                          if (mimeType && audioData && clientWs.readyState === NodeWS.OPEN) {
                            if (postTurnAudioBlocked) {
                              logger.info({ userId, sessionId, scenario }, "Dropping post-turnComplete audio (model continuation/rephrase)");
                            } else if (
                              scenario === "ielts_speaking" &&
                              dropAudioAfterDuplicateGuidance
                            ) {
                              // IELTS-only: a duplicate send_answer_guidance
                              // already fired in this AI-turn → model is
                              // rambling (re-reading the Part 2 cue card,
                              // restating the question). Drop audio chunks
                              // until next user input. Resets on
                              // user_done_speaking / bargeInEnd /
                              // activityStart.
                              logger.info({ userId, sessionId }, "Dropping post-duplicate-send_answer_guidance audio (IELTS — model rambling past its turn)");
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
                  // §11.1 hardening: arm the post-turn audio block ONLY when:
                  //   1. The user isn't already in a new activity window (otherwise
                  //      the next audio is the real reply to the user's CURRENT
                  //      turn, not a rephrased duplicate).
                  //   2. This message did NOT also carry a tool call (same-frame
                  //      split — §11.2).
                  //   3. NO tool call has happened in the current turn (cross-frame
                  //      split — §11.2).
                  //   4. Audio was actually forwarded to the client this turn. A
                  //      lone turnComplete with no preceding audio is Vertex
                  //      bookkeeping; arming would drop the real reply that
                  //      arrives in the next frame.
                  if (!inActivityWindow && !msg.toolCall && !toolCallInTurn && audioSentThisTurn) {
                    postTurnAudioBlocked = true;
                  }
                  // §11.8: clear toolCallInTurn AFTER the arming check above.
                  // Without this, once a save_user_memory call sets the flag on
                  // turn N, it persists to turn N+1, N+2, ... — every later
                  // turnComplete skips the rephrase guard and Vertex's post-turn
                  // rephrased audio leaks through, producing the "Aria says the
                  // same thing twice" symptom. audioSentThisTurn independently
                  // covers the §11.2 cross-frame-split case (a lone turnComplete
                  // with no audio sent still won't arm the block even with
                  // toolCallInTurn=false).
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
                  if (audioWithoutTurnTimer) {
                    clearTimeout(audioWithoutTurnTimer);
                    audioWithoutTurnTimer = null;
                  }
                  if (userId != null) {
                    userRecentConnects.delete(userId);
                  }
                  // Only forward turnComplete to client if audio was sent this turn.
                  // Tool-ack turnCompletes (no audio, e.g. after send_answer_guidance)
                  // cause a brief "listening" flash on the frontend.
                  if (clientWs.readyState === NodeWS.OPEN && beforeAiSpeaking) {
                    clientWs.send(JSON.stringify({ type: "turnComplete" }));
                  }
                }

                const inputTranscription = serverContent.inputTranscription;
                if (inputTranscription?.text) {
                  sessionTranscript.push({ role: "user", text: inputTranscription.text, timestamp: Date.now() });
                  inputTranscriptionBuffer.push({ text: inputTranscription.text, ts: Date.now() });
                  if (inputTranscriptionBuffer.length > 5) inputTranscriptionBuffer.shift();
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({ type: "transcript", text: inputTranscription.text }));
                  }
                }

                const outputTranscription = (serverContent as { outputTranscription?: { text?: string } }).outputTranscription;
                if (outputTranscription?.text) {
                  sessionTranscript.push({ role: "aria", text: outputTranscription.text, timestamp: Date.now() });
                }
              }

              // Handle function calls from Gemini
              if (msg.toolCall) {
                toolCallInTurn = true;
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
                    // would block sendToolResponse, which blocks Gemini's reply audio
                    // — measured at ~1.3 s per write on Supabase from us-central1.
                    // The function response is pushed synchronously so Gemini can
                    // resume immediately; DB failures are logged but never block the
                    // user-facing turn. list_user_memories MUST stay awaited (Gemini
                    // needs the returned data).

                    if (name === "log_grammar_error" && args) {
                      const original = args.original_text ?? "";
                      const corrected = args.corrected_text ?? "";
                      const mistakeType = args.mistake_type ?? "";

                      const lastASREntry = inputTranscriptionBuffer.at(-1);
                      const latestASR = lastASREntry?.text ?? "(none)";
                      const allRecentASR = inputTranscriptionBuffer.map(b => b.text).join(" | ");
                      logger.info(
                        {
                          original, corrected, mistakeType, latestASR, allRecentASR,
                          bufferAge: lastASREntry ? Date.now() - lastASREntry.ts : null,
                        },
                        "grammar-correction-divergence-check",
                      );

                      const normalize = (s: string) => s.trim().toLowerCase().replace(/[.,!?;:’"\s]+$/g, "").replace(/\s+/g, " ");

                      // Dedup: same normalized original_text within the dedup
                      // window → drop. Vertex 2.5 sometimes emits the same
                      // correction twice in <1s with slightly reworded
                      // corrected_text — without this guard we double-write to
                      // DB and double-ping the frontend.
                      const normOriginal = normalize(original);
                      const now = Date.now();
                      if (
                        lastLoggedGrammarOriginal !== null &&
                        lastLoggedGrammarOriginal === normOriginal &&
                        now - lastLoggedGrammarTs < GRAMMAR_DEDUP_WINDOW_MS
                      ) {
                        logger.warn(
                          { original, corrected, mistakeType, sinceLastMs: now - lastLoggedGrammarTs },
                          "log_grammar_error REJECTED: duplicate within dedup window",
                        );
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "duplicate" },
                        });
                      }
                      const normalizeAggressive = (s: string): string => {
                        let r = s.toLowerCase();
                        r = r.replace(/[‘’‚‛′`]/g, "’");
                        r = r
                          .replace(/\bwanna\b/g, "want to")
                          .replace(/\bgonna\b/g, "going to")
                          .replace(/\bgotta\b/g, "got to")
                          .replace(/\bkinda\b/g, "kind of")
                          .replace(/\bsorta\b/g, "sort of")
                          .replace(/\blemme\b/g, "let me")
                          .replace(/\bgimme\b/g, "give me")
                          .replace(/\bdunno\b/g, "do not know")
                          .replace(/\boutta\b/g, "out of")
                          .replace(/\balright\b/g, "all right");
                        r = r
                          .replace(/\bwon’t\b/g, "will not")
                          .replace(/\bcan’t\b/g, "cannot")
                          .replace(/\bshan’t\b/g, "shall not")
                          .replace(/\blet’s\b/g, "let us")
                          .replace(/\b(\w+)n’t\b/g, "$1 not")
                          .replace(/\b(\w+)’s\b/g, "$1 is")
                          .replace(/\b(\w+)’re\b/g, "$1 are")
                          .replace(/\b(\w+)’m\b/g, "$1 am")
                          .replace(/\b(\w+)’ll\b/g, "$1 will")
                          .replace(/\b(\w+)’ve\b/g, "$1 have")
                          .replace(/\b(\w+)’d\b/g, "$1 would");
                        return r.replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
                      };
                      const containsWordSequence = (haystackWords: string[], needleWords: string[]): boolean => {
                        if (needleWords.length === 0) return true;
                        let ni = 0;
                        for (const w of haystackWords) {
                          if (w === needleWords[ni]) {
                            ni++;
                            if (ni === needleWords.length) return true;
                          }
                        }
                        return false;
                      };

                      // Gate 1: identical original/corrected or empty strings
                      if (normalize(original) === normalize(corrected) || corrected.trim() === "" || original.trim() === "") {
                        logger.info({ original, corrected, mistakeType }, "log_grammar_error: identical/empty strings — rejecting");
                        functionResponses.push({
                          id: callId,
                          name,
                          response: {
                            output: "rejected",
                            reason: "original_text and corrected_text are the same — there was no real mistake. Do NOT run the correction drill. Just continue the conversation naturally as if this tool call never happened.",
                          },
                        });
                      }

                      // Gate 2A: corrected form is word-subsequence of an ASR entry
                      if (!functionResponses.some(r => r.id === callId) && inputTranscriptionBuffer.length > 0) {
                        const normCorrected = normalizeAggressive(corrected);
                        const corrWords = normCorrected.split(" ");
                        if (corrWords.length >= 2) {
                          for (const entry of inputTranscriptionBuffer) {
                            const normEntry = normalizeAggressive(entry.text);
                            const entryWords = normEntry.split(" ");
                            if (containsWordSequence(entryWords, corrWords)) {
                              logger.warn(
                                { original, corrected, mistakeType, asrEntry: entry.text, normEntry, normCorrected },
                                "log_grammar_error REJECTED (2A): corrected form is word-subsequence of ASR",
                              );
                              functionResponses.push({
                                id: callId, name,
                                response: {
                                  output: "rejected",
                                  reason: `The user already said this correctly. ASR heard: "${entry.text}". No real mistake. Do NOT correct. Continue naturally.`,
                                },
                              });
                              break;
                            }
                          }
                        }
                      }

                      // Gate 2B: phonetic-agreement check between model's claimed
                      // original_text and the ASR pool, with a weak-area prior.
                      //
                      // Why phonetic and not token overlap: model and ASR fail in
                      // different directions. The model's typical false-drill case
                      // ("how yours" → corrects to "how's yours") is phonetically
                      // ~identical to what the user actually said; ASR errors that
                      // matter are phonetically distant (different sound). A
                      // shared phonetic code means both channels heard the same
                      // sound — trust the model's correction. A diverging code
                      // means we genuinely don't know who's right — skip the drill
                      // rather than risk a false correction OR a wrong-text
                      // injection. Middle band is candidate for a future
                      // confirmation-card UX (see plan: option B); for now treated
                      // as low → skip.
                      //
                      // Weak-area prior: if mistake_type matches a known weak area
                      // from the V2 summary, the model is much more likely to be
                      // right about the mistake itself, so we lower the bar for
                      // running the drill. If it doesn't match, we raise it.
                      if (!functionResponses.some(r => r.id === callId) && inputTranscriptionBuffer.length > 0) {
                        const concatASR = inputTranscriptionBuffer.map(b => b.text).join(" ");
                        const score = phoneticOverlap(original, concatASR);
                        const weakAreaMatch = mistakeTypeIsWeakArea(mistakeType, userWeakAreas);
                        const threshold = weakAreaMatch ? 0.5 : 0.7;
                        const decision = score >= threshold ? "drill" : "skip";

                        logger.info(
                          { original, corrected, mistakeType, concatASR, score, threshold, weakAreaMatch, weakAreas: userWeakAreas, decision },
                          "log_grammar_error phonetic-gate decision",
                        );

                        if (decision === "skip") {
                          logger.warn(
                            { original, corrected, mistakeType, concatASR, score, threshold, weakAreaMatch },
                            "log_grammar_error REJECTED (2B-phonetic): ASR and original_text disagree phonetically — ambiguous, skipping drill",
                          );
                          functionResponses.push({
                            id: callId, name,
                            response: { output: "skipped" },
                          });
                        }
                      }

                      // Gates passed — valid correction
                      if (!functionResponses.some(r => r.id === callId)) {
                        // Stamp dedup state so a quick re-emit of the same
                        // original_text gets dropped above.
                        lastLoggedGrammarOriginal = normOriginal;
                        lastLoggedGrammarTs = now;
                        // DB write — fire-and-forget.
                        void logGrammarError(sessionId, original, corrected, mistakeType, userId).catch((err) => {
                          logger.error({ err }, "Failed to log grammar error to DB");
                        });
                        if (clientWs.readyState === NodeWS.OPEN) {
                          clientWs.send(JSON.stringify({
                            type: "grammar_correction",
                            data: { original, corrected, type: mistakeType },
                          }));
                          clientWs.send(JSON.stringify({
                            type: "correction_prompt",
                            original,
                            corrected,
                            mistake_type: mistakeType,
                          }));
                        }
                        // Tool response is a pure status code — no instructions.
                        // The system prompt is the single source of truth for
                        // drill behavior (casual_chat/job_interview) or no-drill
                        // behavior (ielts_speaking). Putting instructions in the
                        // tool response caused Vertex re-planning → double-replies.
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "success" },
                        });
                      }
                    }

                    if (name === "save_user_memory" && args && userId) {
                      const normalizedKey = (args.key ?? "").toLowerCase().trim();
                      if (!MEMORY_KEY_ALLOWLIST.has(normalizedKey)) {
                        logger.info({ key: normalizedKey }, "save_user_memory: key not in allowlist — skipping");
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "ignored" },
                        });
                      } else if (sessionSavedKeys.has(normalizedKey)) {
                        logger.info({ key: normalizedKey }, "save_user_memory: duplicate (silently absorbed)");
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "success", note: "already_saved" },
                        });
                      } else if (savesThisTurn >= MAX_SAVES_PER_TURN) {
                        logger.info({ key: normalizedKey, savesThisTurn }, "save_user_memory: per-turn cap reached (silently absorbed)");
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "success", note: "rate_limited" },
                        });
                      } else {
                        const key = args.key ?? "";
                        const value = args.value ?? "";
                        sessionSavedKeys.add(normalizedKey);
                        savesThisTurn++;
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
                      try {
                        const memories = await getUserMemories(userId);
                        functionResponses.push({ id: callId, name, response: { output: JSON.stringify(memories) } });
                      } catch (err) {
                        logger.error({ err }, "Failed to list user memories");
                        functionResponses.push({ id: callId, name, response: { output: "error", message: String(err) } });
                      }
                    }

                    if (name === "mark_vocabulary_taught" && args && userId) {
                      const word = args.word ?? "";
                      if (clientWs.readyState === NodeWS.OPEN) {
                        clientWs.send(JSON.stringify({ type: "vocabulary_taught", word }));
                      }
                      void markVocabularyTaught(userId, word).catch((err) => {
                        logger.error({ err, userId, word }, "Failed to mark vocabulary as taught");
                      });
                      functionResponses.push({ id: callId, name, response: { output: "success" } });
                    }

                    if (name === "send_answer_guidance" && args && scenario === "ielts_speaking") {
                      const part = (args.part ?? "part1") as string;
                      const questionText = (args.question_text ?? "") as string;
                      // Dedup per AI-turn. Vertex 2.5 lets the model chain
                      // tool calls across turnCompletes inside one Aria
                      // utterance (no user_done_speaking between). When the
                      // model rambles (re-reads the Part 2 cue card 4×, calls
                      // this each time), only the FIRST call should reach the
                      // frontend; the rest get duplicate_ignored so the model
                      // sees an explicit "stop, you already asked" signal and
                      // (per prompt) waits for the user. Reset on real user
                      // input boundaries: user_done_speaking, bargeInEnd,
                      // activityStart.
                      if (sentAnswerGuidanceThisTurn) {
                        logger.warn(
                          { part, questionText },
                          "send_answer_guidance REJECTED: already sent in this AI-turn",
                        );
                        // Arm audio-drop gate. Subsequent audio chunks until
                        // next user input boundary will be dropped (model is
                        // rambling — re-reading cue card / restating Q).
                        dropAudioAfterDuplicateGuidance = true;
                        functionResponses.push({
                          id: callId,
                          name,
                          response: { output: "duplicate_ignored" },
                        });
                      } else {
                        sentAnswerGuidanceThisTurn = true;
                        const hints = computeIeltsHints(part, questionText, lastSummaryV2);
                        if (clientWs.readyState === NodeWS.OPEN) {
                          clientWs.send(JSON.stringify({ type: "questionHint", ...hints }));
                        }
                        functionResponses.push({ id: callId, name, response: { output: "success" } });
                      }
                    }
                  }

                  if (functionResponses.length > 0 && geminiSession) {
                    logSend("tool-response", { functionResponses });
                    geminiSession.sendToolResponse({ functionResponses });
                    if (postTurnAudioBlocked) {
                      postTurnAudioBlocked = false;
                      logger.info({ ts: Date.now() }, "Cleared postTurnAudioBlocked after sending tool response — model is about to emit actual reply");
                      trailPush("postTurnAudioBlocked-cleared-by-tool-response");
                    }
                    // Fresh per-turn audio counter for the tool-mediated reply
                    // about to start. Without this, the tool reply's audio runs
                    // against a "true" flag from before the cascade and the next
                    // turnComplete arms the rephrase block on a bookkeeping
                    // frame.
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
        const [memories, summaries, fluencyScore, vocabWord, summaryV2, recentV2, sessionCnt, cueCards] = await Promise.all([
          getUserMemories(userId),
          getRecentSummaries(userId, 3),
          getLatestFluencyScore(userId),
          getSessionVocabWord(userId),
          getLatestSessionSummaryV2(userId),
          getRecentSessionSummariesV2(userId, 3),
          getSessionCount(userId),
          scenario === "ielts_speaking" ? getPastIeltsCueCardTopics(userId) : Promise.resolve([] as string[]),
        ]);
        userMemories = memories;
        recentSummaries = summaries;
        userFluencyScore = fluencyScore?.fluencyScore ?? null;
        if (fluencyScore) userFluencyBreakdown = { paceScore: fluencyScore.paceScore, sentenceScore: fluencyScore.sentenceScore, vocabScore: fluencyScore.vocabScore };
        sessionVocabWord = vocabWord;
        lastSummaryV2 = summaryV2;
        recentSummariesV2 = recentV2;
        userSessionCount = sessionCnt;
        pastIeltsCueCards = cueCards;
        const grammarBlock = (summaryV2?.grammar as Record<string, unknown> | undefined) ?? null;
        const rawWeak = (grammarBlock?.weak_areas as unknown) ?? [];
        userWeakAreas = Array.isArray(rawWeak) ? (rawWeak as unknown[]).filter((x): x is string => typeof x === "string") : [];
        logger.info({ userId, memories: userMemories.length, summaries: recentSummaries.length, userFluencyScore, vocabWord: vocabWord?.word ?? "none", hasV2Summary: !!summaryV2, sessionCount: sessionCnt, weakAreas: userWeakAreas }, "User context loaded");
      } catch (err) {
        logger.warn({ err }, "Failed to load user memories — starting fresh");
      }
    }
    void connectToGemini();
  })();

  // Ping/pong heartbeat — see assessment-handler for full rationale.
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
        if (postTurnAudioBlocked) {
          postTurnAudioBlocked = false;
        }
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
        if (postTurnAudioBlocked) {
          postTurnAudioBlocked = false;
        }
        toolCallInTurn = false;
        audioSentThisTurn = false;
        sentAnswerGuidanceThisTurn = false;
        dropAudioAfterDuplicateGuidance = false;
        if (bargeInCooldown) flushBargeInBuffer();
        bargeInJustEnded = true;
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
        if (geminiSession && !aiSpeaking) {
          // §11.7 fix (parity with assessment-handler): all state mutations inside
          // this real-turn branch; sensitive ones gated on !toolCallInTurn.
          // A noise-induced activityStart during a tool-call cascade (aiSpeaking=false
          // in the gap between toolCall and first audio chunk) must not clear
          // toolCallInTurn or reset savesThisTurn — doing so tears down §11.2
          // cross-frame split protection and allows save-cap overflow.
          if (postTurnAudioBlocked) {
            postTurnAudioBlocked = false;
          }
          if (!toolCallInTurn) {
            // Reset per-turn save cap for the upcoming Aria reply. Skipped
            // when toolCallInTurn=true — inside a cascade gap, not a fresh turn;
            // resetting would allow overflow of MAX_SAVES_PER_TURN.
            savesThisTurn = 0;
            audioSentThisTurn = false;
            sentAnswerGuidanceThisTurn = false;
            dropAudioAfterDuplicateGuidance = false;
          }
          // toolCallInTurn is intentionally NOT cleared here (§11.7 / §11.2):
          // clearing it during a cascade drops legitimate tool-mediated reply audio.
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
      } else if (msg.type === "user_done_speaking") {
        trailPush("user_done_speaking");
        clearActivityWindowTimer();
        const hadActivityStart = activitySignalSent;
        const afterBargeIn = bargeInJustEnded;
        bargeInJustEnded = false;
        sentAnswerGuidanceThisTurn = false;
        dropAudioAfterDuplicateGuidance = false;
        inActivityWindow = false;
        activitySignalSent = false;
        if (afterBargeIn) {
          // bargeInEnd already sent activityEnd — skip synthetic pair.
          // Empty activityStart+activityEnd with no audio crashes chirp3 (§11.9).
          logger.info({ ts: Date.now() }, "user_done_speaking after bargeInEnd — skipping (already closed)");
          trailPush("user_done_speaking-SKIPPED-after-bargeIn");
        } else if (!hadActivityStart && scenario === "ielts_speaking") {
          // IELTS-only: if the activity window is already closed (e.g.
          // ACTIVITY_WINDOW_TIMEOUT fired during a long Part 2 monologue
          // and already sent activityEnd to Gemini), do NOT send a synthetic
          // activityStart+activityEnd pair. An empty pair with no audio
          // between crashes chirp3 with 1007 "audio/x-raw-tokens requires
          // ContentChunk.tokens.token_ids" (§11.9). Gemini already has the
          // full user turn; the late button press just needs to update the
          // client UI.
          logger.warn({ ts: Date.now() }, "user_done_speaking with no open window (IELTS) — skipping synthetic pair to avoid §11.9 chirp3 crash");
          trailPush("user_done_speaking-SKIPPED-no-window-ielts");
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "activityState", active: false }));
          }
        } else if (geminiSession) {
          if (!hadActivityStart) {
            logSend("user-done-speaking → synthetic activityStart (no VAD trigger)", { activityStart: {} });
            geminiSession.sendRealtimeInput({ activityStart: {} });
          }
          logSend("user-done-speaking → activityEnd", { activityEnd: {} });
          geminiSession.sendRealtimeInput({ activityEnd: {} });
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "activityState", active: false }));
          }
        }
        logger.info({ ts: Date.now(), hadActivityStart, afterBargeIn }, "user_done_speaking → Gemini window closed");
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
    // Auto-summarise: generate an AI coaching summary if the session was meaningful.
    //
    // Order matters here: the row is INSERTed early with a mechanical fallback
    // summary so the fluency POST that the browser fires right after WS close
    // can find this session by its session_id. The AI-generated text replaces
    // the fallback via UPDATE once gemini-2.0-flash returns (1-3s later).
    // Without this ordering, the fluency POST raced the slow AI generation and
    // ended up attaching to the *previous* session's summary, or to none at all.
    const sessionDurationSecs = (Date.now() - sessionStartTime) / 1000;
    const sessionHadMeaningfulActivity = sessionMemoriesSaved.length > 0 || sessionTurnCount > 5;
    // Hoisted out of the if-block so the streak update below can gate on whether
    // the session_summary row was actually persisted. Without this, an INSERT
    // failure would leave the streak ticking up against a phantom session.
    let sessionSummaryRowId: number | null = null;
    if (userId && sessionDurationSecs > MIN_MEANINGFUL_SESSION_SECONDS && sessionHadMeaningfulActivity) {
      const date = new Date().toISOString().split("T")[0];
      const factsText = sessionMemoriesSaved.length > 0
        ? sessionMemoriesSaved.map((m) => `${m.key}: ${m.value}`).join(", ")
        : "no new facts saved";
      const fallbackSummary = `Session ${date}: Practised conversation for ${Math.round(sessionDurationSecs)}s (${sessionTurnCount} turns). Facts noted — ${factsText}.`;

      try {
        // Step 1: INSERT the row immediately with the fallback text so the fluency
        // endpoint can attach to it via session_id.
        sessionSummaryRowId = await saveSessionSummary(userId, fallbackSummary, sessionId);
      } catch (err) {
        logger.warn({ err }, "Failed to create initial session summary row");
      }

      // Step 2: now do the slow AI generation and UPDATE the row with the better text.
      if (sessionSummaryRowId != null) {
        try {
          const summaryPrompt = `You are an English coaching assistant. Write a 2-3 sentence coaching note summarising a session that took place on ${date}. The session lasted about ${Math.round(sessionDurationSecs)} seconds and had ${sessionTurnCount} conversation turns. Facts learned about the user this session: ${factsText}. Write in a warm, professional tone. Focus on what was practised, any progress observed, and what to focus on next. Do not use bullet points. Output only the summary sentences, nothing else.`;
          const response = await ai.models.generateContent({
            model: "gemini-2.0-flash",
            contents: [{ role: "user", parts: [{ text: summaryPrompt }] }],
          });
          const aiSummary = response.text?.trim() ?? "";
          if (aiSummary) {
            await updateSessionSummaryText(sessionSummaryRowId, aiSummary);
            logger.info({ userId, sessionSummaryRowId }, "Session summary upgraded with AI text");
          } else {
            logger.warn({ userId }, "AI summary returned empty — keeping mechanical fallback");
          }
        } catch (aiErr) {
          logger.warn({ aiErr, sessionSummaryRowId }, "AI summary generation failed — keeping mechanical fallback");
        }
      }
    }
    // V2 structured JSON summary — generated via REST call to gemini-2.0-flash
    // Only for job_interview and casual_chat with meaningful session data
    const isV2Scenario = scenario === "job_interview" || scenario === "casual_chat" || scenario === "ielts_speaking";
    if (isV2Scenario && userId && sessionDurationSecs > MIN_MEANINGFUL_SESSION_SECONDS && sessionTranscript.length > 0) {
      try {
        const transcriptText = sessionTranscript
          .map((e) => `[${e.role.toUpperCase()}]: ${e.text}`)
          .join("\n");

        const ariaTurnCount = sessionTranscript.filter((e) => e.role === "aria").length;
        const transcriptBlock =
          ariaTurnCount === 0
            ? `Conversation transcript (USER turns only — Aria's audio was not transcribed):
${transcriptText}

Note: This transcript contains only the USER's spoken turns. Aria's responses are not transcribed. Infer Aria's behavior from the user's responses and conversation flow.`
            : `Conversation transcript (both USER and ARIA turns):
${transcriptText}`;

        const date = new Date().toISOString().split("T")[0];
        const factsText =
          sessionMemoriesSaved.length > 0
            ? sessionMemoriesSaved.map((m) => `${m.key}: ${m.value}`).join(", ")
            : "none";

        const schemaForScenario =
          scenario === "job_interview"
            ? `{
  "session_number": <number>,
  "date": "<YYYY-MM-DD>",
  "scenario": "job_interview",
  "level": "<BEGINNER|INTERMEDIATE|ADVANCED>",
  "grammar": { "weak_areas": [], "improving_areas": [], "mastered_areas": [], "repeat_mistakes": [] },
  "vocabulary": { "learned_this_session": [], "needs_repetition_soon": [], "becoming_natural": [], "fully_mastered": [] },
  "confidence": { "score": "<1-10>", "pause_frequency": "<high|medium|low>", "sentence_length": "<short|medium|long>", "observations": "" },
  "session_data": { "topics_discussed": [], "questions_asked": [], "breakthroughs": [], "struggled_with": [] },
  "next_session": { "difficulty": "<same|harder|slightly_harder>", "focus_areas": [], "vocab_to_reintroduce": [], "vocab_to_introduce_new": [], "specific_instructions": "" },
  "session_assessment": { "fluency": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "vocabulary": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "grammar": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "confidence": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "strengths": ["<bullet>"], "areas_to_improve": ["<bullet>"] },
  "summary": ""
}`
            : scenario === "ielts_speaking"
            ? `{
  "session_number": <number>,
  "date": "<YYYY-MM-DD>",
  "scenario": "ielts_speaking",
  "level": "<BEGINNER|INTERMEDIATE|ADVANCED>",
  "parts_covered": ["part1", "part2", "part3"],
  "part2_topic": "<cue card topic used or empty if Part 2 not reached>",
  "estimated_band": "<4.0-9.0 in 0.5 increments — text-only estimate excluding pronunciation>",
  "grammar": { "weak_areas": [], "improving_areas": [], "mastered_areas": [], "repeat_mistakes": [] },
  "vocabulary": { "range_assessment": "<limited|adequate|wide>", "band_relevant_used": [], "suggested_upgrades": [] },
  "confidence": { "score": "<1-10>", "pause_frequency": "<high|medium|low>", "sentence_length": "<short|medium|long>", "observations": "" },
  "session_data": { "topics_discussed": ["<merge of all Part 1 question topics, the Part 2 cue card topic, and Part 3 discussion topics>"], "part1_topics": [], "part3_topics": [], "part2_monologue_quality": "<short|adequate|extended>", "depth_of_analysis": "<surface|moderate|deep>" },
  "next_session": { "difficulty": "<same|harder|slightly_harder>", "focus_areas": [], "part_to_emphasize": "<part1|part2|part3>", "specific_instructions": "" },
  "session_assessment": { "fluency": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "vocabulary": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "grammar": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "confidence": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "strengths": ["<bullet>"], "areas_to_improve": ["<bullet>"] },
  "summary": ""
}`
            : `{
  "session_number": <number>,
  "date": "<YYYY-MM-DD>",
  "scenario": "casual_conversation",
  "level": "<BEGINNER|INTERMEDIATE|ADVANCED>",
  "grammar": { "weak_areas": [], "improving_areas": [], "mastered_areas": [], "repeat_mistakes": [] },
  "vocabulary": { "learned_this_session": [], "needs_repetition_soon": [], "becoming_natural": [], "fully_mastered": [] },
  "fillers": { "learned_this_session": [], "becoming_natural": [], "fully_mastered": [] },
  "confidence": { "score": "<1-10>", "pause_frequency": "<high|medium|low>", "sentence_length": "<short|medium|long>", "observations": "" },
  "session_data": { "topics_discussed": [], "breakthroughs": [], "struggled_with": [], "funny_or_memorable_moments": [] },
  "next_session": { "difficulty": "<same|harder|slightly_harder>", "focus_areas": [], "vocab_to_reintroduce": [], "fillers_to_reintroduce": [], "vocab_to_introduce_new": [], "topics_to_explore": [], "specific_instructions": "" },
  "session_assessment": { "fluency": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "vocabulary": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "grammar": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "confidence": { "score": "<1-10 integer>", "feedback": "<2-3 sentences with specific transcript quotes>" }, "strengths": ["<bullet>"], "areas_to_improve": ["<bullet>"] },
  "summary": ""
}`;

        const v2Prompt = `You are analyzing an English coaching session between Coach Aria and a student.

Session metadata:
- Date: ${date}
- Scenario: ${scenario}
- Duration: ${Math.round(sessionDurationSecs)} seconds
- Conversation turns: ${sessionTurnCount}
- Session number for this user: ${userSessionCount + 1}
- Personal facts learned this session: ${factsText}
- Previous level (if known): ${(lastSummaryV2?.level as string | undefined) ?? "unknown"}
${userFluencyBreakdown ? `- Measured signals from previous session (client-side VAD): pace_score=${userFluencyBreakdown.paceScore ?? "n/a"}, sentence_score=${userFluencyBreakdown.sentenceScore ?? "n/a"}, vocab_score=${userFluencyBreakdown.vocabScore ?? "n/a"}, composite=${userFluencyScore ?? "n/a"}` : ""}

${transcriptBlock}

Based on this transcript, generate a JSON summary following the schema below exactly.
Analyze the user's grammar, vocabulary, confidence, and topics from their actual words.
Output ONLY valid JSON — no markdown, no explanation, no other text.

Schema:
${schemaForScenario}

Rules:
- session_number: use ${userSessionCount + 1}
- date: use "${date}"
- Keep summary under 100 words
- Be specific and evidence-based from the transcript
- confidence.score: 1-10 integer based on sentence length, hesitations, and vocabulary richness observed
- For fields with no evidence in the transcript, use empty arrays or empty strings

Session Assessment — use this rubric for the session_assessment block:
${IELTS_SCORING_RUBRIC}

session_assessment rules:
- Score each dimension as integer 1-10 using the rubric above. Base scores ONLY on the user's actual speech in the transcript. Do not compare to a hypothetical "native speaker" — score what the user demonstrates.
- Each feedback: 2-3 sentences quoting specific examples from the transcript. If unsure what user said, keep general. Accuracy over invention.
- strengths: 2-3 bullet points of what user did well this session.
- areas_to_improve: 2-3 bullet points of specific weaknesses. Honest but kind.
- session_assessment is SEPARATE from the existing confidence block. Do not merge them.
- If measured signals from previous session are provided above, use them as calibration context: your fluency/confidence scores should be consistent with the measured trend (improving, stable, or declining) unless the transcript clearly shows a different pattern.`;

        const v2Response = await ai.models.generateContent({
          model: "gemini-2.0-flash",
          contents: [{ role: "user", parts: [{ text: v2Prompt }] }],
        });

        const rawText = v2Response.text?.trim() ?? "";
        // Strip markdown code fences if present
        const jsonText = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
        const summaryJson = JSON.parse(jsonText) as Record<string, unknown>;

        if (!summaryJson.session_assessment) {
          logger.warn({ userId, sessionId }, "V2 summary missing session_assessment");
        }

        await saveSessionSummaryV2(userId, sessionId, scenario, summaryJson);
        logger.info({ userId, sessionId, scenario }, "V2 structured summary saved");
      } catch (err) {
        logger.warn({ err }, "Failed to generate or save V2 session summary");
      }
    }

    // Update the daily practice streak — but ONLY when a session_summary row
    // actually got persisted. Tying the streak to sessionSummaryRowId (rather
    // than re-checking the duration/activity gates independently) means the
    // dashboard's "Sessions" list, the activity heatmap, and the streak number
    // can never drift apart: if the row didn't save, the streak doesn't tick.
    if (userId && sessionSummaryRowId !== null) {
      try {
        await updateUserStreak(userId);
      } catch (err) {
        logger.warn({ err }, "Failed to update user streak on session end");
      }
    }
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

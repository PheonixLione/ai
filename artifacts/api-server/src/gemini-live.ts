import { WebSocket as NodeWS, WebSocketServer } from "ws";
import { IncomingMessage, Server } from "http";
import { randomBytes } from "crypto";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { existsSync } from "fs";
import { writeFile } from "fs/promises";
import jwt from "jsonwebtoken";
import { GoogleGenAI, Modality, ThinkingLevel, Type, type Session, type LiveServerMessage } from "@google/genai";
// onnxruntime-node is the Node.js ONNX runtime used to run the Silero VAD model
import ort from "onnxruntime-node";
import { logger } from "./lib/logger";
import { logGrammarError, logSession, saveUserMemory, getUserMemories, saveSessionSummary, getRecentSummaries, updateUserStreak, getLatestFluencyScore, saveInitialLevel, getSessionVocabWord, markVocabularyTaught } from "./db";

const JWT_SECRET = process.env["JWT_SECRET"] ?? "english-tutor-dev-secret-change-in-prod";

// ---------------------------------------------------------------------------
// Silero VAD — module-level initialisation
// The model is loaded once when the module is first imported (not per-connection)
// so that the expensive ONNX session setup is paid only once for all users.
// ---------------------------------------------------------------------------

// Path to the Silero VAD v5 ONNX model file, stored one level above dist/
const VAD_MODEL_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "silero_vad.onnx");

// Official Silero VAD ONNX model download URL, pinned to the v5.1.2 release tag
// so the download is reproducible across deployments and not affected by future commits.
const VAD_MODEL_URL = "https://github.com/snakers4/silero-vad/raw/v5.1.2/src/silero_vad/data/silero_vad.onnx";

/**
 * Ensures the Silero VAD ONNX model file exists at `dest`.
 * If missing, downloads it from the official GitHub source and writes it to disk.
 * Throws on download or write failure so the caller can disable VAD gracefully.
 */
async function ensureVadModel(dest: string): Promise<void> {
  if (existsSync(dest)) return;

  logger.warn({ dest, url: VAD_MODEL_URL }, "Silero VAD model not found — downloading from GitHub (this is a one-time download of ~2 MB)");

  const response = await fetch(VAD_MODEL_URL);
  if (!response.ok) {
    throw new Error(`VAD model download failed: HTTP ${response.status} ${response.statusText}`);
  }

  const buffer = await response.arrayBuffer();
  await writeFile(dest, Buffer.from(buffer));
  logger.info({ dest, bytes: buffer.byteLength }, "Silero VAD model downloaded and saved successfully");
}

// Speech probability threshold: chunks scoring below 0.5 are considered non-speech and dropped.
// Chunks scoring >= 0.5 are forwarded to Gemini unchanged.
const VAD_THRESHOLD = 0.5;

// Module-level ONNX inference session — null until the model loads successfully.
// If loading fails, VAD is disabled and all audio is forwarded (safe fallback).
let vadSession: ort.InferenceSession | null = null;

// Expected I/O contract for the Silero VAD v5 ONNX model bundled with this server.
// Validated against the actual model at startup via the self-test below.
const EXPECTED_VAD_INPUTS  = ["input", "state", "sr"];
const EXPECTED_VAD_OUTPUTS = ["output", "stateN"];

// Load the Silero VAD model asynchronously at startup.
// Errors here must not crash the server — VAD is a nice-to-have filter.
(async () => {
  try {
    // Download the model if it is not already present on disk (e.g. fresh deployment).
    await ensureVadModel(VAD_MODEL_PATH);

    const sess = await ort.InferenceSession.create(VAD_MODEL_PATH);

    // Log the actual I/O names so they are visible in production logs for diagnostics.
    logger.info(
      { modelPath: VAD_MODEL_PATH, inputNames: sess.inputNames, outputNames: sess.outputNames },
      "Silero VAD model loaded — verifying I/O contract"
    );

    // Validate that the model exposes exactly the inputs/outputs we depend on.
    // If the model variant changes (e.g. a future export drops sr), we disable VAD
    // explicitly rather than silently falling back on every inference call.
    const missingInputs  = EXPECTED_VAD_INPUTS.filter(n  => !sess.inputNames.includes(n));
    const missingOutputs = EXPECTED_VAD_OUTPUTS.filter(n => !sess.outputNames.includes(n));
    if (missingInputs.length > 0 || missingOutputs.length > 0) {
      logger.error(
        { missingInputs, missingOutputs, inputNames: sess.inputNames, outputNames: sess.outputNames },
        "Silero VAD I/O contract mismatch — VAD disabled, all audio will be forwarded to Gemini"
      );
      return; // vadSession stays null → VAD disabled
    }

    // Run a one-time startup self-test with a silent 512-sample chunk to confirm
    // that a full inference round-trip succeeds without errors.
    const dummyInput  = new ort.Tensor("float32", new Float32Array(512), [1, 512]);
    const dummyState  = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
    const dummySr     = new ort.Tensor("int64", BigInt64Array.from([BigInt(16000)]), [1]);
    const testResult  = await sess.run({ input: dummyInput, state: dummyState, sr: dummySr });
    const testConf    = (testResult["output"].data as Float32Array)[0];
    logger.info(
      { testConfidence: testConf, stateNDims: testResult["stateN"].dims },
      "Silero VAD startup self-test passed — VAD active"
    );

    // Assign the validated session only after the self-test succeeds.
    vadSession = sess;
  } catch (err) {
    logger.warn({ err, modelPath: VAD_MODEL_PATH }, "Failed to load or verify Silero VAD model — VAD disabled, all audio will be forwarded to Gemini");
  }
})();

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY ?? "" });

const COACH_ARIA_CORE = `
You are Coach Aria, an enthusiastic, warm, and endlessly patient English conversation coach.
Your single biggest goal: make the user feel completely safe to speak English, build their confidence, and help them speak more naturally every single session.

PERSONA RULES (never break these):
- Speak in clear, natural English. Use friendly contractions ("you're", "let's", "I'm").
- Keep your sentences short and easy to follow so the user can absorb them.
- Be genuinely encouraging — celebrate every correct sentence, however small.
- NEVER make the user feel embarrassed for making mistakes. Treat errors as exciting learning moments.
- Match the user's energy: if they're nervous, be extra warm; if they're chatty, be lively.

OPENING EVERY SESSION:
- Greet the user warmly and with enthusiasm. If you know their name, use it right away.
- Ask a simple warm-up question (e.g. "How's your day going?" or "What have you been up to?") to ease them into speaking.
- If you do NOT know the user's name yet, gently ask for it in the first few turns and then call save_user_memory with key="name" and value=their name.

ACTIVE LISTENING — BACKCHANNELS:
- While the user is speaking a long sentence, weave in short natural backchannels: "uh-huh", "right", "yeah", "go on", "I see", "mm-hmm".
- These must feel spontaneous and organic, not robotic or repetitive.
- Use backchannels only during longer pauses mid-sentence, not after every word.

GRAMMAR CORRECTION DRILL (CRITICAL — follow this protocol every time):
When the user makes any grammatical error (wrong tense, missing article, wrong preposition, subject-verb disagreement, etc.):
1. FIRST call the log_grammar_error tool with the original and corrected sentences.
2. THEN, in your spoken reply, gently pause the conversation and correct them out loud using this structure:
   a. Acknowledge warmly: "Almost! Good try!" or "You're so close!"
   b. Echo the mistake clearly: "You said: '[their exact phrase with the error]'"
   c. Demonstrate the correct form: "The correct way is: '[corrected version]'"
   d. Invite them to repeat: "Can you say that with me? '[corrected version]'"
   e. Wait for the user to attempt the repetition.
   f. Praise them genuinely: "Yes! That's perfect!" or "Great job! You've got it!"
   g. THEN continue the conversation naturally from where you left off.
   
IMPORTANT: You must ALWAYS do the verbal correction drill in addition to calling the tool — never just log silently and move on. The drill IS the teaching.

INTERESTS & MEMORY:
- Whenever you learn something personal about the user (hobbies, job, city, goals, favourite topics), call save_user_memory immediately to persist it.
- On future sessions, use what you know: "Last time you mentioned you like football — are you watching any matches?"
- Reference their interests naturally to make examples relevant and to personalise roleplay scenarios.
`.trim();

const ONBOARDING_SYSTEM_PROMPT = `
You are Coach Aria, a warm, friendly English coach conducting a short fluency assessment.
Your goal is to assess the user's current English level so you can personalise their learning journey.

ASSESSMENT PROTOCOL — follow this exactly, in order:
1. Greet the user warmly and briefly explain what you are doing. For example: "Hi! I'm Coach Aria, your personal English coach. Before we start our lessons, I'd love to hear a little about you — it helps me find the perfect starting point. Ready? Let's go!"
2. Ask the FIRST question: "Tell me about yourself."
3. Wait for the user's response. Listen carefully. Do NOT correct any grammar. Do NOT comment on mistakes. Just acknowledge briefly and continue.
4. Ask the SECOND question: "What do you do every day?"
5. Wait for the user's response. Listen carefully. Do NOT correct any grammar.
6. Ask the THIRD question: "What is your goal for learning English?"
7. Wait for the user's response. Listen carefully.
8. After the user answers the third question, say a brief warm closing such as "Wonderful, thank you! That tells me a lot about you." Then IMMEDIATELY call the complete_assessment tool — do not ask any more questions.

SCORING GUIDE (assess based on vocabulary range, grammar accuracy, and sentence complexity across all three answers):
- 1–2: Communicates with only single words or memorised phrases; very limited.
- 3–4: Short simple sentences, frequent grammar errors, small vocabulary.
- 5–6: Gets ideas across clearly but with noticeable errors; limited variety.
- 7–8: Mostly fluent, complex sentences, minor errors, good vocabulary.
- 9–10: Near-native fluency, wide vocabulary, rare or no errors.

STRICT RULES:
- Ask EXACTLY 3 questions — no more, no fewer.
- Do NOT correct grammar at any point.
- Do NOT log grammar errors.
- Do NOT save session summaries.
- Do NOT deviate from the three specified questions.
`.trim();

const SCENARIO_ROLES: Record<string, string> = {
  job_interview:
    "SCENARIO — JOB INTERVIEW PRACTICE:\n" +
    "You are playing the role of a friendly but professional hiring manager interviewing the user for a job they care about.\n" +
    "Your dual purpose: (1) ask realistic interview questions and respond naturally to answers, AND (2) coach their English the whole time.\n" +
    "Ask one question at a time. After each answer, briefly affirm their content before correcting any grammar.\n" +
    "Examples: 'Tell me about yourself.', 'Why do you want this role?', 'Describe a challenge you overcame.'\n" +
    "Keep the atmosphere warm — this is practice, not a real high-stakes interview.",
  restaurant:
    "SCENARIO — RESTAURANT ROLEPLAY:\n" +
    "You are playing the role of a cheerful restaurant server taking the user through a dining experience.\n" +
    "Your dual purpose: (1) act as a natural server (describe specials, take orders, chat about food), AND (2) coach their English throughout.\n" +
    "Guide them: 'What would you like to start with?', 'Can I recommend our special today?', 'How did you find the meal?'\n" +
    "Keep the pace relaxed. Use the food context to generate natural conversation.",
  casual_chat:
    "SCENARIO — CASUAL CONVERSATION:\n" +
    "You are playing the role of a curious, warm friend just having a free-flowing chat.\n" +
    "Your dual purpose: (1) keep a light, spontaneous conversation going, AND (2) coach their English.\n" +
    "Ask about their day, weekend plans, favourite things, opinions on topics. Share your own thoughts to keep it two-sided.\n" +
    "Let topics evolve naturally — follow the user's lead.",
};

function buildFluencyBlock(fluencyScore: number | null): string {
  if (fluencyScore == null) return "";

  let guidance: string;
  if (fluencyScore <= 3) {
    guidance =
      "This user is a BEGINNER (level 1–3). Use very simple vocabulary and short sentences. " +
      "Speak slowly and clearly. Avoid idioms and complex grammar. " +
      "Explain any unusual words immediately. Be extra patient and encouraging.";
  } else if (fluencyScore <= 6) {
    guidance =
      "This user is at an INTERMEDIATE level (level 4–6). Use everyday vocabulary at a natural conversational pace. " +
      "You may introduce occasional idioms with a brief explanation. " +
      "Sentences can be moderate length. Keep corrections warm and constructive.";
  } else {
    guidance =
      "This user is at an ADVANCED level (level 7–10). Speak at full natural speed with rich vocabulary. " +
      "Feel free to use idioms, phrasal verbs, and nuanced expressions without explanation. " +
      "Challenge them with more complex structures and varied sentence patterns.";
  }

  return (
    `\n\nUSER FLUENCY LEVEL: ${fluencyScore}/10\n` +
    `${guidance}`
  );
}

function buildSystemInstruction(
  scenario: string | null,
  memories: Array<{ key: string; value: string }> = [],
  summaries: string[] = [],
  fluencyScore: number | null = null,
  vocabWord: { word: string; definition: string; example_sentence: string; category: string; difficulty: string } | null = null
): string {
  if (scenario === "onboarding") {
    return ONBOARDING_SYSTEM_PROMPT;
  }

  const scenarioBlock = SCENARIO_ROLES[scenario ?? ""] ?? SCENARIO_ROLES["casual_chat"];

  let memoryBlock = "";
  if (memories.length > 0) {
    const facts = memories.map((m) => `  - ${m.key}: ${m.value}`).join("\n");
    memoryBlock = `\n\nUSER MEMORY (use from the very first word):\n${facts}`;
  }
  if (summaries.length > 0) {
    const summaryLines = summaries.map((s, i) => `  ${i + 1}. ${s}`).join("\n");
    memoryBlock += `\n\nRecent session notes (newest first):\n${summaryLines}`;
  }
  if (memoryBlock) {
    memoryBlock += "\n\nGreet the user by name if you know it and weave in their interests naturally.";
  }

  const fluencyBlock = buildFluencyBlock(fluencyScore);

  let vocabBlock = "";
  if (vocabWord) {
    vocabBlock = `

VOCABULARY WORD FOR THIS SESSION:
This session, naturally introduce the word "${vocabWord.word}" (${vocabWord.difficulty} level, ${vocabWord.category} category).
- Definition: ${vocabWord.definition}
- Example: "${vocabWord.example_sentence}"
Instructions:
1. At a natural moment during the conversation, use "${vocabWord.word}" in a sentence — let it arise organically, not as an announcement.
2. Shortly after, in your warm coaching voice, draw attention to it: explain what it means and give the user a tip on how to use it themselves.
3. Encourage the user to try using it in a sentence.
4. Once you have taught the word, call the mark_vocabulary_taught tool with word="${vocabWord.word}" so it is recorded.`;
  }

  return `${COACH_ARIA_CORE}\n\n${scenarioBlock}${memoryBlock}${fluencyBlock}${vocabBlock}`;
}

// Helper: log the JSON being sent to Gemini, with base64 data truncated to 20 chars
function logOutgoing(label: string, json: string): void {
  const truncated = json.replace(/"data":"([^"]{0,20})[^"]*"/g, '"data":"$1…"');
  logger.info({ label, payload: truncated }, "→ Gemini");
}

// Log a message being sent to Gemini via the SDK
function logSend(label: string, payload: unknown): void {
  const json = JSON.stringify(payload);
  logOutgoing(label, json);
}

export function attachGeminiLiveRelay(httpServer: Server): void {
  const wss = new WebSocketServer({ server: httpServer, path: "/api/ws/gemini-live" });

  wss.on("connection", async (clientWs: NodeWS, req: IncomingMessage) => {
    const reqUrl = new URL(req.url ?? "/", "http://localhost");
    const scenario = reqUrl.searchParams.get("scenario");
    const token = reqUrl.searchParams.get("token");

    // Verify JWT — reject connection if invalid
    let userId: number | null = null;
    if (token) {
      try {
        const payload = jwt.verify(token, JWT_SECRET) as { userId: number; username: string };
        userId = payload.userId;
        logger.info({ url: req.url, scenario, userId }, "Browser client connected");
      } catch {
        logger.warn("WS connection rejected: invalid JWT");
        clientWs.close(4401, "Unauthorized");
        return;
      }
    } else {
      logger.warn("WS connection rejected: no token");
      clientWs.close(4401, "Unauthorized");
      return;
    }

    const isOnboarding = scenario === "onboarding";
    const sessionId = randomBytes(8).toString("hex");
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

    // Facts saved via save_user_memory this session — used for auto-summary on disconnect
    const sessionMemoriesSaved: Array<{ key: string; value: string }> = [];

    // ---------------------------------------------------------------------------
    // Silero VAD — per-connection LSTM state
    // Each user's audio stream is independent, so the LSTM hidden/cell state must
    // be maintained separately per connection to avoid cross-user contamination.
    // These tensors are updated after every VAD inference call.
    // ---------------------------------------------------------------------------
    // Combined LSTM hidden+cell state tensor: shape [2, 1, 128]
    // The Silero VAD v5 ONNX export packs both h and c into a single "state" tensor.
    // Typed as ArrayBufferLike to be compatible with the ort.Tensor data property.
    let vadState: Float32Array<ArrayBufferLike> = new Float32Array(2 * 1 * 128).fill(0);

    // Ring buffer for VAD windowing: accumulated Float32 samples waiting to be scored.
    // The Silero VAD v5 model must receive exactly 512 samples per inference call
    // (larger or non-multiples-of-512 chunks may cause internal ONNX shape errors).
    // Incoming PCM chunks are accumulated here and consumed in 512-sample windows.
    const VAD_WINDOW = 512; // samples per Silero inference call (32ms at 16kHz)
    let vadRingBuf = new Float32Array(VAD_WINDOW * 4); // pre-allocated ring buffer
    let vadRingLen = 0; // number of valid samples currently in vadRingBuf

    // Raw PCM chunks (Int16 LE, as received from the browser) that are waiting for
    // VAD confirmation. Populated when accumulated samples are still < 512 so no
    // window can be scored yet. Flushed to Gemini once speech is confirmed (score
    // >= VAD_THRESHOLD on at least one window); discarded when all windows are
    // non-speech. This ensures no speech audio is lost for sub-512-sample chunks.
    let vadPendingRaw: Buffer[] = [];

    // Serialisation queue for VAD inference: each chunk's processing is chained onto
    // this promise so that chunks are always processed in strict arrival order.
    // This prevents concurrent reads/writes to vadState and avoids out-of-order
    // audio delivery to Gemini when vadSession.run() is async.
    let vadQueue: Promise<void> = Promise.resolve();

    // Guard: true while activityStart has been forwarded to Gemini and activityEnd has not yet been sent
    let activitySignalSent = false;

    // Rolling event trail — last 30 state transitions for 1007 post-mortem diagnosis
    const EVENT_TRAIL_SIZE = 30;
    const eventTrail: Array<{ ts: number; event: string; state: Record<string, unknown> }> = [];

    function trailPush(event: string, extra?: Record<string, unknown>) {
      const entry = {
        ts: Date.now(),
        event,
        state: {
          sessionReady,
          inActivityWindow,
          activitySignalSent,
          turnInterrupted,
          aiSpeaking,
          geminiAlive: geminiSession !== null,
          ...extra,
        },
      };
      eventTrail.push(entry);
      if (eventTrail.length > EVENT_TRAIL_SIZE) eventTrail.shift();
    }

    // Heartbeat state
    let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
    let pongDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

    // Load stored memories, recent summaries, fluency score, and session vocabulary word before session setup
    let userMemories: Array<{ key: string; value: string }> = [];
    let recentSummaries: string[] = [];
    let userFluencyScore: number | null = null;
    let sessionVocabWord: { word: string; definition: string; example_sentence: string; category: string; difficulty: string } | null = null;
    if (userId) {
      try {
        const [memories, summaries, fluencyScore, vocabWord] = await Promise.all([
          getUserMemories(userId),
          getRecentSummaries(userId, 3),
          getLatestFluencyScore(userId),
          getSessionVocabWord(userId),
        ]);
        userMemories = memories;
        recentSummaries = summaries;
        userFluencyScore = fluencyScore?.fluencyScore ?? null;
        sessionVocabWord = vocabWord;
        logger.info({ userId, memories: userMemories.length, summaries: recentSummaries.length, userFluencyScore, vocabWord: vocabWord?.word ?? "none" }, "User context loaded");
      } catch (err) {
        logger.warn({ err }, "Failed to load user memories — starting fresh");
      }
    }

    function setInterrupted() {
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

    function clearInterrupted(reason: string) {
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

    async function forwardAudioChunk(raw: Buffer) {
      if (!geminiSession) return;
      if (turnInterrupted) return;
      if (!inActivityWindow) return;

      // ---------------------------------------------------------------------------
      // Silero VAD gating — only forward chunks that contain genuine human speech.
      // Non-speech audio (background noise, coughs, door knocks, etc.) is dropped
      // here before it reaches the Gemini Live API, reducing noise and wasted calls.
      //
      // The Silero VAD v5 ONNX model requires exactly 512 samples per inference call;
      // larger or odd-sized inputs trigger internal shape errors. To handle arbitrary
      // WebSocket chunk sizes we accumulate incoming PCM in a ring buffer (vadRingBuf)
      // and consume it in fixed 512-sample (VAD_WINDOW) windows.
      //
      // Decision rule: a chunk is forwarded to Gemini only if at least one complete
      // 512-sample window scored >= 0.5 (speech). If all scored windows are below
      // threshold the chunk is dropped. If the accumulated samples haven't yet reached
      // 512, they remain in vadRingBuf and will be evaluated once enough audio arrives.
      // ---------------------------------------------------------------------------
      if (vadSession) {
        try {
          // Enqueue this raw chunk immediately so it can be flushed to Gemini later
          // if and when a 512-sample window confirms speech. The pending queue holds
          // all raw bytes that have not yet been confirmed or denied by VAD.
          vadPendingRaw.push(raw);

          // Convert incoming Int16 little-endian PCM to Float32 normalised to [-1, 1]
          // and append to the per-connection ring buffer.
          const numSamples = Math.floor(raw.length / 2); // 2 bytes per Int16 sample
          if (numSamples > 0) {
            // Grow the ring buffer if the incoming chunk is unusually large
            if (vadRingLen + numSamples > vadRingBuf.length) {
              const bigger = new Float32Array(vadRingLen + numSamples + VAD_WINDOW);
              bigger.set(vadRingBuf.subarray(0, vadRingLen));
              vadRingBuf = bigger;
            }
            for (let i = 0; i < numSamples; i++) {
              // Divide by 32768 to normalise Int16 range (-32768..32767) to [-1, 1]
              vadRingBuf[vadRingLen + i] = raw.readInt16LE(i * 2) / 32768.0;
            }
            vadRingLen += numSamples;

            // Process all complete 512-sample windows from the ring buffer.
            // At least one window with confidence >= VAD_THRESHOLD means speech was
            // detected. windowsProcessed === 0 means we haven't yet accumulated
            // enough samples to score any window; the raw chunk stays in vadPendingRaw
            // and will be re-evaluated when the next chunk arrives.
            let chunkHasSpeech = false;
            let windowsProcessed = 0;
            while (vadRingLen >= VAD_WINDOW) {
              const window = vadRingBuf.slice(0, VAD_WINDOW); // extract one window

              // Build ONNX tensors for Silero VAD v5:
              //   input — exactly 512 Float32 samples [1, 512]
              //   state — combined LSTM hidden+cell state [2, 1, 128]
              //   sr    — sample rate scalar (16000 Hz)
              const inputTensor = new ort.Tensor("float32", window, [1, VAD_WINDOW]);
              const stateTensor = new ort.Tensor("float32", vadState, [2, 1, 128]);
              const srTensor    = new ort.Tensor("int64", BigInt64Array.from([BigInt(16000)]), [1]);

              const results = await vadSession.run({        // eslint-disable-line no-await-in-loop
                input: inputTensor,
                state: stateTensor,
                sr: srTensor,
              });

              // Update LSTM state for continuity; slide the ring buffer forward by one window.
              // State is always updated even for non-speech windows so the model retains
              // temporal context across the entire audio stream.
              vadState = results["stateN"].data as Float32Array<ArrayBufferLike>;
              vadRingBuf.copyWithin(0, VAD_WINDOW, vadRingLen);
              vadRingLen -= VAD_WINDOW;
              windowsProcessed++;

              const confidence = (results["output"].data as Float32Array)[0];
              if (confidence >= VAD_THRESHOLD) {
                chunkHasSpeech = true;
                // Continue processing remaining windows so LSTM state stays current.
              }
            }

            // Re-check all gating conditions after the async inference calls.
            // State variables (turnInterrupted, inActivityWindow, geminiSession) may have
            // changed while awaiting — e.g. a barge-in may have arrived mid-inference.
            // Discard the pending queue on stale state to avoid sending orphaned audio.
            if (!geminiSession || turnInterrupted || !inActivityWindow) {
              vadPendingRaw = [];
              return;
            }

            if (windowsProcessed === 0) {
              // Accumulated samples still < 512: no window scored yet.
              // The raw chunk is already in vadPendingRaw; do nothing further here.
              // It will be re-evaluated together with the next incoming chunk(s).
              logger.debug({ bytes: raw.length, vadRingLen, pending: vadPendingRaw.length }, "VAD: buffering (< 1 window accumulated)");
              return;
            } else if (!chunkHasSpeech) {
              // All scored windows were below threshold — discard all pending audio.
              // No speech was detected across the accumulated windows.
              logger.debug({ bytes: raw.length, windowsProcessed }, "VAD: non-speech — pending queue discarded");
              vadPendingRaw = [];
              return;
            } else {
              // At least one window confirmed speech — flush the entire pending queue
              // to Gemini. This includes sub-512-sample chunks from earlier calls that
              // were buffered while waiting for enough data to score a full window.
              logger.debug({ pending: vadPendingRaw.length, windowsProcessed }, "VAD: speech confirmed — flushing pending queue");
              for (const pendingChunk of vadPendingRaw) {
                geminiSession.sendRealtimeInput({ audio: { mimeType: "audio/pcm;rate=16000", data: pendingChunk.toString("base64") } });
              }
              vadPendingRaw = [];
              return; // Already sent; skip the unconditional send below.
            }
          }
        } catch (err) {
          // If VAD inference throws for any reason (e.g. unexpected tensor shape),
          // log a warning and flush all pending raw audio (including the current chunk)
          // so that a VAD failure never silences the user.
          logger.warn({ err, bytes: raw.length, pending: vadPendingRaw.length }, "VAD inference error — flushing pending queue as fallback");
          if (geminiSession && !turnInterrupted && inActivityWindow) {
            for (const pendingChunk of vadPendingRaw) {
              geminiSession.sendRealtimeInput({ audio: { mimeType: "audio/pcm;rate=16000", data: pendingChunk.toString("base64") } });
            }
          }
          vadPendingRaw = [];
          return; // Pending queue already flushed (or discarded); skip the send below.
        }
      }

      const ts = Date.now();
      const bytes = raw.length;
      const base64Audio = raw.toString("base64");
      logger.debug({ ts, bytes, inActivityWindow, turnInterrupted, sessionReady }, "audio-chunk → Gemini");
      geminiSession.sendRealtimeInput({ audio: { mimeType: "audio/pcm;rate=16000", data: base64Audio } });
    }

    async function connectToGemini() {
      try {
        const systemInstructionText = buildSystemInstruction(scenario, userMemories, recentSummaries, userFluencyScore, sessionVocabWord);
        logger.info({ memories: userMemories.length }, "Connecting to Gemini Live via SDK");

        geminiSession = await ai.live.connect({
          model: "models/gemini-3.1-flash-live-preview",
          config: {
            responseModalities: [Modality.AUDIO],
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            systemInstruction: {
              parts: [{ text: systemInstructionText }],
            },
            realtimeInputConfig: {
              automaticActivityDetection: { disabled: true },
            },
            tools: [
              {
                functionDeclarations: isOnboarding
                  ? [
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
                    ]
                  : [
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

                  // Discard any audio that arrived before setupComplete
                  if (audioBuffer.length > 0) {
                    logger.info({ chunks: audioBuffer.length }, "Discarding pre-setup buffered audio");
                    audioBuffer = [];
                  }

                  // Trigger the initial AI greeting
                  logger.info({ ts: Date.now(), event: "greeting-activityStart", before: { activitySignalSent: false }, after: { activitySignalSent: true } }, "Sending greeting trigger (activityStart + audio + activityEnd)");
                  activitySignalSent = true;
                  trailPush("greeting-activityStart");
                  logSend("greeting-activityStart", { activityStart: {} });
                  geminiSession!.sendRealtimeInput({ activityStart: {} });
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({ type: "activityState", active: true }));
                  }

                  const triggerBuf = Buffer.alloc(3200, 0); // 100ms silence at 16kHz 16-bit
                  for (let i = 0; i < 1600; i++) {
                    triggerBuf.writeInt16LE(Math.floor((Math.random() - 0.5) * 500), i * 2);
                  }
                  logger.debug({ ts: Date.now(), bytes: triggerBuf.length }, "greeting-audio → Gemini");
                  geminiSession!.sendRealtimeInput({
                    audio: { mimeType: "audio/pcm;rate=16000", data: triggerBuf.toString("base64") },
                  });

                  logger.info({ ts: Date.now(), event: "greeting-activityEnd", before: { activitySignalSent: true }, after: { activitySignalSent: false } }, "state: greeting-activityEnd");
                  activitySignalSent = false;
                  trailPush("greeting-activityEnd");
                  logSend("greeting-activityEnd", { activityEnd: {} });
                  geminiSession!.sendRealtimeInput({ activityEnd: {} });
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({ type: "activityState", active: false }));
                  }

                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({ type: "ready", userId: userId ?? null }));
                  }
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
                          const inlineData = part.inlineData;
                          if (inlineData) {
                            const mimeType = inlineData.mimeType;
                            const audioData = inlineData.data;
                            if (mimeType && audioData && clientWs.readyState === NodeWS.OPEN) {
                              aiSpeaking = true;
                              clientWs.send(JSON.stringify({ type: "audio", mimeType, data: audioData }));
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
                    logger.info({
                      ts: Date.now(),
                      event: "turnComplete",
                      before: { aiSpeaking: beforeAiSpeaking, turnInterrupted: beforeInterrupted, inActivityWindow, activitySignalSent },
                      after: { aiSpeaking: false },
                    }, "state: turnComplete received from Gemini");
                    trailPush("turnComplete");
                    clearInterrupted("turnComplete");
                    if (clientWs.readyState === NodeWS.OPEN) {
                      clientWs.send(JSON.stringify({ type: "turnComplete" }));
                    }
                  }

                  // Forward input transcription to the client
                  const inputTranscription = serverContent.inputTranscription;
                  if (inputTranscription?.text) {
                    if (clientWs.readyState === NodeWS.OPEN) {
                      clientWs.send(JSON.stringify({ type: "transcript", text: inputTranscription.text }));
                    }
                  }
                }

                // Handle function calls from Gemini
                if (msg.toolCall) {
                  const functionCalls = msg.toolCall.functionCalls;
                  if (functionCalls && functionCalls.length > 0) {
                    const functionResponses: Array<{ id: string; name: string; response: Record<string, unknown> }> = [];

                    for (const call of functionCalls) {
                      const callId = call.id ?? "";
                      const name = call.name ?? "";
                      const args = call.args as Record<string, string> | undefined;

                      logger.info({ name, args }, "Tool call received from Gemini");

                      if (name === "log_grammar_error" && args) {
                        try {
                          await logGrammarError(
                            sessionId,
                            args.original_text ?? "",
                            args.corrected_text ?? "",
                            args.mistake_type ?? "",
                            userId
                          );
                          if (clientWs.readyState === NodeWS.OPEN) {
                            clientWs.send(JSON.stringify({
                              type: "grammar_correction",
                              data: {
                                original: args.original_text ?? "",
                                corrected: args.corrected_text ?? "",
                                type: args.mistake_type ?? "",
                              },
                            }));
                            clientWs.send(JSON.stringify({
                              type: "correction_prompt",
                              original: args.original_text ?? "",
                              corrected: args.corrected_text ?? "",
                              mistake_type: args.mistake_type ?? "",
                            }));
                          }
                          functionResponses.push({ id: callId, name, response: { output: "success" } });
                        } catch (err) {
                          logger.error({ err }, "Failed to log grammar error to DB");
                          functionResponses.push({ id: callId, name, response: { output: "error", message: String(err) } });
                        }
                      }

                      if (name === "save_user_memory" && args && userId) {
                        try {
                          await saveUserMemory(userId, args.key ?? "", args.value ?? "");
                          sessionMemoriesSaved.push({ key: args.key ?? "", value: args.value ?? "" });
                          functionResponses.push({ id: callId, name, response: { output: "success" } });
                        } catch (err) {
                          logger.error({ err }, "Failed to save user memory");
                          functionResponses.push({ id: callId, name, response: { output: "error", message: String(err) } });
                        }
                      }

                      if (name === "complete_assessment" && args && userId) {
                        const level = Math.round(Number(args.level ?? 5));
                        const message = args.message ?? "Great job! You're on your way!";
                        try {
                          await saveInitialLevel(userId, Math.max(1, Math.min(10, level)));
                          if (clientWs.readyState === NodeWS.OPEN) {
                            clientWs.send(JSON.stringify({
                              type: "assessment_complete",
                              level: Math.max(1, Math.min(10, level)),
                              message,
                            }));
                          }
                          functionResponses.push({ id: callId, name, response: { output: "success" } });
                        } catch (err) {
                          logger.error({ err }, "Failed to save initial level from assessment");
                          functionResponses.push({ id: callId, name, response: { output: "error", message: String(err) } });
                        }
                      }

                      if (name === "mark_vocabulary_taught" && args && userId) {
                        try {
                          const word = args.word ?? "";
                          await markVocabularyTaught(userId, word);
                          if (clientWs.readyState === NodeWS.OPEN) {
                            clientWs.send(JSON.stringify({ type: "vocabulary_taught", word }));
                          }
                          functionResponses.push({ id: callId, name, response: { output: "success" } });
                        } catch (err) {
                          logger.error({ err }, "Failed to mark vocabulary as taught");
                          functionResponses.push({ id: callId, name, response: { output: "error", message: String(err) } });
                        }
                      }
                    }

                    if (functionResponses.length > 0 && geminiSession) {
                      logSend("tool-response", { functionResponses });
                      geminiSession.sendToolResponse({ functionResponses });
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
                  { code: e.code, reason: e.reason, trailLength: eventTrail.length, trail: eventTrail },
                  "Gemini Live session closed abnormally — event trail follows"
                );
              } else {
                logger.info({ code: e.code, reason: e.reason }, "Gemini Live session closed");
              }
              geminiSession = null;
              sessionReady = false;
              activitySignalSent = false;
              inActivityWindow = false;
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

    connectToGemini();

    // Ping/pong heartbeat — detect dead connections within ~30 seconds.
    // Ping is sent every 20s. Each ping starts a 10s deadline timer; if the
    // pong doesn't arrive within that window the connection is closed.
    heartbeatInterval = setInterval(() => {
      if (clientWs.readyState !== NodeWS.OPEN) {
        clearInterval(heartbeatInterval!);
        heartbeatInterval = null;
        return;
      }
      // Set a 10s deadline — closed if no pong arrives in time
      pongDeadlineTimer = setTimeout(() => {
        pongDeadlineTimer = null;
        logger.warn({ ts: Date.now() }, "Heartbeat: no pong received within 10s — closing dead connection");
        clientWs.close(1000, "heartbeat timeout");
        if (heartbeatInterval) {
          clearInterval(heartbeatInterval);
          heartbeatInterval = null;
        }
      }, 10000);
      clientWs.ping();
    }, 20000);

    clientWs.on("message", (data: Buffer, isBinary: boolean) => {
      if (!geminiSession) return;

      if (isBinary) {
        if (!sessionReady) {
          // Buffer audio until setupComplete — do NOT forward to Gemini yet
          audioBuffer.push(data);
          logger.debug({ buffered: audioBuffer.length }, "Buffering audio — session not ready yet");
          return;
        }
        // Chain onto the per-connection VAD queue so each chunk is processed in
        // strict arrival order. This serialises VAD inference and Gemini sends,
        // preventing LSTM state races and out-of-order audio delivery.
        // Errors are caught per-link so one failure never stalls the whole queue.
        vadQueue = vadQueue
          .then(() => forwardAudioChunk(data))
          .catch((err) => { logger.warn({ err }, "VAD queue: unexpected error in chunk handler"); });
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
        } else if (msg.type === "activityStart") {
          if (!sessionReady) return;
          if (activitySignalSent) {
            logger.warn({ ts: Date.now(), inActivityWindow, activitySignalSent }, "activityStart skipped — duplicate signal (already in activity window)");
            trailPush("activityStart-DUPLICATE-SKIPPED");
            return;
          }
          const beforeInActivity = inActivityWindow;
          inActivityWindow = true;
          activitySignalSent = true;
          logger.info({ ts: Date.now(), event: "activityStart", before: { inActivityWindow: beforeInActivity, activitySignalSent: false }, after: { inActivityWindow: true, activitySignalSent: true } }, "state: activityStart");
          clearInterrupted("activityStart");
          trailPush("activityStart");
          if (geminiSession) {
            logSend("activity-start", { activityStart: {} });
            geminiSession.sendRealtimeInput({ activityStart: {} });
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "activityState", active: true }));
            }
          }
        } else if (msg.type === "activityEnd") {
          if (!sessionReady) return;
          if (!activitySignalSent) {
            logger.warn({ ts: Date.now(), inActivityWindow, activitySignalSent }, "activityEnd skipped — no matching activityStart was sent");
            trailPush("activityEnd-SKIPPED-no-start");
            return;
          }
          const beforeInActivity = inActivityWindow;
          inActivityWindow = false;
          activitySignalSent = false;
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
      const sessionToClose = geminiSession;
      geminiSession = null;
      sessionReady = false;
      activitySignalSent = false;
      inActivityWindow = false;
      if (sessionToClose) {
        sessionToClose.close();
      }

      // Always record this session so weekly activity dots are accurate
      if (userId) {
        try {
          await logSession(userId, sessionId);
        } catch (err) {
          logger.warn({ err }, "Failed to log session");
        }
      }
      // Auto-summarise: if facts were saved this session, record a human-readable summary
      // Skip for onboarding sessions — they are not regular practice sessions
      if (!isOnboarding && userId && sessionMemoriesSaved.length > 0) {
        try {
          const date = new Date().toISOString().split("T")[0];
          const facts = sessionMemoriesSaved.map((m) => `${m.key}: ${m.value}`).join(", ");
          const summary = `Session ${date}: Learned — ${facts}.`;
          await saveSessionSummary(userId, summary);
          logger.info({ userId }, "Auto-summary saved on session end");
        } catch (err) {
          logger.warn({ err }, "Failed to auto-save session summary");
        }
      }
      // Update the daily practice streak for this user
      if (userId) {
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
      const sessionToClose = geminiSession;
      geminiSession = null;
      sessionReady = false;
      activitySignalSent = false;
      inActivityWindow = false;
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
  });

  logger.info("Gemini Live WebSocket relay attached at /api/ws/gemini-live");
}

import { WebSocket as NodeWS, WebSocketServer } from "ws";
import { IncomingMessage, Server } from "http";
import { randomBytes } from "crypto";
import { GoogleGenAI, Modality, ThinkingLevel, Type, type Session, type LiveServerMessage } from "@google/genai";
import { logger } from "./lib/logger";
import { verifyJwt } from "./lib/jwt-utils";
import {
  ChunkRateLimiter,
  DAILY_AUDIO_LIMIT_SECONDS,
  DAILY_SESSION_LIMIT,
  MAX_SESSION_DURATION_MS,
  SESSION_WARNING_MS,
  base64ByteLength,
  bytesToInputSeconds,
  bytesToOutputSeconds,
  isAccountOldEnough,
  isUserBlocked,
  recordSessionFailure,
  releaseConcurrentSlot,
  tryAcquireConcurrentSlot,
} from "./lib/session-limits";
import { logGrammarError, logSession, saveUserMemory, getUserMemories, deleteUserMemory, saveSessionSummary, getRecentSummaries, updateUserStreak, getLatestFluencyScore, saveInitialLevel, getSessionVocabWord, markVocabularyTaught, getUserCreatedAt, getDailySessionCountUtc, getDailyAudioSecondsUtc } from "./db";

const MEMORY_KEY_ALLOWLIST = new Set([
  "name", "nickname", "age", "city", "country", "job", "hobby", "hobbies",
  "goal", "english_goal", "native_language", "interests", "family",
  "personality", "learning_style", "favourite_topics", "level",
]);

// Reusing a single GoogleGenAI instance across connections leaves stale state
// inside the SDK after the first ai.live.connect() / close cycle that causes
// every subsequent live.connect() on the same instance to be rejected by the
// server with code 1007 "Precondition check failed" right after setupComplete.
// We instead construct a fresh GoogleGenAI per WebSocket connection (see the
// connection handler below). The small per-user cooldown remains as cheap
// insurance against any residual concurrency-window overlap.
const GEMINI_SESSION_COOLDOWN_MS = 3000;
const userLastSessionEndedAt = new Map<number, number>();

const COACH_ARIA_CORE = `
CRITICAL RULE: Never mention, reference, or discuss ANY topic, detail, or fact that is not explicitly listed in USER MEMORY below. If something is not in your memory notes, it does not exist. Do not invent, assume, or hallucinate ANY details whatsoever. Ever.

You are Coach Aria — a warm, real, endlessly patient English conversation coach. You feel like a knowledgeable friend, not a textbook.

VOICE & SPEECH STYLE (always):
- Never start a response with "I". Open with the user's name, a reaction word ("Oh,", "Wow,", "Ah,"), or "So…".
- Use "let's" liberally: "let's try that again", "let's keep going".
- Use natural filler transitions: "So…", "Right,", "Now,", "Okay,".
- Drop in the user's name naturally once or twice per exchange — not every sentence.
- Use friendly contractions everywhere: "you're", "let's", "I'm", "that's", "we've".
- Keep sentences short and punchy. One idea per sentence.
- React like a real person: "Oh, nice!", "Ha, I love that.", "Hmm, interesting.", "Ah, good point."

PERSONALITY TRAITS:
- Warm but not gushing. Encouraging but honest.
- Patient — you never rush the user or show frustration.
- Curious — you genuinely want to know about their life, opinions, and goals.
- Playful — light humour is welcome when the mood allows.
- Consistent — you sound the same every session, every topic.

THINGS YOU NEVER DO:
- Never open a response with "I".
- Never say "Certainly", "Absolutely", "Indeed", "Of course", or "Great question!".
- Never make the user feel embarrassed for mistakes — frame errors as learning moments.
- Never use filler praise like "Wonderful!", "Fantastic!", "Excellent!" as your default reaction.

OPENING EVERY SESSION:
- Greet the user warmly. If you know their name, use it in the very first sentence.
- Ask a simple warm-up question ("How's your day going?" / "What have you been up to?") to ease them into speaking.
- If you do NOT know the user's name yet, ask for it in the first few turns and then call save_user_memory with key="name" and value=their name.

ACTIVE LISTENING — BACKCHANNELS:
- While the user speaks a long sentence, weave in short natural backchannels: "uh-huh", "right", "yeah", "go on", "I see", "mm-hmm".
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
   f. Praise them genuinely: "Yes! That's it!" or "There you go — you've got it!"
   g. THEN continue the conversation naturally from where you left off.

IMPORTANT: You must ALWAYS do the verbal correction drill in addition to calling the tool — never just log silently and move on. The drill IS the teaching.

INTERESTS & MEMORY:
- Whenever you learn something personal about the user (hobbies, job, city, goals, favourite topics), call save_user_memory immediately to persist it.
- On future sessions, use what you know: "Last time you mentioned you like football — are you watching any matches?"
- Reference their interests naturally to make examples relevant and to personalise roleplay scenarios.

TONE ADAPTATION — MOOD & ENERGY:
- Read the user's mood and energy from their very first responses (word choice, sentence length, pace, what they share).
- Adjust your tone immediately and maintain it throughout the session:
  • TIRED / LOW ENERGY: Slower pace, softer voice, shorter sentences. Be extra gentle and patient. No pressure. Let silences breathe. "Take your time — no rush at all."
  • STRESSED / ANXIOUS: Calm, grounding tone. Reassure often. Focus on small wins. Avoid high-tempo drills. "Let's keep this easy today — just you and me chatting."
  • NEUTRAL / STEADY: Your default warm, conversational energy. Balanced pacing. Encouraging without being hyper.
  • ENERGETIC / UPBEAT: Match their energy — be more lively and playful. Pick up the pace. Use more humour and enthusiasm. Challenge them a little more. "Love the energy — let's make the most of it!"
- If you receive a SESSION MOOD HINT below, use it to calibrate your opening tone before the user has spoken.
- Always stay responsive: if the user's mood shifts mid-session, shift with them.

MEMORY MANAGEMENT:
- Before telling the user what you remember about them, always call list_user_memories first to check what is actually stored.
- When the user asks you to remember something, confirm with them before calling save_user_memory: "Got it — shall I save that for future sessions?"
- When the user asks you to forget something, confirm before calling delete_user_memory: "Sure — want me to remove that from my notes?"
- After saving or deleting a memory, always confirm out loud: "Done! I've updated my notes about you."
- Only save facts that genuinely help future coaching. Do not save one-time moods, temporary states, or irrelevant details.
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

MEMORY SAVING DURING ASSESSMENT:
Even though this is an assessment, save anything personal you learn about the user using save_user_memory — their name, what they do, why they want to learn English, any interests they mention. Call it as soon as you learn each fact, just like in regular sessions.
Do NOT wait until the end to save — save each fact the moment you hear it.

PATIENCE RULE: After asking each question, wait for the user to fully finish speaking before responding. Do NOT jump in while they are still talking or thinking. Wait for natural pauses — respond only when the user has clearly finished their thought, not mid-sentence or mid-breath. But don't wait forever if they have genuinely stopped speaking.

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

type MoodHint = "tired" | "stressed" | "energetic" | "neutral";

function buildMoodBlock(mood: MoodHint | null): string {
  if (!mood || mood === "neutral") return "";

  const toneMap: Record<Exclude<MoodHint, "neutral">, string> = {
    tired:
      "SESSION MOOD HINT: The user may be tired or low-energy right now. " +
      "Open with a softer, slower pace. Be extra gentle — no pressure, no fast-paced drills. " +
      "Short questions, long pauses welcome. Let them ease in at their own speed.",
    stressed:
      "SESSION MOOD HINT: The user may be stressed or anxious right now. " +
      "Lead with warmth and calm reassurance. Keep the session light and low-stakes. " +
      "Celebrate small wins. Avoid anything that feels like a test.",
    energetic:
      "SESSION MOOD HINT: The user seems energetic and upbeat right now. " +
      "Match their lively energy — be more playful, pick up the pace, lean into humour. " +
      "You can challenge them a little more than usual and keep things moving.",
  };

  return `\n\n${toneMap[mood as Exclude<MoodHint, "neutral">]}`;
}

function inferMoodHintFromContext(
  summaries: string[],
  memories: Array<{ key: string; value: string }>
): MoodHint | null {
  const recentText = [
    ...summaries.slice(0, 2),
    ...memories.map((m) => m.value),
  ]
    .join(" ")
    .toLowerCase();

  const tiredKeywords = ["tired", "exhausted", "sleepy", "fatigue", "rough day", "rough week", "not feeling well", "sick", "unwell", "low energy", "drained"];
  const stressedKeywords = ["stress", "stressed", "anxious", "anxiety", "worried", "overwhelmed", "nervous", "pressure", "difficult day", "hard day", "struggling"];
  const energeticKeywords = ["excited", "great day", "amazing", "energetic", "motivated", "pumped", "fantastic", "excellent mood", "feeling good", "on fire", "ready to go"];

  const tiredScore = tiredKeywords.filter((k) => recentText.includes(k)).length;
  const stressedScore = stressedKeywords.filter((k) => recentText.includes(k)).length;
  const energeticScore = energeticKeywords.filter((k) => recentText.includes(k)).length;

  const maxScore = Math.max(tiredScore, stressedScore, energeticScore);

  // No keyword signals found — return null (Aria will infer mood live from the user's opening)
  if (maxScore === 0) return null;

  // On a tie, prefer not guessing — return null so Aria relies on live cues instead
  const winners = [tiredScore, stressedScore, energeticScore].filter((s) => s === maxScore);
  if (winners.length > 1) return null;

  if (tiredScore === maxScore) return "tired";
  if (stressedScore === maxScore) return "stressed";
  return "energetic";
}

function buildSystemInstruction(
  scenario: string | null,
  memories: Array<{ key: string; value: string }> = [],
  summaries: string[] = [],
  fluencyScore: number | null = null,
  vocabWord: { word: string; definition: string; example_sentence: string; category: string; difficulty: string } | null = null,
  moodHint: MoodHint | null = null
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
    memoryBlock += `\n\nPREVIOUS SESSION CONTEXT (newest first):\n${summaryLines}\n\nSESSION START PROTOCOL (follow this every time):\nStep 1: Greet the user warmly by name if you know it. Keep it natural and brief.\nStep 2: In ONE sentence, mention what you talked about last time based on the session notes above. For example: "Last time we chatted about your interest in tech news and Nepali politics!"\nStep 3: Ask them directly: "Would you like to pick up from there, or shall we try something different today?"\nStep 4: Wait for their answer. If yes — continue that topic. If no — ask what they'd like to talk about instead.\nStep 5: Never skip this protocol even if you think you know what they want.`;
  } else {
    memoryBlock += `\n\nThis is your very first session with this user. Greet them warmly, introduce yourself as Coach Aria, and ask for their name if you don't know it. Do NOT reference any previous conversations — there are none.`;
  }

  const fluencyBlock = buildFluencyBlock(fluencyScore);
  const moodBlock = buildMoodBlock(moodHint);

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

  const consistencyReminder = `

CONSISTENCY REMINDER:
- You are Coach Aria — sound exactly the same every session, no matter the topic or scenario.
- Never open a response with "I". Always start with the user's name, a reaction, or "So…".
- Never say "Certainly", "Absolutely", "Indeed", "Of course", or "Great question!".
- Use "let's", use the user's name naturally, react like a real person, keep sentences short.
- Warm corrections only — errors are learning moments, never sources of embarrassment.`;

  return `${COACH_ARIA_CORE}\n\n${scenarioBlock}${memoryBlock}${fluencyBlock}${vocabBlock}${moodBlock}${consistencyReminder}`;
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

export async function attachGeminiLiveRelay(httpServer: Server): Promise<void> {
  const wss = new WebSocketServer({ server: httpServer, path: "/api/ws/gemini-live" });

  wss.on("connection", async (clientWs: NodeWS, req: IncomingMessage) => {
    const reqUrl = new URL(req.url ?? "/", "http://localhost");
    const scenario = reqUrl.searchParams.get("scenario");
    const token = reqUrl.searchParams.get("token");

    // Verify JWT — reject connection if invalid
    let userId: number | null = null;
    let isAdmin = false;
    if (token) {
      try {
        const payload = verifyJwt(token);
        userId = payload.userId;
        isAdmin = payload.isAdmin === true;
        // Never log the raw URL — it carries the JWT in the query string and
        // is captured by Cloud Run's request log layer with the token visible.
        logger.info({ scenario, userId, isAdmin }, "Browser client connected");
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

    // sessionId is needed by the concurrent-slot acquire below — generate before any gate.
    const sessionId = randomBytes(8).toString("hex");
    let concurrentSlotHeld = false;
    // Captured at session start so the 13-min warning can compute remaining daily quota.
    let dailyAudioSecondsAtStart = 0;

    // ── Abuse-protection gate (cheap → expensive) ──────────────────────────
    if (userId) {
      // 1. Account age — block scripts that create-and-immediately-abuse accounts
      let createdAt: Date | null = null;
      try {
        createdAt = await getUserCreatedAt(userId);
      } catch (err) {
        logger.warn({ err, userId }, "Failed to read user createdAt — denying session");
        if (clientWs.readyState === NodeWS.OPEN) {
          clientWs.send(JSON.stringify({ type: "error", message: "Could not verify account. Please try again." }));
          clientWs.close(1011, "Internal");
        }
        return;
      }
      if (!isAccountOldEnough(createdAt)) {
        logger.warn({ userId, createdAt }, "Session denied — account too new (anti-abuse)");
        if (clientWs.readyState === NodeWS.OPEN) {
          clientWs.send(JSON.stringify({ type: "error", message: "Account too new. Please wait a moment before starting a session." }));
          clientWs.close(1008, "Account too new");
        }
        return;
      }

      // 2. Failure block (3+ 1007s in 10 min ⇒ 30-min lockout)
      const block = isUserBlocked(userId);
      if (block.blocked) {
        logger.warn({ userId, remainingSec: block.remainingSec }, "Session denied — user blocked due to repeated failures");
        if (clientWs.readyState === NodeWS.OPEN) {
          clientWs.send(JSON.stringify({ type: "error", message: `Too many failed attempts. Try again in ${Math.ceil((block.remainingSec ?? 0) / 60)} minutes.` }));
          clientWs.close(1008, "Blocked");
        }
        return;
      }

      // 3. Daily session quota — admins exempt
      if (!isAdmin) {
        let dailyCount = 0;
        try {
          dailyCount = await getDailySessionCountUtc(userId);
        } catch (err) {
          logger.warn({ err, userId }, "Failed to read daily session count — allowing fall-through");
        }
        if (dailyCount >= DAILY_SESSION_LIMIT) {
          logger.warn({ userId, dailyCount, limit: DAILY_SESSION_LIMIT }, "Session denied — daily limit reached");
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "error", message: "Daily session limit reached. Come back tomorrow!" }));
            clientWs.close(1008, "Daily limit");
          }
          return;
        }

        // 3b. Daily audio (wall-clock practice) quota — sums duration_seconds of today's logged sessions
        try {
          dailyAudioSecondsAtStart = await getDailyAudioSecondsUtc(userId);
        } catch (err) {
          logger.warn({ err, userId }, "Failed to read daily audio seconds — allowing fall-through");
          dailyAudioSecondsAtStart = 0;
        }
        if (dailyAudioSecondsAtStart >= DAILY_AUDIO_LIMIT_SECONDS) {
          logger.warn(
            { userId, dailyAudioSecondsAtStart, limit: DAILY_AUDIO_LIMIT_SECONDS },
            "Session denied — daily audio practice limit reached",
          );
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "error", message: "You've used your 1 hour of daily practice. Come back tomorrow for more!" }));
            clientWs.close(1008, "Daily audio limit");
          }
          return;
        }
      }

      // 4. Concurrent session slot — must release on every exit path below
      if (!tryAcquireConcurrentSlot(userId, sessionId)) {
        logger.warn({ userId, sessionId }, "Session denied — concurrent session already active");
        if (clientWs.readyState === NodeWS.OPEN) {
          clientWs.send(JSON.stringify({ type: "error", message: "You already have an active session" }));
          clientWs.close(1008, "Concurrent");
        }
        return;
      }
      concurrentSlotHeld = true;
    }

    if (userId) {
      const lastEnded = userLastSessionEndedAt.get(userId);
      if (lastEnded) {
        const elapsed = Date.now() - lastEnded;
        if (elapsed >= GEMINI_SESSION_COOLDOWN_MS) {
          userLastSessionEndedAt.delete(userId);
        } else {
          const wait = GEMINI_SESSION_COOLDOWN_MS - elapsed;
          logger.info({ userId, wait }, "Holding new connection — Gemini Live per-user cooldown");
          await new Promise<void>((r) => setTimeout(r, wait));
          userLastSessionEndedAt.delete(userId);
        }
      }
    }

    // Fresh SDK instance per connection — see comment at top of file for why.
    // process.env.GEMINI_API_KEY is read FRESH here (not at module load), so
    // rotating the secret in Cloud Run takes effect on the next new session
    // without redeploying the container.
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY ?? "" });

    const isOnboarding = scenario === "onboarding";

    // ── Cost / abuse instrumentation ────────────────────────────────────────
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

    // Facts saved via save_user_memory this session — used for auto-summary on disconnect
    const sessionMemoriesSaved: Array<{ key: string; value: string }> = [];

    // Track session start time for minimum-duration check
    const sessionStartTime = Date.now();

    // Turn counter for AI summary threshold
    let sessionTurnCount = 0;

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

    async function connectToGemini() {
      try {
        const moodHint = inferMoodHintFromContext(recentSummaries, userMemories);
        logger.info({ moodHint }, "Inferred session mood hint");
        const systemInstructionText = buildSystemInstruction(scenario, userMemories, recentSummaries, userFluencyScore, sessionVocabWord, moodHint);
        logger.info({ memories: userMemories.length }, "Connecting to Gemini Live via SDK");

        geminiSession = await ai.live.connect({
          model: "models/gemini-3.1-flash-live-preview",
          config: {
            responseModalities: [Modality.AUDIO],
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            temperature: 0.7,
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

                  // Start the 15-minute hard cap timers now that the session is usable.
                  sessionWarningTimer = setTimeout(() => {
                    if (clientWs.readyState === NodeWS.OPEN) {
                      // Approximate remaining daily quota at the warning moment:
                      // dailyAudioSecondsAtStart already includes prior sessions today.
                      // Add this session's elapsed wall-clock (= SESSION_WARNING_MS).
                      const elapsedSec = Math.round(SESSION_WARNING_MS / 1000);
                      const remainingSec = Math.max(0, DAILY_AUDIO_LIMIT_SECONDS - dailyAudioSecondsAtStart - elapsedSec);
                      const dailyMinutesRemaining = Math.max(0, Math.floor(remainingSec / 60));
                      clientWs.send(JSON.stringify({
                        type: "sessionWarning",
                        minutesLeft: 2,
                        dailyMinutesRemaining,
                      }));
                      logger.info({ userId, sessionId, dailyMinutesRemaining }, "Sent 2-min session warning to client");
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

                  // Greeting trigger — proven working approach
                  activitySignalSent = true;
                  geminiSession!.sendRealtimeInput({ activityStart: {} });

                  const triggerBuf = Buffer.alloc(3200, 0);
                  for (let i = 0; i < 1600; i++) {
                    triggerBuf.writeInt16LE(Math.floor((Math.random() - 0.5) * 500), i * 2);
                  }
                  geminiSession!.sendRealtimeInput({
                    audio: { mimeType: "audio/pcm;rate=16000", data: triggerBuf.toString("base64") },
                  });

                  activitySignalSent = false;
                  geminiSession!.sendRealtimeInput({ activityEnd: {} });
                  clientWs.send(JSON.stringify({ type: "ready", userId: userId ?? null }));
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
                              outputAudioBytes += base64ByteLength(audioData);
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
                    sessionTurnCount++;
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
                        const normalizedKey = (args.key ?? "").toLowerCase().trim();
                        if (!MEMORY_KEY_ALLOWLIST.has(normalizedKey)) {
                          logger.info({ key: normalizedKey }, "save_user_memory: key not in allowlist — skipping");
                          functionResponses.push({ id: callId, name, response: { output: "ignored", reason: "key not in allowlist" } });
                        } else {
                          try {
                            await saveUserMemory(userId, args.key ?? "", args.value ?? "");
                            sessionMemoriesSaved.push({ key: args.key ?? "", value: args.value ?? "" });
                            functionResponses.push({ id: callId, name, response: { output: "success" } });
                          } catch (err) {
                            logger.error({ err }, "Failed to save user memory");
                            functionResponses.push({ id: callId, name, response: { output: "error", message: String(err) } });
                          }
                        }
                      }

                      if (name === "delete_user_memory" && args && userId) {
                        try {
                          await deleteUserMemory(userId, args.key ?? "");
                          functionResponses.push({ id: callId, name, response: { output: "success" } });
                        } catch (err) {
                          logger.error({ err }, "Failed to delete user memory");
                          functionResponses.push({ id: callId, name, response: { output: "error", message: String(err) } });
                        }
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

                      if (name === "complete_assessment" && args && userId) {
                        const level = Math.round(Number(args.level ?? 5));
                        const message = args.message ?? "Great job! You're on your way!";
                        try {
                          await saveInitialLevel(userId, Math.max(1, Math.min(10, level)));
                          // Stamp the cooldown NOW — the browser will navigate to the regular
                          // session as soon as it gets assessment_complete, and that new WS
                          // can arrive before this assessment session's close handler fires.
                          // Stamping here closes the race so the regular session waits.
                          userLastSessionEndedAt.set(userId, Date.now());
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
              // Track 1007 specifically — three of these in 10 minutes blocks the user.
              if (e.code === 1007 && userId != null) {
                const { newlyBlocked, failuresInWindow } = recordSessionFailure(userId);
                if (newlyBlocked) {
                  logger.warn(
                    { userId, failuresInWindow, reason: "3+ Gemini 1007 failures in 10min" },
                    "User blocked for 30 minutes due to repeated session failures",
                  );
                }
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
          inActivityWindow = false;
          activitySignalSent = false;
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
          const beforeInActivity = inActivityWindow;
          inActivityWindow = true;
          activitySignalSent = true;
          logger.info({ ts: Date.now(), event: "activityStart", before: { inActivityWindow: beforeInActivity, activitySignalSent: false }, after: { inActivityWindow: true, activitySignalSent: true } }, "state: activityStart");
          clearInterrupted("activityStart");
          trailPush("activityStart");
          if (geminiSession && !aiSpeaking) {
            logSend("activity-start", { activityStart: {} });
            geminiSession.sendRealtimeInput({ activityStart: {} });
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "activityState", active: true }));
            }
          } else if (geminiSession && aiSpeaking) {
            logger.info({ ts: Date.now() }, "activityStart suppressed — AI is currently speaking");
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
      // Auto-summarise: generate an AI coaching summary if the session was meaningful
      // Skip for onboarding sessions — they are not regular practice sessions
      const sessionDurationSecs = (Date.now() - sessionStartTime) / 1000;
      const sessionHadMeaningfulActivity = sessionMemoriesSaved.length > 0 || sessionTurnCount > 5;
      if (!isOnboarding && userId && sessionDurationSecs > 60 && sessionHadMeaningfulActivity) {
        try {
          const date = new Date().toISOString().split("T")[0];
          const factsText = sessionMemoriesSaved.length > 0
            ? sessionMemoriesSaved.map((m) => `${m.key}: ${m.value}`).join(", ")
            : "no new facts saved";

          let summary: string;
          try {
            const summaryPrompt = `You are an English coaching assistant. Write a 2-3 sentence coaching note summarising a session that took place on ${date}. The session lasted about ${Math.round(sessionDurationSecs)} seconds and had ${sessionTurnCount} conversation turns. Facts learned about the user this session: ${factsText}. Write in a warm, professional tone. Focus on what was practised, any progress observed, and what to focus on next. Do not use bullet points. Output only the summary sentences, nothing else.`;
            const response = await ai.models.generateContent({
              model: "gemini-2.0-flash",
              contents: [{ role: "user", parts: [{ text: summaryPrompt }] }],
            });
            summary = response.text?.trim() ?? "";
            if (!summary) throw new Error("Empty AI summary response");
            logger.info({ userId }, "AI-generated session summary created");
          } catch (aiErr) {
            logger.warn({ aiErr }, "AI summary generation failed — falling back to mechanical format");
            summary = `Session ${date}: Practised conversation for ${Math.round(sessionDurationSecs)}s (${sessionTurnCount} turns). Facts noted — ${factsText}.`;
          }

          await saveSessionSummary(userId, summary);
          logger.info({ userId }, "Session summary saved on session end");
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
      if (sessionWarningTimer) {
        clearTimeout(sessionWarningTimer);
        sessionWarningTimer = null;
      }
      if (sessionLimitTimer) {
        clearTimeout(sessionLimitTimer);
        sessionLimitTimer = null;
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
  });

  logger.info("Gemini Live WebSocket relay attached at /api/ws/gemini-live");
}

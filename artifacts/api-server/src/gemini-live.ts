import { WebSocket as NodeWS, WebSocketServer } from "ws";
import { IncomingMessage, Server } from "http";
import { randomBytes } from "crypto";
import jwt from "jsonwebtoken";
import { logger } from "./lib/logger";
import { logGrammarError, logSession, saveUserMemory, getUserMemories, saveSessionSummary, getRecentSummaries, updateUserStreak, getLatestFluencyScore, saveInitialLevel, getSessionVocabWord, markVocabularyTaught } from "./db";

const JWT_SECRET = process.env["JWT_SECRET"] ?? "english-tutor-dev-secret-change-in-prod";

const GEMINI_WS_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${process.env.GEMINI_API_KEY}`;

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

// Send a message to Gemini with full logging
function sendToGemini(ws: NodeWS, msg: unknown, label: string): void {
  const json = JSON.stringify(msg);
  logOutgoing(label, json);
  ws.send(json);
}

export function attachGeminiLiveRelay(httpServer: Server): void {
  const wss = new WebSocketServer({ server: httpServer, path: "/api/ws/gemini-live" });

  wss.on("connection", async (clientWs: NodeWS, req: IncomingMessage) => {
    const reqUrl = new URL(req.url ?? "/", "http://localhost");
    const scenario = reqUrl.searchParams.get("scenario");
    const token = reqUrl.searchParams.get("token");
    const resumptionToken = reqUrl.searchParams.get("resumption_token");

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
    let geminiWs: NodeWS | null = null;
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

    // Latest Gemini session resumption token — forwarded to client for persistence
    let latestResumptionHandle: string | null = null;
    // Facts saved via save_user_memory this session — used for auto-summary on disconnect
    const sessionMemoriesSaved: Array<{ key: string; value: string }> = [];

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
        userFluencyScore = fluencyScore;
        sessionVocabWord = vocabWord;
        logger.info({ userId, memories: userMemories.length, summaries: recentSummaries.length, userFluencyScore, vocabWord: vocabWord?.word ?? "none" }, "User context loaded");
      } catch (err) {
        logger.warn({ err }, "Failed to load user memories — starting fresh");
      }
    }

    function setInterrupted() {
      turnInterrupted = true;
      logger.info("interrupt set — dropping Gemini audio");
      if (interruptTimeout) clearTimeout(interruptTimeout);
      interruptTimeout = setTimeout(() => {
        if (turnInterrupted) {
          logger.warn("interrupt timeout — releasing interrupt gate");
          turnInterrupted = false;
          interruptTimeout = null;
        }
      }, 8000);
    }

    function clearInterrupted(reason: string) {
      if (turnInterrupted || interruptTimeout) {
        turnInterrupted = false;
        if (interruptTimeout) {
          clearTimeout(interruptTimeout);
          interruptTimeout = null;
        }
        logger.info({ reason }, "interrupt cleared");
      }
    }

    function forwardAudioChunk(raw: Buffer) {
      if (!geminiWs || geminiWs.readyState !== NodeWS.OPEN) return;
      if (turnInterrupted) return;
      if (!inActivityWindow) return;

      const base64Audio = raw.toString("base64");
      const audioMsg = {
        realtimeInput: {
          audio: {
            mimeType: "audio/pcm;rate=16000",
            data: base64Audio,
          },
        },
      };
      sendToGemini(geminiWs, audioMsg, "audio-chunk");
    }

    function connectToGemini() {
      geminiWs = new NodeWS(GEMINI_WS_URL, {
        headers: { "Content-Type": "application/json" },
      });

      geminiWs.on("open", () => {
        logger.info("Gemini Live WebSocket opened");

        const setupMsg = {
          setup: {
            model: "models/gemini-3.1-flash-live-preview",
            ...(resumptionToken ? { sessionResumption: { handle: resumptionToken } } : {}),
            systemInstruction: {
              parts: [{ text: buildSystemInstruction(scenario, userMemories, recentSummaries, userFluencyScore, sessionVocabWord) }],
            },
            generationConfig: {
              responseModalities: ["AUDIO"],
            },
            realtimeInputConfig: {
              automaticActivityDetection: {
                disabled: true,
              },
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
                          type: "OBJECT",
                          properties: {
                            level: {
                              type: "NUMBER",
                              description: "Integer fluency score from 1 (beginner) to 10 (near-native).",
                            },
                            message: {
                              type: "STRING",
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
                          type: "OBJECT",
                          properties: {
                            original_text: {
                              type: "STRING",
                              description: "The incorrect sentence or phrase as the user said it.",
                            },
                            corrected_text: {
                              type: "STRING",
                              description: "The grammatically correct version of the sentence.",
                            },
                            mistake_type: {
                              type: "STRING",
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
                          type: "OBJECT",
                          properties: {
                            key: {
                              type: "STRING",
                              description: "Short label for the fact, e.g. 'name', 'hobby', 'job', 'native_language', 'english_goal'.",
                            },
                            value: {
                              type: "STRING",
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
                          type: "OBJECT",
                          properties: {
                            word: {
                              type: "STRING",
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
        };
        logger.info({ hasResumption: !!resumptionToken, memories: userMemories.length }, "Sending setup to Gemini");
        sendToGemini(geminiWs!, setupMsg, "setup");
      });

      geminiWs.on("message", async (data: Buffer) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return;
        }

        // Log every Gemini message type so we can trace the full conversation flow
        const topLevelKeys = Object.keys(msg);
        logger.info({ keys: topLevelKeys }, "← Gemini message");

        if (msg.setupComplete && !sessionReady) {
          sessionReady = true;
          logger.info("setupComplete received — session ready");

          // Discard any audio that arrived before setupComplete — it was sent
          // outside an activityStart/End window and would confuse Gemini.
          if (audioBuffer.length > 0) {
            logger.info({ chunks: audioBuffer.length }, "Discarding pre-setup buffered audio");
            audioBuffer = [];
          }

          // Trigger the initial AI greeting by simulating a brief user turn.
          // Gemini Live with audio-only responses won't speak until it receives
          // a user turn via activityStart -> audio -> activityEnd.
          logger.info("Sending greeting trigger (activityStart + audio + activityEnd)");
          sendToGemini(geminiWs!, { realtimeInput: { activityStart: {} } }, "greeting-activityStart");
          const triggerBuf = Buffer.alloc(3200, 0); // 100ms silence at 16kHz 16-bit
          for (let i = 0; i < 1600; i++) {
            triggerBuf.writeInt16LE(Math.floor((Math.random() - 0.5) * 500), i * 2);
          }
          sendToGemini(geminiWs!, {
            realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: triggerBuf.toString("base64") } },
          }, "greeting-audio");
          sendToGemini(geminiWs!, { realtimeInput: { activityEnd: {} } }, "greeting-activityEnd");

          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({
              type: "ready",
              userId: userId ?? null,
              session_token: resumptionToken ?? null,
            }));
          }
          return;
        }

        const serverContent = msg.serverContent as Record<string, unknown> | undefined;
        if (serverContent) {
          const modelTurn = serverContent.modelTurn as Record<string, unknown> | undefined;
          if (modelTurn) {
            if (!turnInterrupted) {
              const parts = modelTurn.parts as Array<Record<string, unknown>> | undefined;
              if (parts) {
                for (const part of parts) {
                  const inlineData = part.inlineData as Record<string, unknown> | undefined;
                  if (inlineData) {
                    const mimeType = inlineData.mimeType as string;
                    const audioData = inlineData.data as string;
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
            aiSpeaking = false;
            logger.info("turnComplete received from Gemini");
            clearInterrupted("turnComplete");
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "turnComplete" }));
            }
          }

          // Forward input transcription (user's speech-to-text) to the client
          const inputTranscription = serverContent.inputTranscription as { text?: string; final?: boolean } | undefined;
          if (inputTranscription?.text && inputTranscription.final !== false) {
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "transcript", text: inputTranscription.text }));
            }
          }
        }

        // Capture session resumption tokens from Gemini and forward to client
        const resumptionUpdate = msg.sessionResumptionUpdate as
          | { handle?: string; newSessionCanBeResumed?: boolean }
          | undefined;
        if (resumptionUpdate?.handle) {
          latestResumptionHandle = resumptionUpdate.handle;
          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "session_token", token: resumptionUpdate.handle }));
          }
        }

        // Handle function calls from Gemini
        const toolCall = msg.toolCall as Record<string, unknown> | undefined;
        if (toolCall) {
          const functionCalls = toolCall.functionCalls as Array<Record<string, unknown>> | undefined;
          if (functionCalls && functionCalls.length > 0) {
            const functionResponses: Array<Record<string, unknown>> = [];

            for (const call of functionCalls) {
              const callId = call.id as string;
              const name = call.name as string;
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
                  // Broadcast the correction to the frontend for real-time UI update
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({
                      type: "grammar_correction",
                      data: {
                        original: args.original_text ?? "",
                        corrected: args.corrected_text ?? "",
                        type: args.mistake_type ?? "",
                      },
                    }));
                    // Also send a correction_prompt so the UI can show a "Repeat after me" banner
                    clientWs.send(JSON.stringify({
                      type: "correction_prompt",
                      original: args.original_text ?? "",
                      corrected: args.corrected_text ?? "",
                      mistake_type: args.mistake_type ?? "",
                    }));
                  }
                  functionResponses.push({
                    id: callId,
                    response: { output: "success" },
                  });
                } catch (err) {
                  logger.error({ err }, "Failed to log grammar error to DB");
                  functionResponses.push({
                    id: callId,
                    response: { output: "error", message: String(err) },
                  });
                }
              }

              if (name === "save_user_memory" && args && userId) {
                try {
                  await saveUserMemory(userId, args.key ?? "", args.value ?? "");
                  sessionMemoriesSaved.push({ key: args.key ?? "", value: args.value ?? "" });
                  functionResponses.push({
                    id: callId,
                    response: { output: "success" },
                  });
                } catch (err) {
                  logger.error({ err }, "Failed to save user memory");
                  functionResponses.push({
                    id: callId,
                    response: { output: "error", message: String(err) },
                  });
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
                  functionResponses.push({
                    id: callId,
                    response: { output: "success" },
                  });
                } catch (err) {
                  logger.error({ err }, "Failed to save initial level from assessment");
                  functionResponses.push({
                    id: callId,
                    response: { output: "error", message: String(err) },
                  });
                }
              }

              if (name === "mark_vocabulary_taught" && args && userId) {
                try {
                  const word = args.word ?? "";
                  await markVocabularyTaught(userId, word);
                  if (clientWs.readyState === NodeWS.OPEN) {
                    clientWs.send(JSON.stringify({
                      type: "vocabulary_taught",
                      word,
                    }));
                  }
                  functionResponses.push({
                    id: callId,
                    response: { output: "success" },
                  });
                } catch (err) {
                  logger.error({ err }, "Failed to mark vocabulary as taught");
                  functionResponses.push({
                    id: callId,
                    response: { output: "error", message: String(err) },
                  });
                }
              }
            }

            // Send function responses back so Gemini can continue the conversation
            if (functionResponses.length > 0 && geminiWs && geminiWs.readyState === NodeWS.OPEN) {
              sendToGemini(
                geminiWs,
                { toolResponse: { functionResponses } },
                "tool-response"
              );
            }
          }
        }
      });

      geminiWs.on("close", (code, reason) => {
        logger.info({ code, reason: reason.toString() }, "Gemini WebSocket closed");
        if (clientWs.readyState === NodeWS.OPEN) {
          clientWs.send(JSON.stringify({ type: "error", message: `Gemini session closed (${code}): ${reason}` }));
          clientWs.close();
        }
      });

      geminiWs.on("error", (err) => {
        logger.error({ err }, "Gemini WebSocket error");
        if (clientWs.readyState === NodeWS.OPEN) {
          clientWs.send(JSON.stringify({ type: "error", message: err.message }));
        }
      });
    }

    connectToGemini();

    clientWs.on("message", (data: Buffer, isBinary: boolean) => {
      if (!geminiWs || geminiWs.readyState !== NodeWS.OPEN) return;

      if (isBinary) {
        if (!sessionReady) {
          // Buffer audio until setupComplete — do NOT forward to Gemini yet
          audioBuffer.push(data);
          logger.debug({ buffered: audioBuffer.length }, "Buffering audio — session not ready yet");
          return;
        }
        forwardAudioChunk(data);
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
          inActivityWindow = true;
          clearInterrupted("activityStart");
          if (geminiWs && geminiWs.readyState === NodeWS.OPEN) {
            sendToGemini(geminiWs, { realtimeInput: { activityStart: {} } }, "activity-start");
          }
        } else if (msg.type === "activityEnd") {
          if (!sessionReady) return;
          inActivityWindow = false;
          if (geminiWs && geminiWs.readyState === NodeWS.OPEN) {
            sendToGemini(geminiWs, { realtimeInput: { activityEnd: {} } }, "activity-end");
          }
        } else if (msg.type === "end_of_turn") {
          inActivityWindow = false;
          clearInterrupted("end_of_turn");
          if (geminiWs && geminiWs.readyState === NodeWS.OPEN) {
            sendToGemini(geminiWs, { realtimeInput: { activityEnd: {} } }, "activity-end");
          }
        } else if (msg.type === "text") {
          clearInterrupted("new text turn");
          const textMsg = {
            clientContent: {
              turns: [{ role: "user", parts: [{ text: msg.text }] }],
              turnComplete: true,
            },
          };
          sendToGemini(geminiWs, textMsg, "text-turn");
        }
      }
    });

    clientWs.on("close", async (code) => {
      logger.info({ code }, "Browser client disconnected");
      if (interruptTimeout) {
        clearTimeout(interruptTimeout);
        interruptTimeout = null;
      }
      if (geminiWs && geminiWs.readyState === NodeWS.OPEN) {
        geminiWs.close();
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
      // Log whether we have a resumption handle for debugging
      if (latestResumptionHandle) {
        logger.info({ userId }, "Session ended with valid resumption handle");
      }
    });

    clientWs.on("error", (err) => {
      logger.error({ err }, "Browser WebSocket error");
      if (geminiWs && geminiWs.readyState === NodeWS.OPEN) {
        geminiWs.close();
      }
    });
  });

  logger.info("Gemini Live WebSocket relay attached at /api/ws/gemini-live");
}

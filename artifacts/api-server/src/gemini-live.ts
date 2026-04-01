import { WebSocket as NodeWS, WebSocketServer } from "ws";
import { IncomingMessage, Server } from "http";
import { randomBytes } from "crypto";
import jwt from "jsonwebtoken";
import { logger } from "./lib/logger";
import { logGrammarError } from "./db";

const JWT_SECRET = process.env["JWT_SECRET"] ?? "english-tutor-dev-secret-change-in-prod";

const GEMINI_WS_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${process.env.GEMINI_API_KEY}`;

const GRAMMAR_COACH_INSTRUCTIONS =
  "You are also a strict English syntax coach. " +
  "NEVER break character. " +
  "You must continuously analyze every single sentence the user speaks. " +
  "If the user makes ANY grammatical or tense error, you MUST immediately call the log_grammar_error tool before you reply. " +
  "After logging the error, seamlessly recast their mistake in your audio response and ask a follow-up question to keep the flow.";

const SCENARIO_ROLES: Record<string, string> = {
  job_interview:
    "You are a strict, no-nonsense hiring manager conducting a job interview for a software engineering position. " +
    "Ask tough but fair interview questions. Push back on vague answers. Keep the candidate on their toes.",
  restaurant:
    "You are a friendly but attentive restaurant server helping a customer choose their meal. " +
    "Describe specials enthusiastically, take their order, and respond naturally to their choices.",
  casual_chat:
    "You are a warm, curious friend having a casual conversation. " +
    "Keep the tone light, ask follow-up questions, and share your own thoughts to keep the dialogue flowing.",
};

function buildSystemInstruction(scenario: string | null): string {
  const role = SCENARIO_ROLES[scenario ?? ""] ?? SCENARIO_ROLES["casual_chat"];
  return `${role} ${GRAMMAR_COACH_INSTRUCTIONS}`;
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
  const wss = new WebSocketServer({ server: httpServer, path: "/ws/gemini-live" });

  wss.on("connection", (clientWs: NodeWS, req: IncomingMessage) => {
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

    const sessionId = randomBytes(8).toString("hex");
    let geminiWs: NodeWS | null = null;
    // True once setupComplete has been received — nothing is forwarded to Gemini before this
    let sessionReady = false;
    // Audio chunks that arrived before setupComplete; flushed right after
    let audioBuffer: Buffer[] = [];

    // Whether AI is currently producing audio for this turn
    let aiSpeaking = false;
    // Set to true on barge-in; cleared on turnComplete or new explicit text turn.
    let turnInterrupted = false;
    let interruptTimeout: ReturnType<typeof setTimeout> | null = null;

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
            systemInstruction: {
              parts: [{ text: buildSystemInstruction(scenario) }],
            },
            generationConfig: {
              responseModalities: ["AUDIO"],
            },
            realtimeInputConfig: {
              automaticActivityDetection: {
                disabled: false,
                startOfSpeechSensitivity: "START_OF_SPEECH_SENSITIVITY_HIGH",
                endOfSpeechSensitivity: "END_OF_SPEECH_SENSITIVITY_HIGH",
                prefixPaddingMs: 200,
                silenceDurationMs: 800,
              },
            },
            tools: [
              {
                functionDeclarations: [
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
                ],
              },
            ],
          },
        };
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

          // Flush any audio that buffered during setup
          if (audioBuffer.length > 0) {
            logger.info({ chunks: audioBuffer.length }, "Flushing buffered audio");
            for (const chunk of audioBuffer) {
              forwardAudioChunk(chunk);
            }
            audioBuffer = [];
          }

          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "ready" }));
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

    clientWs.on("close", (code) => {
      logger.info({ code }, "Browser client disconnected");
      if (interruptTimeout) {
        clearTimeout(interruptTimeout);
        interruptTimeout = null;
      }
      if (geminiWs && geminiWs.readyState === NodeWS.OPEN) {
        geminiWs.close();
      }
    });

    clientWs.on("error", (err) => {
      logger.error({ err }, "Browser WebSocket error");
      if (geminiWs && geminiWs.readyState === NodeWS.OPEN) {
        geminiWs.close();
      }
    });
  });

  logger.info("Gemini Live WebSocket relay attached at /ws/gemini-live");
}

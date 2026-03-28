import { WebSocket as NodeWS, WebSocketServer } from "ws";
import { IncomingMessage, Server } from "http";
import { logger } from "./lib/logger";

const GEMINI_WS_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${process.env.GEMINI_API_KEY}`;

const TUTOR_INSTRUCTIONS =
  "You are a warm, encouraging AI English tutor. Help the user improve their spoken English through natural conversation. " +
  "Gently correct grammar mistakes by modeling the correct form. Ask follow-up questions. " +
  "Keep responses to 2-4 sentences. Start with a friendly greeting and ask what they would like to practice.";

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
    logger.info({ url: req.url }, "Browser client connected");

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
        clientContent: {
          turns: [
            {
              role: "user",
              parts: [
                {
                  inlineData: {
                    mimeType: "audio/pcm;rate=16000",
                    data: base64Audio,
                  },
                },
              ],
            },
          ],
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
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: "Puck" },
                },
              },
            },
          },
        };
        sendToGemini(geminiWs!, setupMsg, "setup");
      });

      geminiWs.on("message", (data: Buffer) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return;
        }

        if (msg.setupComplete && !sessionReady) {
          sessionReady = true;
          logger.info("setupComplete received — sending tutor instructions");

          const instructionMsg = {
            clientContent: {
              turns: [
                {
                  role: "user",
                  parts: [{ text: TUTOR_INSTRUCTIONS }],
                },
              ],
              turnComplete: true,
            },
          };
          sendToGemini(geminiWs!, instructionMsg, "tutor-instructions");

          // Flush any audio that arrived during setup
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

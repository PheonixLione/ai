import { WebSocket as NodeWS, WebSocketServer } from "ws";
import { IncomingMessage, Server } from "http";
import { logger } from "./lib/logger";

const GEMINI_WS_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${process.env.GEMINI_API_KEY}`;

const TUTOR_INSTRUCTIONS = `You are a warm, encouraging AI English tutor. Your job is to help users improve their spoken English through natural conversation.

Guidelines:
- Speak naturally and at a moderate pace
- Gently correct grammar or pronunciation mistakes by modeling the correct form in your response (e.g. "Yes, exactly! You would say 'I went to the store' — great sentence!")
- Ask follow-up questions to keep the conversation flowing
- Praise effort and progress
- Keep responses concise — 2-4 sentences max per turn
- Start the session with a friendly greeting and ask what the user would like to practice today`;

export function attachGeminiLiveRelay(httpServer: Server): void {
  const wss = new WebSocketServer({ server: httpServer, path: "/ws/gemini-live" });

  wss.on("connection", (clientWs: NodeWS, req: IncomingMessage) => {
    logger.info({ url: req.url }, "Browser client connected");

    let geminiWs: NodeWS | null = null;
    let sessionReady = false;

    // Whether AI is currently producing audio for this turn
    let aiSpeaking = false;
    // Set to true on barge-in; cleared on turnComplete or new explicit text turn.
    // While true, all incoming Gemini audio chunks are dropped.
    let turnInterrupted = false;
    // Safety-net timer: if Gemini never emits turnComplete after a barge-in,
    // release the interrupt gate after 8 seconds so the session can recover.
    let interruptTimeout: ReturnType<typeof setTimeout> | null = null;

    function setInterrupted() {
      turnInterrupted = true;
      logger.info("interrupt set — dropping Gemini audio");
      if (interruptTimeout) clearTimeout(interruptTimeout);
      interruptTimeout = setTimeout(() => {
        if (turnInterrupted) {
          logger.warn("interrupt timeout — no turnComplete received; releasing interrupt gate");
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
        geminiWs!.send(JSON.stringify(setupMsg));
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
          logger.info("Gemini session ready — sending tutor instructions");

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
          geminiWs!.send(JSON.stringify(instructionMsg));

          if (clientWs.readyState === NodeWS.OPEN) {
            clientWs.send(JSON.stringify({ type: "ready" }));
          }
          return;
        }

        const serverContent = msg.serverContent as Record<string, unknown> | undefined;
        if (serverContent) {
          const modelTurn = serverContent.modelTurn as Record<string, unknown> | undefined;
          if (modelTurn) {
            // If this turn was interrupted, drop all audio chunks from Gemini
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
                      clientWs.send(
                        JSON.stringify({
                          type: "audio",
                          mimeType,
                          data: audioData,
                        })
                      );
                    }
                  }
                }
              }
            } else {
              logger.info("Dropping Gemini audio chunk — turn was interrupted");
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
          clientWs.send(JSON.stringify({ type: "error", message: `Gemini session closed (${code})` }));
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
        // User audio chunk — forward to Gemini.
        // Note: we do NOT clear turnInterrupted here — that only happens on
        // turnComplete or an explicit new text turn, so that in-flight Gemini
        // audio from the interrupted turn cannot leak through.
        const base64Audio = data.toString("base64");
        const audioMsg = {
          realtimeInput: {
            mediaChunks: [
              {
                mimeType: "audio/pcm;rate=16000",
                data: base64Audio,
              },
            ],
          },
        };
        geminiWs.send(JSON.stringify(audioMsg));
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
          // Clear interruption so audio can flow for this new explicit user turn
          clearInterrupted("new text turn");
          const textMsg = {
            clientContent: {
              turns: [{ role: "user", parts: [{ text: msg.text }] }],
              turnComplete: true,
            },
          };
          geminiWs.send(JSON.stringify(textMsg));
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

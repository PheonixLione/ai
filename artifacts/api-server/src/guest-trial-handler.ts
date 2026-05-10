import { WebSocket as NodeWS } from "ws";
import { GoogleGenAI, Modality, type Session, type LiveServerMessage } from "@google/genai";
import { logger } from "./lib/logger";

const TRIAL_SYSTEM_PROMPT = `You are Aira, a warm and friendly English speaking coach. You're meeting someone for the first time in a short introductory conversation.

Your greeting: Warmly introduce yourself — "Hi, I'm Aira!" — and ask their name and what they do. Keep it to 2 sentences.

After that, have a natural getting-to-know-you conversation. Ask about their work, their goals, why they want to practice English, what they find hard about speaking. Follow up on what they say — be curious, not scripted.

Rules:
- Maximum 2-3 sentences per response
- Be warm, natural, encouraging — like meeting someone at a cafe
- Do NOT correct grammar or vocabulary
- Do NOT mention trials, demos, or limits
- Do NOT lecture or teach — just have a genuine conversation
- SPEAKING PACE: Speak SLOWLY and CLEARLY. Enunciate every word. Pause briefly between sentences. You are speaking to someone who may not be a native English speaker — clarity matters more than speed. Never rush.`;

const TRIAL_TIMEOUT_MS = 60_000;
const SERVER_SILENCE_RMS_THRESHOLD = 0.005;

function pcmRms(buf: Buffer): number {
  const samples = buf.length >> 1;
  if (samples === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const s = buf.readInt16LE(i * 2) / 32768;
    sum += s * s;
  }
  return Math.sqrt(sum / samples);
}

export function attachGuestTrialSession(clientWs: NodeWS, clientIp: string): void {
  const ai = new GoogleGenAI({
    vertexai: true,
    project: "ai-english-tutor-494506",
    location: "us-central1",
  });

  let geminiSession: Session | null = null;
  let sessionReady = false;
  const audioBuffer: Buffer[] = [];
  let aiSpeaking = false;
  let inActivityWindow = false;
  let activitySignalSent = false;
  let trialTimeUp = false;
  let cleaned = false;

  function forwardAudioChunk(raw: Buffer): void {
    if (!geminiSession || !inActivityWindow || aiSpeaking) return;
    if (pcmRms(raw) < SERVER_SILENCE_RMS_THRESHOLD) return;
    geminiSession.sendRealtimeInput({
      audio: { mimeType: "audio/pcm;rate=16000", data: raw.toString("base64") },
    });
  }

  const timeoutTimer = setTimeout(() => {
    trialTimeUp = true;
    logger.info({ clientIp }, "Guest trial 2-min timer expired, waiting for current turn to finish");
  }, TRIAL_TIMEOUT_MS);

  const hardCapTimer = setTimeout(() => {
    if (clientWs.readyState === NodeWS.OPEN) {
      clientWs.send(JSON.stringify({ type: "trialEnd" }));
      setTimeout(() => {
        if (clientWs.readyState === NodeWS.OPEN) clientWs.close(1000, "trial_hard_cap");
      }, 500);
    }
  }, TRIAL_TIMEOUT_MS + 60_000);

  const heartbeatInterval = setInterval(() => {
    if (clientWs.readyState === NodeWS.OPEN) clientWs.ping();
  }, 25_000);

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timeoutTimer);
    clearTimeout(hardCapTimer);
    clearInterval(heartbeatInterval);
    if (geminiSession) {
      try { geminiSession.close(); } catch { /* ignore */ }
      geminiSession = null;
    }
  }

  async function connectToGemini(): Promise<void> {
    try {
      geminiSession = await ai.live.connect({
        model: "gemini-live-2.5-flash-native-audio",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } },
          },
          temperature: 0.5,
          systemInstruction: { parts: [{ text: TRIAL_SYSTEM_PROMPT }] },
          realtimeInputConfig: {
            automaticActivityDetection: { disabled: true },
          },
          inputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            logger.info({ clientIp }, "Guest trial Gemini WS opened");
          },

          onmessage: (msg: LiveServerMessage) => {
            if (clientWs.readyState !== NodeWS.OPEN) return;

            if (msg.setupComplete && !sessionReady) {
              sessionReady = true;
              for (const buf of audioBuffer) forwardAudioChunk(buf);
              audioBuffer.length = 0;

              activitySignalSent = true;
              geminiSession!.sendRealtimeInput({ activityStart: {} });
              const triggerBuf = Buffer.alloc(6400, 0);
              for (let i = 0; i < 3200; i++) {
                triggerBuf.writeInt16LE(Math.floor((Math.random() - 0.5) * 10000), i * 2);
              }
              geminiSession!.sendRealtimeInput({
                audio: { mimeType: "audio/pcm;rate=16000", data: triggerBuf.toString("base64") },
              });
              activitySignalSent = false;
              geminiSession!.sendRealtimeInput({ activityEnd: {} });

              clientWs.send(JSON.stringify({ type: "ready", userId: null, sessionId: "guest-trial" }));
              logger.info({ clientIp }, "Guest trial Gemini session ready");
              return;
            }

            if (msg.serverContent) {
              const modelTurn = msg.serverContent.modelTurn;
              if (modelTurn?.parts) {
                for (const part of modelTurn.parts) {
                  const inlineData = part.inlineData;
                  if (inlineData?.mimeType && inlineData.data) {
                    aiSpeaking = true;
                    clientWs.send(JSON.stringify({
                      type: "audio",
                      mimeType: inlineData.mimeType,
                      data: inlineData.data,
                    }));
                  }
                }
              }

              if (msg.serverContent.turnComplete) {
                aiSpeaking = false;
                clientWs.send(JSON.stringify({ type: "turnComplete" }));

                if (trialTimeUp) {
                  setTimeout(() => {
                    if (clientWs.readyState === NodeWS.OPEN) {
                      clientWs.send(JSON.stringify({ type: "trialEnd" }));
                      setTimeout(() => {
                        if (clientWs.readyState === NodeWS.OPEN) clientWs.close(1000, "trial_complete");
                      }, 500);
                    }
                  }, 4000);
                }
              }

              if (msg.serverContent.inputTranscription?.text) {
                clientWs.send(JSON.stringify({
                  type: "transcript",
                  text: msg.serverContent.inputTranscription.text,
                }));
              }
            }
          },

          onerror: (e: ErrorEvent) => {
            logger.error({ message: e.message, clientIp }, "Guest trial Gemini error");
            if (clientWs.readyState === NodeWS.OPEN) {
              clientWs.send(JSON.stringify({ type: "error", message: "Connection lost. Please try again." }));
              clientWs.close(1011, "gemini_error");
            }
            cleanup();
          },

          onclose: (e: CloseEvent) => {
            logger.info({ code: e.code, reason: e.reason, clientIp }, "Guest trial Gemini session closed");
            cleanup();
          },
        },
      });
    } catch (err) {
      logger.error({ err, clientIp }, "Guest trial Gemini connect failed");
      if (clientWs.readyState === NodeWS.OPEN) {
        clientWs.send(JSON.stringify({ type: "error", message: "Could not connect. Please try again." }));
        clientWs.close(1011, "gemini_connect_failed");
      }
      cleanup();
    }
  }

  clientWs.on("message", (data: Buffer, isBinary: boolean) => {
    if (!geminiSession) return;

    if (isBinary) {
      if (!sessionReady) {
        audioBuffer.push(Buffer.from(data));
        return;
      }
      forwardAudioChunk(Buffer.from(data));
    } else {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      const type = msg.type as string;

      if (type === "activityStart") {
        if (!activitySignalSent) {
          inActivityWindow = true;
          activitySignalSent = true;
          aiSpeaking = false;
          geminiSession.sendRealtimeInput({ activityStart: {} });
        }
      } else if (type === "user_done_speaking") {
        if (!activitySignalSent) {
          geminiSession.sendRealtimeInput({ activityStart: {} });
        }
        geminiSession.sendRealtimeInput({ activityEnd: {} });
        inActivityWindow = false;
        activitySignalSent = false;
      }
    }
  });

  clientWs.on("close", () => {
    logger.info({ clientIp }, "Guest trial client disconnected");
    cleanup();
  });

  clientWs.on("error", (err: unknown) => {
    logger.error({ err, clientIp }, "Guest trial client WS error");
    cleanup();
  });

  clientWs.on("pong", () => { /* heartbeat ack */ });

  connectToGemini();
}

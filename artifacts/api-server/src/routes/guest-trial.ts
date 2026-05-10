import { Router, type Request, type Response } from "express";
import { GoogleGenAI } from "@google/genai";
import { logger } from "../lib/logger";
import { rateLimit } from "../lib/security";

const router = Router();

const trialLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 });

const TRIAL_SYSTEM = `You are Aira, a warm and natural English speaking coach. You're chatting with someone trying your service for the first time.

Rules:
- Respond in 1-2 short sentences only
- Be warm, encouraging, genuine — not robotic or overly enthusiastic
- Ask one follow-up question that shows you listened
- Don't mention this is a trial, demo, or limited experience
- Don't offer to teach grammar or correct anything yet
- Just be a warm conversation partner getting to know them
- If they seem nervous about English, reassure them gently`;

type TrialMessage = { role: string; content: string };

router.post("/guest-trial", trialLimiter, async (req: Request, res: Response) => {
  const { messages } = req.body as { messages?: TrialMessage[] };

  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 5) {
    res.status(400).json({ error: "Invalid messages" });
    return;
  }

  for (const m of messages) {
    if (typeof m.role !== "string" || typeof m.content !== "string" || m.content.length > 500) {
      res.status(400).json({ error: "Invalid message format" });
      return;
    }
  }

  const userTurns = messages.filter(m => m.role === "user").length;

  if (userTurns > 2) {
    res.json({ reply: null, requireAuth: true });
    return;
  }

  try {
    const ai = new GoogleGenAI({
      vertexai: true,
      project: "ai-english-tutor-494506",
      location: "us-central1",
    });

    const contents = messages.map(m => ({
      role: m.role === "user" ? "user" as const : "model" as const,
      parts: [{ text: m.content }],
    }));

    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents,
      config: {
        systemInstruction: TRIAL_SYSTEM,
        temperature: 0.7,
      },
    });

    const reply = response.text?.trim() ?? "That's really interesting! Tell me more about why you want to practice speaking English.";

    res.json({ reply, requireAuth: userTurns >= 2 });
  } catch (err) {
    logger.error({ err }, "Guest trial generation failed");
    res.status(500).json({ error: "Something went wrong" });
  }
});

export default router;

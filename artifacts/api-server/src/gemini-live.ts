// Router for the Gemini Live WebSocket relay.
//
// This file is now ONLY a thin entry point. It does three things:
//   1. Verify the JWT on WebSocket upgrade.
//   2. Run the per-user abuse / cooldown / concurrent-session gates.
//   3. Dispatch to either assessment-handler.ts (scenario === "onboarding")
//      or coaching-handler.ts (everything else).
//
// All scenario-specific behavior — Gemini connection, system prompt, tool
// definitions, message routing, cleanup, summary generation, streak update —
// lives inside the dispatched handler. Splitting the two means a change to
// the assessment flow physically cannot regress a coaching session and vice
// versa, since they no longer share any executable code.

import { WebSocket as NodeWS, WebSocketServer } from "ws";
import { IncomingMessage, Server } from "http";
import { randomBytes } from "crypto";
import { logger } from "./lib/logger";
import { verifyJwt } from "./lib/jwt-utils";
import {
  isAccountOldEnough,
  recordSessionFailure,
  releaseConcurrentSlot,
  tryAcquireConcurrentSlot,
} from "./lib/session-limits";
import { getUserCreatedAt } from "./db";
import {
  GEMINI_SESSION_COOLDOWN_MS,
  userLastSessionEndedAt,
  userRecentConnects,
} from "./shared/gemini-utils";
import { attachAssessmentSession } from "./assessment-handler";
import { attachCoachingSession } from "./coaching-handler";

export async function attachGeminiLiveRelay(httpServer: Server): Promise<WebSocketServer> {
  const wss = new WebSocketServer({ noServer: true });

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

    // Abuse signal: > 5 connects in 30s from same user without ever reaching turnComplete.
    if (userId != null) {
      const now = Date.now();
      const timestamps = (userRecentConnects.get(userId) ?? []).filter((t) => t > now - 30_000);
      timestamps.push(now);
      userRecentConnects.set(userId, timestamps);
      if (timestamps.length > 5) {
        recordSessionFailure(userId);
        logger.warn({ userId, attempts: timestamps.length }, "Abuse signal: rapid reconnect (>5 in 30s without turnComplete)");
      }
    }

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

      // 2. Concurrent session slot — must release on every exit path below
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

    // 3. Per-user cooldown — wait if the previous session ended very recently.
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

    // If the client gave up on us during the cooldown wait, release the slot
    // and bail without spinning up a Gemini session.
    if (clientWs.readyState !== NodeWS.OPEN) {
      if (userId != null && concurrentSlotHeld) {
        releaseConcurrentSlot(userId, sessionId);
      }
      return;
    }

    // ── Dispatch to the right handler ──────────────────────────────────────
    // From here on, the handler owns the full WebSocket lifecycle: message
    // routing, Gemini session, tool calls, heartbeat, and cleanup. The router
    // does not touch this connection again.
    if (scenario === "onboarding") {
      attachAssessmentSession({
        clientWs,
        userId,
        scenario: scenario,
        sessionId,
        concurrentSlotHeld,
      });
    } else {
      attachCoachingSession({
        clientWs,
        userId,
        scenario: scenario ?? "casual_chat",
        sessionId,
        concurrentSlotHeld,
      });
    }
  });

  logger.info("Gemini Live WebSocket relay attached at /api/ws/gemini-live");
  return wss;
}

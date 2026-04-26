import { Router } from "express";
import { OAuth2Client } from "google-auth-library";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";
import { signJwt } from "../lib/jwt-utils";
import { rateLimit } from "../lib/security";

const router = Router();

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const client = new OAuth2Client(GOOGLE_CLIENT_ID);

const googleLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });

router.post("/google", googleLimiter, async (req, res) => {
  const { token } = req.body as { token?: string };

  if (!token) {
    res.status(400).json({ error: "token is required" });
    return;
  }

  if (!GOOGLE_CLIENT_ID) {
    logger.error("GOOGLE_CLIENT_ID env var not set");
    res.status(500).json({ error: "OAuth not configured" });
    return;
  }

  try {
    const ticket = await client.verifyIdToken({
      idToken: token,
      audience: GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();
    if (!payload) {
      res.status(401).json({ error: "Invalid Google token" });
      return;
    }

    const { sub: googleId, email, picture } = payload;

    if (!email) {
      res.status(400).json({ error: "Google account has no email" });
      return;
    }

    const emailLower = email.toLowerCase();

    // Find by google_id first, then fall back to matching email as username
    const existing = await pool.query<{ id: number; username: string }>(
      `SELECT id, username FROM users WHERE google_id = $1 OR username = $2 LIMIT 1`,
      [googleId, emailLower]
    );

    if (existing.rows.length > 0) {
      const { id: userId, username } = existing.rows[0];
      // Back-fill google_id/avatar_url if user previously signed up via email
      await pool.query(
        `UPDATE users SET google_id = $1, avatar_url = $2 WHERE id = $3 AND google_id IS NULL`,
        [googleId, picture ?? null, userId]
      );
      const jwtToken = signJwt({ userId, username });
      logger.info({ userId, username }, "Google OAuth login");
      res.json({ token: jwtToken, username });
      return;
    }

    // New user — random password makes the account Google-only
    const randomPassword = crypto.randomBytes(32).toString("hex");
    const passwordHash = await bcrypt.hash(randomPassword, 12);

    const result = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, google_id, avatar_url)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [emailLower, passwordHash, googleId, picture ?? null]
    );

    const userId = result.rows[0].id;
    const jwtToken = signJwt({ userId, username: emailLower });
    logger.info({ userId, username: emailLower }, "Google OAuth signup");
    res.status(201).json({ token: jwtToken, username: emailLower });
  } catch (err) {
    logger.error({ err }, "Google OAuth error");
    res.status(401).json({ error: "Google authentication failed" });
  }
});

export default router;

import { Router } from "express";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";
import { JWT_SECRET, signJwt } from "../lib/jwt-utils";
import { rateLimit } from "../lib/security";

const router = Router();

const SALT_ROUNDS = 12; // bumped from 10 — current 2025/26 baseline
const USERNAME_RE = /^[a-zA-Z0-9._-]+$/;
const PASSWORD_MAX = 200; // bcryptjs slows quadratically with input — cap to defend

// Per-IP brute-force / abuse limiters. Fixed window, in-memory per instance.
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 }); // 10/hour
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });    // 20/15min

router.post("/register", registerLimiter, async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };

  if (!username || !password) {
    res.status(400).json({ error: "username and password are required" });
    return;
  }
  if (username.length < 3 || username.length > 50) {
    res.status(400).json({ error: "username must be 3–50 characters" });
    return;
  }
  if (!USERNAME_RE.test(username)) {
    res.status(400).json({ error: "username may contain only letters, digits, dots, dashes, and underscores" });
    return;
  }
  if (password.length < 8 || password.length > PASSWORD_MAX) {
    res.status(400).json({ error: `password must be 8–${PASSWORD_MAX} characters` });
    return;
  }

  try {
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const result = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id`,
      [username.toLowerCase(), passwordHash]
    );
    const userId = result.rows[0].id;
    const token = signJwt({ userId, username: username.toLowerCase() });
    logger.info({ userId, username }, "User registered");
    res.status(201).json({ token, username: username.toLowerCase() });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "Username already taken" });
    } else {
      logger.error({ err }, "Registration error");
      res.status(500).json({ error: "Registration failed" });
    }
  }
});

router.post("/login", loginLimiter, async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };

  if (!username || !password) {
    res.status(400).json({ error: "username and password are required" });
    return;
  }
  // Bound password length even on login — bcrypt compare is slow on huge inputs
  if (password.length > PASSWORD_MAX) {
    res.status(400).json({ error: "Invalid username or password" });
    return;
  }

  try {
    const result = await pool.query<{ id: number; password_hash: string }>(
      `SELECT id, password_hash FROM users WHERE username = $1`,
      [username.toLowerCase()]
    );
    if (result.rows.length === 0) {
      res.status(401).json({ error: "Invalid username or password" });
      return;
    }
    const { id: userId, password_hash } = result.rows[0];
    const valid = await bcrypt.compare(password, password_hash);
    if (!valid) {
      res.status(401).json({ error: "Invalid username or password" });
      return;
    }
    const token = signJwt({ userId, username: username.toLowerCase() });
    logger.info({ userId, username }, "User logged in");
    res.json({ token, username: username.toLowerCase() });
  } catch (err) {
    logger.error({ err }, "Login error");
    res.status(500).json({ error: "Login failed" });
  }
});

// Re-export for back-compat with any code importing JWT_SECRET from here.
export { JWT_SECRET };
export default router;

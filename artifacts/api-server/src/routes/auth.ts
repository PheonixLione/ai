import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";

const router = Router();

const JWT_SECRET = process.env["JWT_SECRET"] ?? "english-tutor-dev-secret-change-in-prod";
const SALT_ROUNDS = 10;

router.post("/register", async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };

  if (!username || !password) {
    res.status(400).json({ error: "username and password are required" });
    return;
  }
  if (username.length < 3 || username.length > 50) {
    res.status(400).json({ error: "username must be 3–50 characters" });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: "password must be at least 6 characters" });
    return;
  }

  try {
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const result = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id`,
      [username.toLowerCase(), passwordHash]
    );
    const userId = result.rows[0].id;
    const token = jwt.sign({ userId, username: username.toLowerCase() }, JWT_SECRET, { expiresIn: "7d" });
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

router.post("/login", async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };

  if (!username || !password) {
    res.status(400).json({ error: "username and password are required" });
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
    const token = jwt.sign({ userId, username: username.toLowerCase() }, JWT_SECRET, { expiresIn: "7d" });
    logger.info({ userId, username }, "User logged in");
    res.json({ token, username: username.toLowerCase() });
  } catch (err) {
    logger.error({ err }, "Login error");
    res.status(500).json({ error: "Login failed" });
  }
});

export { JWT_SECRET };
export default router;

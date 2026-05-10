import { Router } from "express";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";
import { JWT_SECRET, signJwt } from "../lib/jwt-utils";
import { rateLimit } from "../lib/security";
import { sendVerificationCodeEmail } from "../lib/email";
import { createEmailVerificationCode, verifyEmailCode, markUserEmailVerified } from "../db";
import { captureSignupGeo } from "../lib/geo";

const router = Router();

const SALT_ROUNDS = 12;
const PASSWORD_MAX = 200;

// Feature flag: set EMAIL_VERIFICATION_REQUIRED=true on Cloud Run once Resend / SMTP is
// configured to actually deliver email. Until then this stays false so signups don't
// stall waiting for codes that aren't being mailed. The full verification machinery
// (DB schema, /verify-email, /resend-code, AuthScreen verify step) remains in the
// codebase — flipping this single env var turns it back on with no other change.
const EMAIL_VERIFICATION_REQUIRED = process.env.EMAIL_VERIFICATION_REQUIRED === "true";

// Pragmatic email regex — rejects clearly malformed addresses, accepts everything real.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function isValidEmail(s: string): boolean {
  return s.length >= 3 && s.length <= 255 && EMAIL_RE.test(s);
}

const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 });
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });
const verifyLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });
const resendLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 5 });

// ── Register: create unverified account, email a 6-digit code ───────────────
router.post("/register", registerLimiter, async (req, res) => {
  const body = req.body as { email?: unknown; password?: unknown; username?: unknown };
  // Accept either "email" (new) or legacy "username" field
  const rawEmail =
    typeof body.email === "string" ? body.email :
    typeof body.username === "string" ? body.username : null;
  const password = typeof body.password === "string" ? body.password : null;

  if (!rawEmail || !password) {
    res.status(400).json({ error: "Email and password are required" });
    return;
  }
  const emailLower = rawEmail.toLowerCase().trim();
  if (!isValidEmail(emailLower)) {
    res.status(400).json({ error: "Please enter a valid email address" });
    return;
  }
  if (password.length < 8 || password.length > PASSWORD_MAX) {
    res.status(400).json({ error: `Password must be 8–${PASSWORD_MAX} characters` });
    return;
  }

  try {
    const existing = await pool.query<{ id: number; email_verified: boolean }>(
      `SELECT id, email_verified FROM users WHERE username = $1`,
      [emailLower]
    );

    if (existing.rows.length > 0 && existing.rows[0].email_verified) {
      res.status(409).json({ error: "An account with this email already exists. Please log in." });
      return;
    }

    if (existing.rows.length > 0 && !existing.rows[0].email_verified) {
      // Account exists but never verified — overwrite password (user may have forgotten
      // and is restarting). Safe because the account is unusable until verified anyway.
      const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
      await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [passwordHash, existing.rows[0].id]);
      if (EMAIL_VERIFICATION_REQUIRED) {
        const code = await createEmailVerificationCode(emailLower);
        await sendVerificationCodeEmail(emailLower, code);
        logger.info({ email: emailLower, userId: existing.rows[0].id }, "Re-register on unverified account — resent code");
        res.json({ status: "verification_required", email: emailLower });
      } else {
        // Verification disabled — auto-mark verified and issue JWT immediately.
        await markUserEmailVerified(existing.rows[0].id);
        const token = signJwt({ userId: existing.rows[0].id, username: emailLower });
        logger.info({ email: emailLower, userId: existing.rows[0].id }, "Re-register on legacy unverified account — auto-verified (verification disabled)");
        res.json({ token, username: emailLower });
      }
      return;
    }

    // Brand new signup
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const insert = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, email_verified) VALUES ($1, $2, $3) RETURNING id`,
      [emailLower, passwordHash, !EMAIL_VERIFICATION_REQUIRED]
    );
    const userId = insert.rows[0].id;
    captureSignupGeo(userId, req.ip);
    if (EMAIL_VERIFICATION_REQUIRED) {
      const code = await createEmailVerificationCode(emailLower);
      await sendVerificationCodeEmail(emailLower, code);
      logger.info({ userId, email: emailLower }, "User registered (pending verification)");
      res.status(201).json({ status: "verification_required", email: emailLower });
    } else {
      const token = signJwt({ userId, username: emailLower });
      logger.info({ userId, email: emailLower }, "User registered (verification disabled)");
      res.status(201).json({ token, username: emailLower });
    }
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "An account with this email already exists. Please log in." });
    } else {
      logger.error({ err }, "Registration error");
      res.status(500).json({ error: "Registration failed. Please try again." });
    }
  }
});

// ── Login: only verified accounts get a JWT; unverified ones get a fresh code ─
router.post("/login", loginLimiter, async (req, res) => {
  const body = req.body as { email?: unknown; password?: unknown; username?: unknown };
  const rawEmail =
    typeof body.email === "string" ? body.email :
    typeof body.username === "string" ? body.username : null;
  const password = typeof body.password === "string" ? body.password : null;

  if (!rawEmail || !password) {
    res.status(400).json({ error: "Email and password are required" });
    return;
  }
  if (password.length > PASSWORD_MAX) {
    res.status(400).json({ error: "Incorrect email or password" });
    return;
  }
  const emailLower = rawEmail.toLowerCase().trim();

  try {
    // Note: legacy accounts may have non-email usernames — we still look up by `username`
    // so they aren't locked out. New accounts always have email-shaped usernames.
    const result = await pool.query<{ id: number; username: string; password_hash: string; email_verified: boolean }>(
      `SELECT id, username, password_hash, email_verified FROM users WHERE username = $1`,
      [emailLower]
    );
    if (result.rows.length === 0) {
      res.status(401).json({ error: "Incorrect email or password" });
      return;
    }
    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      res.status(401).json({ error: "Incorrect email or password" });
      return;
    }
    if (!user.email_verified && EMAIL_VERIFICATION_REQUIRED) {
      // Password is correct but email isn't verified — auto-resend a fresh code so the
      // user can finish what they started. Existence is already implied by correct password.
      const code = await createEmailVerificationCode(emailLower);
      await sendVerificationCodeEmail(emailLower, code);
      logger.info({ userId: user.id, email: emailLower }, "Login on unverified account — resent code");
      res.status(403).json({ status: "verification_required", email: emailLower });
      return;
    }
    // If verification is disabled but the account was created when it was on, auto-verify
    // on first successful login so the flag stays consistent if it's ever turned back on.
    if (!user.email_verified && !EMAIL_VERIFICATION_REQUIRED) {
      await markUserEmailVerified(user.id);
    }
    const token = signJwt({ userId: user.id, username: user.username });
    logger.info({ userId: user.id, email: emailLower }, "User logged in");
    res.json({ token, username: user.username });
  } catch (err) {
    logger.error({ err }, "Login error");
    res.status(500).json({ error: "Login failed" });
  }
});

// ── Verify the 6-digit code, mark email_verified, and issue JWT ─────────────
router.post("/verify-email", verifyLimiter, async (req, res) => {
  const body = req.body as { email?: unknown; code?: unknown };
  if (typeof body.email !== "string" || typeof body.code !== "string") {
    res.status(400).json({ error: "Email and code are required" });
    return;
  }
  const emailLower = body.email.toLowerCase().trim();
  const cleanCode = body.code.replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(cleanCode)) {
    res.status(400).json({ error: "Code must be 6 digits" });
    return;
  }
  try {
    const verifyResult = await verifyEmailCode(emailLower, cleanCode);
    if (!verifyResult.valid) {
      res.status(400).json({ error: verifyResult.reason });
      return;
    }
    const userResult = await pool.query<{ id: number; username: string }>(
      `SELECT id, username FROM users WHERE username = $1`,
      [emailLower]
    );
    if (userResult.rows.length === 0) {
      res.status(404).json({ error: "Account not found" });
      return;
    }
    const user = userResult.rows[0];
    await markUserEmailVerified(user.id);
    const token = signJwt({ userId: user.id, username: user.username });
    logger.info({ userId: user.id, email: emailLower }, "Email verified — JWT issued");
    res.json({ token, username: user.username });
  } catch (err) {
    logger.error({ err }, "Verify-email error");
    res.status(500).json({ error: "Verification failed" });
  }
});

// ── Resend a fresh verification code ────────────────────────────────────────
router.post("/resend-code", resendLimiter, async (req, res) => {
  const body = req.body as { email?: unknown };
  if (typeof body.email !== "string") {
    res.status(400).json({ error: "Email is required" });
    return;
  }
  const emailLower = body.email.toLowerCase().trim();
  if (!isValidEmail(emailLower)) {
    res.status(400).json({ error: "Invalid email" });
    return;
  }
  try {
    const existing = await pool.query<{ id: number; email_verified: boolean }>(
      `SELECT id, email_verified FROM users WHERE username = $1`,
      [emailLower]
    );
    // Always respond as if successful — don't reveal whether the account exists.
    if (existing.rows.length === 0 || existing.rows[0].email_verified) {
      res.json({ status: "verification_required", email: emailLower });
      return;
    }
    const code = await createEmailVerificationCode(emailLower);
    await sendVerificationCodeEmail(emailLower, code);
    res.json({ status: "verification_required", email: emailLower });
  } catch (err) {
    logger.error({ err }, "Resend-code error");
    res.status(500).json({ error: "Failed to resend code" });
  }
});

export { JWT_SECRET };
export default router;

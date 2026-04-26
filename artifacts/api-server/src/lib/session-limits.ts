import { logger } from "./logger";

// ── Tunable limits ───────────────────────────────────────────────────────────
export const MAX_SESSION_DURATION_MS    = 15 * 60 * 1000;   // hard 15-min cap per session
export const SESSION_WARNING_MS         = 13 * 60 * 1000;   // 2-min warning before cap
export const DAILY_SESSION_LIMIT        = 4;                // sessions/user/UTC-day (admins exempt)
export const DAILY_AUDIO_LIMIT_SECONDS  = 3600;             // 1 hour wall-clock practice/user/UTC-day (admins exempt)
export const MAX_CHUNKS_PER_SECOND      = 100;              // mic chunks/sec — real speech is ~20
export const FAILURE_BLOCK_THRESHOLD    = 3;                // 1007s in window → block
export const FAILURE_WINDOW_MS          = 10 * 60 * 1000;   // sliding window for failures
export const FAILURE_BLOCK_DURATION_MS  = 30 * 60 * 1000;   // block duration after threshold
export const MIN_ACCOUNT_AGE_MS         = 60 * 1000;        // accounts must be ≥ 1 min old

// Sample-rate constants for cost accounting (16-bit mono PCM)
const INPUT_BYTES_PER_SECOND  = 16_000 * 2;  // we send 16kHz to Gemini
const OUTPUT_BYTES_PER_SECOND = 24_000 * 2;  // Gemini sends 24kHz to us

// ── Per-instance state (Cloud Run min-instances=1, session-affinity on) ─────
type ConcurrentSlot = { sessionId: string; acquiredAt: number };
const activeSessions = new Map<number, ConcurrentSlot>();

type FailureRecord = { failures: number[]; blockedUntil: number | null };
const failureTracking = new Map<number, FailureRecord>();

// Periodic GC so neither map grows unbounded
setInterval(() => {
  const now = Date.now();
  for (const [userId, slot] of activeSessions) {
    if (slot.acquiredAt + MAX_SESSION_DURATION_MS + 60_000 < now) {
      activeSessions.delete(userId);
      logger.warn({ userId, sessionId: slot.sessionId }, "Cleaned up stale concurrent session slot");
    }
  }
  for (const [userId, rec] of failureTracking) {
    const inWindow = rec.failures.some((t) => t > now - FAILURE_WINDOW_MS);
    const stillBlocked = rec.blockedUntil != null && rec.blockedUntil > now;
    if (!inWindow && !stillBlocked) failureTracking.delete(userId);
  }
}, 5 * 60 * 1000).unref();

// ── Concurrent session control ──────────────────────────────────────────────
export function tryAcquireConcurrentSlot(userId: number, sessionId: string): boolean {
  const existing = activeSessions.get(userId);
  if (existing) {
    if (existing.acquiredAt + MAX_SESSION_DURATION_MS < Date.now()) {
      logger.warn(
        { userId, oldSessionId: existing.sessionId, newSessionId: sessionId },
        "Overriding stale concurrent slot",
      );
      activeSessions.set(userId, { sessionId, acquiredAt: Date.now() });
      return true;
    }
    return false;
  }
  activeSessions.set(userId, { sessionId, acquiredAt: Date.now() });
  return true;
}

export function releaseConcurrentSlot(userId: number, sessionId: string): void {
  const existing = activeSessions.get(userId);
  if (existing && existing.sessionId === sessionId) {
    activeSessions.delete(userId);
  }
}

// ── Failure tracking / abuse blocking ───────────────────────────────────────
export function recordSessionFailure(userId: number): { newlyBlocked: boolean; failuresInWindow: number } {
  const now = Date.now();
  const rec = failureTracking.get(userId) ?? { failures: [], blockedUntil: null };
  rec.failures = rec.failures.filter((t) => t > now - FAILURE_WINDOW_MS);
  rec.failures.push(now);
  let newlyBlocked = false;
  if (rec.failures.length >= FAILURE_BLOCK_THRESHOLD && (rec.blockedUntil == null || rec.blockedUntil < now)) {
    rec.blockedUntil = now + FAILURE_BLOCK_DURATION_MS;
    newlyBlocked = true;
  }
  failureTracking.set(userId, rec);
  return { newlyBlocked, failuresInWindow: rec.failures.length };
}

export function isUserBlocked(userId: number): { blocked: boolean; remainingSec?: number } {
  const rec = failureTracking.get(userId);
  if (!rec?.blockedUntil) return { blocked: false };
  const now = Date.now();
  if (rec.blockedUntil > now) {
    return { blocked: true, remainingSec: Math.ceil((rec.blockedUntil - now) / 1000) };
  }
  rec.blockedUntil = null;
  return { blocked: false };
}

// ── Audio chunk rate limiter (one instance per session) ─────────────────────
export class ChunkRateLimiter {
  private timestamps: number[] = [];
  private lastWarningAt = 0;

  /** Returns false if this chunk should be dropped. Caller may check logWarning to decide whether to emit a log line. */
  check(): { accept: boolean; logWarning: boolean } {
    const now = Date.now();
    this.timestamps = this.timestamps.filter((t) => t > now - 1000);
    if (this.timestamps.length >= MAX_CHUNKS_PER_SECOND) {
      const logWarning = now - this.lastWarningAt > 10_000;
      if (logWarning) this.lastWarningAt = now;
      return { accept: false, logWarning };
    }
    this.timestamps.push(now);
    return { accept: true, logWarning: false };
  }
}

// ── Account age check ───────────────────────────────────────────────────────
export function isAccountOldEnough(createdAt: Date | null): boolean {
  if (!createdAt) return false;
  return Date.now() - createdAt.getTime() >= MIN_ACCOUNT_AGE_MS;
}

// ── Cost accounting helpers ─────────────────────────────────────────────────
export function bytesToInputSeconds(bytes: number): number {
  return bytes / INPUT_BYTES_PER_SECOND;
}
export function bytesToOutputSeconds(bytes: number): number {
  return bytes / OUTPUT_BYTES_PER_SECOND;
}
/** Approximate decoded byte length of a base64 string (ignores trailing padding). */
export function base64ByteLength(b64: string): number {
  const len = b64.length;
  if (len === 0) return 0;
  let pad = 0;
  if (b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  return Math.floor((len * 3) / 4) - pad;
}

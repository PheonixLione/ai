// Pure utility functions and shared module-scope state used by both the
// assessment-handler and the coaching-handler. Every export here is either
// (a) a constant, (b) a stateless helper, or (c) a process-wide map that
// MUST be shared across handlers (cooldowns and abuse counters track per-user
// state regardless of which scenario the user picked).

import { logger } from "../lib/logger";

// ── Memory-key allowlist ────────────────────────────────────────────────────
// Used by save_user_memory in BOTH handlers — the model must use one of these
// keys exactly. Anything else gets rejected with output:"rejected".
export const MEMORY_KEY_ALLOWLIST = new Set([
  "name", "nickname", "age", "city", "country", "job", "hobby", "hobbies",
  "goal", "english_goal", "native_language", "interests", "family",
  "personality", "learning_style", "favourite_topics", "level",
  "education", "school", "university", "college", "major", "field_of_study",
  "year", "grade", "semester",
]);

// ── Per-user shared maps (process-wide) ─────────────────────────────────────
// These cross scenario boundaries: a user finishing an assessment session
// should still observe the cooldown when they start a coaching session, and
// the abuse counter should track every connection regardless of scenario.

// Reusing a single GoogleGenAI instance across connections leaves stale state
// inside the SDK after the first ai.live.connect() / close cycle that causes
// every subsequent live.connect() on the same instance to be rejected by the
// server with code 1007 "Precondition check failed" right after setupComplete.
// We construct a fresh GoogleGenAI per WebSocket connection (see each handler).
// The small per-user cooldown remains as cheap insurance against any residual
// concurrency-window overlap.
export const GEMINI_SESSION_COOLDOWN_MS = 3000;

export const userLastSessionEndedAt = new Map<number, number>();

// Recent connect timestamps per user — abuse signal if >5 in 30s without ever
// reaching turnComplete. Used by the router to decide whether to record a
// session failure on connection.
export const userRecentConnects = new Map<number, number[]>();

// ── Sessions shorter than this don't count as real practice ─────────────────
// They don't get a session_summary, don't update the streak, don't show on the
// dashboard's "Sessions" count or activity heatmap. Tuned with the user's
// pacing in mind.
export const MIN_MEANINGFUL_SESSION_SECONDS = 30;

// ── Shared types ────────────────────────────────────────────────────────────
export type TranscriptEntry = { role: "user" | "aria"; text: string; timestamp: number };

// ── Logging helpers ─────────────────────────────────────────────────────────
// Helper: log the JSON being sent to Gemini, with base64 data truncated to 20
// chars so the log line stays readable in Cloud Run.
export function logOutgoing(label: string, json: string): void {
  const truncated = json.replace(/"data":"([^"]{0,20})[^"]*"/g, '"data":"$1…"');
  logger.info({ label, payload: truncated }, "→ Gemini");
}

// Log a message being sent to Gemini via the SDK.
export function logSend(label: string, payload: unknown): void {
  const json = JSON.stringify(payload);
  logOutgoing(label, json);
}

// ── Event-trail builder — per-session ring buffer for post-mortem diagnosis ──
// Each session gets its own trail (returned by makeEventTrail) so abnormal
// closes can dump the last 30 state transitions for diagnosis.
export type TrailEntry = { ts: number; event: string; state: Record<string, unknown> };

export interface EventTrail {
  push: (event: string, baseState: Record<string, unknown>, extra?: Record<string, unknown>) => void;
  entries: () => TrailEntry[];
  length: () => number;
}

export function makeEventTrail(maxSize: number = 30): EventTrail {
  const entries: TrailEntry[] = [];
  return {
    push(event, baseState, extra) {
      const entry: TrailEntry = {
        ts: Date.now(),
        event,
        state: { ...baseState, ...(extra ?? {}) },
      };
      entries.push(entry);
      if (entries.length > maxSize) entries.shift();
    },
    entries: () => entries.slice(),
    length: () => entries.length,
  };
}

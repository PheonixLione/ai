# CLAUDE.md — AI English Tutor (Coach Aria)

═══════════════════════════════════════
PRODUCT MISSION — WHAT COACH ARIA ACTUALLY IS
═══════════════════════════════════════

Coach Aria is NOT just a grammar corrector.
It is a confidence + fluency builder.

THE REAL ENEMY: Fear of speaking English,
not just bad grammar.

WHAT IT FIXES (in order of priority):
1. Fear of speaking — the biggest blocker for
   most people. Safe space to make mistakes.
2. Vocabulary gaps — not knowing the right word
   at the right time.
3. Fluency — smooth, natural flow of speaking.
4. Grammar — but as a side effect of natural
   conversation, not the main focus.

HOW IT WORKS:
- AI has REAL conversations with the user
- While talking, it secretly analyzes their level
- It adapts training to push them to the next
  level — like a smart gym program that gets
  harder as you get stronger
- It grows WITH the user — not a static tool

HOW IT DETECTS LEVEL (the secret sauce):
- Pauses — where you hesitate = where you're unsure
- Sentence length — short sentences = low confidence
- Way of speaking — tone, rhythm, word choice patterns
- Over time it builds a full picture of exactly
  where you're weak

SMART SILENCE DETECTION:
- User paused while thinking → keep listening
- User finished speaking → now respond
- This distinction is CRITICAL to the experience

THE ARCHITECTURE:
- Gemini Live API handles the real-time conversation
  (fast, no lag, feels natural)
- After each session, a separate Gemini call
  analyzes the conversation deeply and generates
  a structured coaching summary
- That summary is injected into the next session's
  system prompt — so the AI knows what to focus on
- Every session builds on the last — progressive
  adaptive coaching

WHAT MAKES THIS DIFFERENT:
- It's not just correction — it's adaptive upskilling
- It understands fear and confidence level,
  not just grammar
- It's a conversation partner that secretly
  coaches you while chatting
- It grows WITH the user across sessions

EVERY code change, prompt edit, or architecture
decision must serve this mission. If a change
makes the conversation feel less natural, less
warm, or more robotic — it goes against the
mission, even if it's technically "better."

═══════════════════════════════════════

> **NOTE TO ANY FUTURE EDITOR (human or AI):** The PRODUCT MISSION section above is load-bearing context for every decision in this codebase. Do not remove it. Do not "consolidate" it. Do not modify its wording. It stays at the top, verbatim, forever.

## Overview
Real-time AI English conversation coach. Flow: log in → scenario or assessment → spoken conversation → corrections → dashboard.

## Stack & Structure
**Backend** (`artifacts/api-server/`, `aria-api`): Express ^5, ws, @google/genai (Vertex), pg, drizzle-orm, pino. Key: `gemini-live.ts` (router), `assessment-handler.ts`, `coaching-handler.ts`, `db.ts`, `shared/{prompts,gemini-utils}.ts`, `lib/{logger,jwt-utils,email,session-limits}.ts`, `routes/*`.
**Frontend** (`artifacts/english-tutor/`, `aria-frontend`): React, Vite, Tailwind, motion. Key: `src/screens/`, `src/hooks/`, `src/components/`, `src/lib/`.
**Shared**: `packages/db/`, `packages/api-zod/`. TypeScript ~5.9, pnpm catalog workspace.

## Architecture
**Browser** ⇄ WebSocket `/api/ws/gemini-live?scenario=X&token=JWT`. Uplink: PCM Int16 16kHz + JSON ctrl. Downlink: JSON.
**`aria-api`**: `gemini-live.ts` router-only — JWT → gates → dispatch `attachAssessmentSession` or `attachCoachingSession`. REST on `/api/...`.
**Vertex Gemini Live**: `@google/genai`, `vertexai:true`, model `gemini-live-2.5-flash-native-audio`. `responseModalities: AUDIO`, `temperature: 0.5`, `automaticActivityDetection: disabled`.
**Supabase Postgres** via `DATABASE_URL` — see Database.

## Rules — DO NOT VIOLATE
**5.1 Assessment vs Coaching isolation (load-bearing).** `assessment-handler.ts` and `coaching-handler.ts` share NO executable code. Shared data/types only go in `shared/`. **If it's behavior, duplicate it; if it's data/types, share it.**
**5.2 `gemini-live.ts` router is read-only.** JWT → gates → dispatch. Once dispatched, never touches the WebSocket again.
**5.3 Frontend screens own their own WS + audio wiring.** `AssessmentScreen` / `CoachingScreen` each instantiate `useAudioPipeline` + `useWebSocket` and tune `silenceFramesToEnd` per screen. Don't factor into a "live session" parent.
**5.4 Never await DB writes inside tool-call handlers.** All write-only tools fire-and-forget. Awaiting Supabase adds ~1.3s per call. Only `list_user_memories` awaits.

## Deployment
GCP project `ai-english-tutor-494506`, `us-central1`. Frontend `aria-frontend-1070326192395.us-central1.run.app`, API `aria-api-1070326192395.us-central1.run.app`. Images `us-central1-docker.pkg.dev/ai-english-tutor-494506/aria-repo/{frontend,api-server}:<tag>`. Required flags: `--min-instances=1`, `--session-affinity`, `--timeout=3600`. See DEPLOY.md. No staging.
**Env vars**: `DATABASE_URL`, `JWT_SECRET` (secrets), `PORT`, `VITE_API_URL`, `VITE_GOOGLE_CLIENT_ID` (build-time), `EMAIL_*`, `NODE_ENV` (optional).

## Database
Tables in `db.ts` `initDb()`, additive migrations:
- `users` — `username` UNIQUE lowercased; `password_hash` NULL for Google-only; `initial_level`, `timezone`, streak fields, `google_id` UNIQUE, `avatar_url`.
- `grammar_logs` — session_id, user_id (FK SET NULL), original/corrected, mistake_type.
- `user_memories` — UNIQUE `(user_id, key)`, upserted.
- `session_summaries` (V1) — fluency_score, pace/sentence/vocab scores.
- `session_summaries_v2` (JSONB) — `summary_json`. Only `job_interview` / `casual_chat`.
- `session_logs` — duration_seconds. Drives streak + dashboard.
- `vocabulary_bank` (50 seed words), `user_vocabulary` UNIQUE `(user_id, word)`.
- `email_verifications` — code_hash (sha256), 6-digit, 15-min TTL, single-use.

## WebSocket Protocol
Endpoint: `wss://<host>/api/ws/gemini-live?scenario=<s>&token=<JWT>`. JWT verified on upgrade; invalid → close `4401`.
**Browser → Server**: PCM Int16 16kHz | `activityStart` | `activityEnd` | `interrupt` | `bargeInStart` | `bargeInEnd` | `pong` | `text`.
**Server → Browser**: `ready` | `audio` | `turnComplete` | `activityState` | `transcript` | `grammar_correction` | `correction_prompt` | `vocabulary_taught` | `assessment_complete` | `sessionWarning` | `sessionLimit` | `vad_error` | `error` | `ping`.
**Heartbeat**: 25s ping / 15s pong (40s grace).

## Audio Pipeline
Mic → ScriptProcessorNode (2048) → RMS VAD → Int16 16kHz → `ws.send`. Server `forwardAudioChunk()` guards (DO NOT REORDER): `!geminiSession`, `turnInterrupted`, `!inActivityWindow`, `aiSpeaking`. Gemini 24kHz → `{type:"audio"}` UNLESS `turnInterrupted` or `postTurnAudioBlocked` (§11.1) → `enqueueAiAudio()` with fade-in + masterGain ramp.
**No `MIN_SPEECH_FRAMES` gate.** Once `activityStart` fires, `activityEnd` MUST eventually fire on silence — a min-speech gate caused deadlock. Stuck listening is worse than spurious noise turns.
**ChunkRateLimiter**: real speech ~20/s; >100/s = abuse.
**Barge-in**: Binary PCM flows during barge-in; VAD suppressed via `isBargeInActiveRef`. Spacebar = single-tap interrupt, NOT hold. **Do not re-add `isBargeInActiveRef` to the binary-send guard** — silences the user.

## Vertex 2.5 Quirks (load-bearing)
**11.1 Post-turnComplete rephrased audio.** Vertex sometimes emits a 2nd audio turn after turnComplete. Dropped via `postTurnAudioBlocked`: armed after turnComplete if NOT `inActivityWindow` AND NOT same-frame `toolCall` AND NOT `toolCallInTurn` AND `audioSentThisTurn` (defense-in-depth: a turn that never sent audio can't produce a rephrase). Cleared on activity events, toolCall arrival, after `sendToolResponse`.
**11.2 `tool_call` + `turn_complete` cross-frame split.** Vertex splits these across frames. Per-message `!msg.toolCall` catches same-frame; `toolCallInTurn` flag catches split-frame — set on toolCall arrival, cleared on next user input. Without it, standalone turnComplete arms rephrase block and drops post-tool audio.
**11.3 Runaway `save_user_memory` retry.** Vertex retries 20+ times on non-`success`. **Fix**: dedup + per-turn cap BOTH return `{output:"success", note:"already_saved"}`. Cap resets on user `activityStart`. **`note: "rate_limited"` does NOT silence Vertex** (logs 2026-04-30 user 42: 25 retries in 9s after `note:"rate_limited"`; same session shows Vertex stops on the very first `note:"already_saved"` at 15:31:26.248). Use `already_saved` for both branches even though the cap branch hasn't actually persisted the fact — Layer 3's `userTurnsCompleted` gate still enforces 3 real user turns. The retry storm caused by `rate_limited` was the upstream root cause of phantom turn-counter increments and premature `complete_assessment` (user heard 9s of silence, said "hello?" to wake Aria → fresh `activityStart` → `savesThisTurn` reset → next save succeeded → storm broke, but the "hello?" turn falsely incremented `userTurnsCompleted`).
**11.4 Premature `complete_assessment` after Q1.** User front-loads facts → Vertex skips Q2/Q3. Three-layer fix: (1) prompt linear 4-TURN flow + "STOP. Wait for user." + `CRITICAL — TOOL CALL TIMING` at end (position load-bearing); (2) save-cascade collapse: Q1→name, Q2→job, Q3→english_goal + `MAX_SAVES_PER_TURN = 1`; (3) server gate: `userTurnsCompleted < 3` → `{output:"rejected", reason:"Ask ONLY question N next, then STOP."}`.
**11.5 SDK instance reuse → 1007.** Stale state → 1007 "Precondition check failed". **Fix**: fresh `GoogleGenAI` per WS connection + 3s `GEMINI_SESSION_COOLDOWN_MS`.
**11.6 `automaticActivityDetection` must stay disabled.** Built-in VAD conflicts with our manual signals; both enabled → erratic turns.
**11.7 Noise-induced activity events tear down §11.2 (assessment only).** During save cascade, `aiSpeaking` false → VAD fires noise activity events → §11.2 torn down → Q2 dropped. **Fix**: gate protection-state mutations on `!toolCallInTurn` in real-turn branches. While `toolCallInTurn=true`, events are noise — don't touch `userTurnsCompleted`/`savesThisTurn`/`toolCallInTurn` (only `bargeIn*` clear it). `postTurnAudioBlocked` still cleared. Per §5.1, coaching-handler NOT changed.
**11.8 `toolCallInTurn` persisted across turns, blocking `userTurnsCompleted` (fixed 2026-04-30).** §11.7 stopped clearing `toolCallInTurn` on activity events to protect cascades, but it was only cleared on `bargeIn*`. In normal assessment (no barge-in), `toolCallInTurn` stayed true from the first `save_user_memory` onward → every later `activityEnd` skipped `userTurnsCompleted++` → `complete_assessment` rejected (1 < 3) → Aria re-asked Q2. **Fix**: clear `toolCallInTurn` on `turnComplete`, AFTER the `postTurnAudioBlocked` arming check. Safe because `audioSentThisTurn` independently guards the cross-frame split case (§11.2). `audioSentThisTurn` also reset on `turnComplete`.

## System Prompts (`shared/prompts.ts`)
`buildSystemInstruction(scenario, memories, summaries, fluencyScore, vocabWord, moodHint, lastSummaryV2, sessionCount)`:
- `onboarding` → `ONBOARDING_SYSTEM_PROMPT` alone (NO `SESSION_OPENING_RULES`).
- `job_interview` / `casual_chat` → `SESSION_OPENING_RULES` + scenario template (V2 profile) + session-start + memories + mood + vocab + `TOOL_INSTRUCTIONS`.
- other → legacy `COACH_ARIA_CORE`.

`ONBOARDING_SYSTEM_PROMPT` is intentionally lean — Q1/Q2/Q3 wording is **load-bearing; do not expand or rephrase**. V2 placeholders (`[SESSION_NUMBER]`, `[BEGINNER/INTERMEDIATE/ADVANCED]`, `[WEAK_AREAS]`) injected from latest `session_summaries_v2.summary_json`. `buildSessionStartBlock` / `buildFluencyBlock` / `buildMoodBlock` + `inferMoodHintFromContext` provide per-session context.

## Tools
**Assessment**: `complete_assessment(level, message)` — gated `userTurnsCompleted < 3` → rejected; else cooldown + `assessment_complete` + fire-and-forget `saveInitialLevel`. `save_user_memory(key, value)` — allowlist → dedup → per-turn cap → DB fire-and-forget; always success-shaped. `list_user_memories()` **awaited**. `delete_user_memory(key)` — fire-and-forget.
**Coaching**: same memory tools plus `log_grammar_error(original, corrected, type)` — fire-and-forget DB, sends `grammar_correction` + `correction_prompt`, returns success with `mandatory_next_step`. `mark_vocabulary_taught(word)` — sends `vocabulary_taught`, fire-and-forget DB.

**MEMORY_KEY_ALLOWLIST** (`shared/gemini-utils.ts`): name, nickname, age, city, country, job, hobby/hobbies, goal, english_goal, native_language, interests, family, personality, learning_style, favourite_topics, level, education, school/university/college, major, year/grade/semester. Unrecognised → rejected.

## Session Limits (`lib/session-limits.ts`)
9-min hard cap; 2-min warning at 7 min. `MIN_MEANINGFUL_SESSION_SECONDS = 30`. Concurrent-session slot per user. Account-age gate. Cooldown `GEMINI_SESSION_COOLDOWN_MS = 3000`. Recent-connect abuse: >5/30s without turnComplete → failure. `audioWithoutTurnTimer`: 10s no turnComplete → failure. `ChunkRateLimiter`: >100/s → drop. Daily audio quota from `session_logs`. `recordSessionFailure` on Gemini 1008 + abuse (NOT 1006/1007).

## Frontend
- `AssessmentScreen` — `silenceFramesToEnd: 18`, `scenario: "onboarding"`. Skip after 3 min → level 5. 3.5s delay on `assessment_complete`.
- `CoachingScreen` — `silenceFramesToEnd: 18`. Scenarios `casual_chat` / `job_interview`. Barge-in + scenario picker + feedback rail.
- `useWebSocket` 12s timeout. `useAudioPipeline` exposes `isAiSpeakingRef`, `sessionActiveRef`, `fluencySignalsRef`, `micVolumeRef`, `aiAnalyserRef`.

## Constants — DO NOT CHANGE WITHOUT TESTING
| Constant | Where | Value | Reason |
|---|---|---|---|
| `SPEECH_THRESHOLD` | useAudioPipeline | 0.008 | Lower → false-trigger on breathing. |
| `NOISE_SPIKE_TOLERANCE` | useAudioPipeline | 3 frames | Sticky-silence debounce; noisy mics never fire activityEnd otherwise. |
| `MIN_START_FRAMES` | useAudioPipeline | 2 frames | Leading-edge debounce. **Floor 2** — 1 re-creates ghost-window failure. |
| `COACHING_SILENCE_FRAMES` | CoachingScreen | 18 (~760 ms) | Snappy reply latency. |
| `ASSESSMENT_SILENCE_FRAMES` | AssessmentScreen | 18 | Longest mid-pause 7 frames; 2.5× margin. **Don't lower below 18.** |
| `temperature` | both handlers | 0.5 | 0.6 → canned; 0.4 → too rigid. |
| `MAX_SAVES_PER_TURN` (coach/assess) | per-handler | 2 / 1 | Assess=1 collapses post-Q1 cascade. Per §5.1. |
| `REQUIRED_USER_TURNS` | assessment-handler | 3 | Server gate on `complete_assessment`. |
| `GEMINI_SESSION_COOLDOWN_MS` | shared/gemini-utils | 3000 | SDK concurrency insurance. |
| `MAX_SESSION_DURATION_MS` | session-limits | 9 min | 2-min warning at 7 min. |
| `MIN_MEANINGFUL_SESSION_SECONDS` | session-limits | 30 | Shorter sessions skip streak/dashboard. |
| Heartbeat | both handlers | 25s ping / 15s pong | 40s grace; <30s tripped on cellular blips. |
| `FIRST_CHUNK_BUFFER` / `BUFFER_AHEAD` / `MAX_DRIFT` / fade-in | useAudioPipeline | 50/80/500 ms + 256 samples + 15 ms | Eliminates clicks/seam artifacts. |

**VoiceOrb animation rule.** Only the inner orb's `transform: scale(...)` reacts to live volume — listening `1 + micVolume * 0.35`, AI-speaking fixed `1.15`. Ping rings are CSS keyframes. **Do NOT add Framer Motion volume-reactive animations to VoiceOrb** — 14-target Motion version cost 10–12 ms/frame vs 2–3 ms with CSS.

**Mic-bars 60fps rule.** Mic visualizer reads `audio.micVolumeRef.current` in a screen-owned rAF loop, mutating DOM directly; `micVolumeRef` is unthrottled. `RENDER_THRESHOLD = 0.02` only applies to the React `setMicVolume` path for VoiceOrb. **Don't revert bars to read `audio.micVolume`** — orb = throttled state, bars = unthrottled ref.

**AI-bars frequency-driven rule.** VoiceOrb wave bars during `ai-speaking` are driven by real frequency data via `aiAnalyserRef` (AnalyserNode `smoothingTimeConstant = 0.85`). 7 bars sample bins `[2,4,7,10,13,15,18]`. Triple smoothing: 0.85 → JS exp 0.82 → CSS 60 ms. **Do NOT restore `@keyframes aria-wave`** — fake fixed-cadence with no speech connection.

- Be concise. No explanations unless asked.
- Only modify files I explicitly mention.
- No summaries of what you did after completing a task.
- Think before acting. Plan first, then execute.
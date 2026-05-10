# CLAUDE.md — Coach Aria (AI English Tutor)

## MISSION (read-only, do not change wording)
Coach Aria = confidence+fluency builder, NOT only a grammar corrector. Real enemy = fear of speaking, not bad grammar.
Every code/prompt/arch decision must keep conversation warm, natural, human — robotic = wrong direction.

WHAT IT FIXES (priority order): (1) Fear of speaking — safe space for mistakes. (2) Vocabulary gaps — right word, right time. (3) Fluency — smooth, natural flow. (4) Grammar — side effect of conversation, not main focus.

HOW IT WORKS: AI has real conversations → secretly analyzes level while talking → adapts training to push next level (like smart gym program) → grows WITH user across sessions, not a static tool.

HOW IT DETECTS LEVEL: Pauses = uncertainty. Short sentences = low confidence. Tone/rhythm/word choice patterns. Builds full picture of weaknesses over time.

SILENCE DETECTION: Paused thinking → keep listening. Finished speaking → respond. This distinction is CRITICAL to the experience.

ARCHITECTURE: Gemini Live handles real-time conversation (fast, no lag) → after session, separate Gemini call analyzes deeply → generates structured coaching summary → injected into next session's system prompt → every session builds on the last (progressive adaptive coaching).

WHAT MAKES IT DIFFERENT: Adaptive upskilling, not just correction. Understands fear + confidence level, not just grammar. Conversation partner that secretly coaches while chatting. Grows with user across sessions.

WHO IT'S FOR: The "Passive to Active" gap — billions across Africa, South/Southeast Asia who are academically capable, can read/write/pass exams in English, but freeze when speaking. Talented people held back by one missing skill. Existing solutions fail them: Duolingo = not speaking focused, Speak App = expensive, ChatGPT Voice = no structure/progression/memory, human tutors = too expensive for this demographic.

TARGET USER PROFILE: Smart, academically capable. Can read + write English. Understands spoken English. Knows vocabulary on paper. Freezes when they have to SPEAK. Forgets words they actually know. Gets anxious mid-sentence. Needs reps, not lessons.

## Graph: graphify-out/
Use before grep for structural/"where is X"/"what calls Y" questions.
Built 2026-05-02. 432 nodes · 465 edges · 104 communities. 77.7× token reduction per query. **Stale after 2026-05-07 changes (turn control, tools, scoring, per-session IELTS). Run `/graphify . --update` before querying.**
God nodes (by edge count): `attachCoachingSession` (19), `attachAssessmentSession` (14), `useAudioPipeline` (12), `attachGeminiLiveRelay` (11), `buildSystemInstruction` (11), `CoachingScreen` (11), `customFetch` (10), `AssessmentScreen` (9).
Commands: `/graphify query|path|explain`. Re-index after non-trivial moves: `/graphify . --update`. Graph = fast index, not authoritative.

## Quick Map
- Backend `artifacts/api-server/` (aria-api): Express 5, ws, @google/genai (Vertex), pg, drizzle, pino. Router=`gemini-live.ts`; handlers=`assessment-handler.ts`/`coaching-handler.ts`; shared=`shared/{prompts,gemini-utils,phonetic}.ts`.
- Frontend `artifacts/english-tutor/` (aria-frontend): React 19+Vite 7+Tailwind 4+motion. Screens: AuthScreen, CoachingScreen, AssessmentScreen, DashboardScreen, MemoryScreen, LandingScreen. Host routing: `coachaira.tech`→landing, `chat.coachaira.tech`→app.
- Workspace pkgs: `lib/{db,api-zod,api-spec,api-client-react}`, `scripts/`. TypeScript 5.9, pnpm 10.
- Postgres via `DATABASE_URL` (Supabase). Schema in `db.ts initDb()` (additive migrations only).
- Gemini Live: `vertexai:true`, model `gemini-live-2.5-flash-native-audio`, `responseModalities:AUDIO`, `temperature:0.5`, `automaticActivityDetection:disabled` (§11.6). Post-session summaries: `gemini-2.0-flash` via REST.
- WS `/api/ws/gemini-live?scenario=&token=`. JWT on upgrade; invalid→close `4401`. Heartbeat 25s ping/15s pong (40s grace).
- Router gates (order): JWT verify → rapid-reconnect abuse → account age (2s) → concurrent slot (1/user) → daily session limit (4/day) → daily audio limit (1hr/day) → dispatch.
- Deploy: Cloud Build → Artifact Registry → Cloud Run. Services: `aria-api` (Node), `aria-frontend` (nginx+SPA). Update detection: `VITE_BUILD_ID` → `/version.txt` polled every 60s.

## Rules — DO NOT VIOLATE
**5.1** `assessment-handler.ts` / `coaching-handler.ts` share NO executable code. Behavior→duplicate; data/types→`shared/`.
**5.2** `gemini-live.ts` router read-only. JWT→gates→dispatch. Never touches WS after dispatch.
**5.3** `AssessmentScreen`/`CoachingScreen` each own `useAudioPipeline`+`useWebSocket`. Don't factor into parent.
**5.4** Never await DB writes in tool-call handlers. Fire-and-forget. Only `list_user_memories` awaits.

## Audio Pipeline — load-bearing
- `forwardAudioChunk()` guard order (DO NOT REORDER): `!geminiSession`, `turnInterrupted`, `!inActivityWindow`, `aiSpeaking`, `bargeInCooldown`, `chunkRateLimiter`, `pcmRms < SERVER_SILENCE_RMS_THRESHOLD`.
- **`inActivityWindow` lifecycle**: Opens on VAD `activityStart`. Stays open through VAD silence — only closes on button press (`user_done_speaking`), barge-in release (`bargeInEnd`), `end_of_turn`, timeout (60s), or disconnect. No silence-based constants gate audio forwarding.
- **Barge-in** (coaching only): hold button or hold Spacebar to interrupt AI and speak. Release = `bargeInEnd` + `user_done_speaking` (AI replies). Binary PCM flows during barge-in; VAD suppressed via `isBargeInActiveRef`. **Do NOT add `isBargeInActiveRef` to binary-send guard** — silences user.
- `ChunkRateLimiter`: >100/s=abuse→drop.

## Turn Control — load-bearing
- **"I'm Done" button + Enter key**: Both AssessmentScreen and CoachingScreen. Sends `user_done_speaking` → server sends `activityEnd` to Gemini. `donePressedThisTurn` disables button until next `turnComplete`.
- **Synthetic activityStart on button press**: If `user_done_speaking` arrives without prior `activityStart` (user pressed button before VAD threshold), server sends synthetic `activityStart` + `activityEnd` pair. Ensures Gemini always responds to button press regardless of VAD state. Both handlers (§5.1).
- **Audio window stays open until button**: `inActivityWindow` opens on first `activityStart` (VAD speech detection) and stays open until `user_done_speaking` (button/Enter) or `bargeInEnd`. VAD silence (`activityEnd`) does NOT close the window or reset `activitySignalSent` — audio keeps forwarding through pauses. This applies to BOTH assessment and coaching handlers. Safety: `ACTIVITY_WINDOW_TIMEOUT_MS=60000` auto-closes if no button press within 60s.
- **`geminiActivityOpen` removed from assessment**: `activitySignalSent` now serves both purposes (preventing duplicate activityStart and tracking Gemini window state) since it's no longer reset on VAD silence.
- **Assessment has no Interrupt button**: Assessment is Q&A flow only — no barge-in needed.
- **Barge-in release = done**: In coaching, releasing Interrupt button or Spacebar sends both `bargeInEnd` and `user_done_speaking`, so user doesn't need to press two buttons.
- **7-min Gemini injection** (all coaching scenarios): At 7 minutes, server injects `sendRealtimeInput({ text: "INSTRUCTIONS: You have about 2 minutes remaining..." })` into Gemini session. Model receives time signal to wrap up gracefully. IELTS uses this to trigger session-end feedback delivery. **Must use `sendRealtimeInput`, NOT `sendClientContent`** — `sendClientContent` crashes chirp3 audio pipeline with "audio/x-raw-tokens requires ContentChunk.tokens.token_ids" error (§11.9).

## Assessment Scoring — IELTS-style
- 4 dimensions: Fluency, Vocabulary, Grammar, Confidence (each 1–10).
- `complete_assessment` tool returns 4 scores + 4 feedback strings + message + user facts.
- Server computes `level = Math.round(avg of 4 scores)`. Fire-and-forget `saveAssessmentScores()` persists to DB.
- DB columns: `assessment_fluency`, `assessment_vocabulary`, `assessment_grammar`, `assessment_confidence` on `users` table.
- Frontend shows animated score bars with dimensional breakdown (coral/amber/emerald/sky).
- Rubric bands: shared constant `IELTS_SCORING_RUBRIC` in `shared/prompts.ts`. Used by both onboarding assessment and post-session coaching analysis.

## System Prompts — load-bearing
- `ONBOARDING_SYSTEM_PROMPT` Q1/Q2/Q3 wording is load-bearing; do not expand or rephrase. Contains SPEAKING PACE block — do not remove.
- Onboarding uses `ONBOARDING_SYSTEM_PROMPT` ALONE (no `SESSION_OPENING_RULES`).
- `job_interview`/`casual_chat`/`ielts_speaking`: V2 profile injection via `buildV2Profile()`. Placeholders: `[SESSION_NUMBER]`, `[BEGINNER/INTERMEDIATE/ADVANCED]`, `[WEAK_AREAS]`, `[IMPROVING_AREAS]`, `[MASTERED_AREAS]`, `[REPEAT_VOCAB]`, `[NATURAL_VOCAB]`, `[MASTERED_VOCAB]`, `[LEARNED_FILLERS]`, `[CONFIDENCE_SCORE]`, `[PAUSE_FREQ]`, `[PAST_TOPICS]`, `[SESSION_FOCUS]`, `[INSTRUCTIONS]`, `[SESSION_SUMMARY]`, `[IELTS_FLUENCY]`, `[IELTS_VOCABULARY]`, `[IELTS_GRAMMAR]`, `[IELTS_CONFIDENCE]`, `[IELTS_STRENGTHS]`, `[IELTS_AREAS_TO_IMPROVE]`. Source: latest `session_summaries_v2.summary_json`.
- **Casual chat grammar = severity-based** (not drill-based): matches job_interview's LOW/MID/HIGH model. No "say it back to me" drill — confidence-first approach. Changed from 6-step correction drill.
- **Coaching freeze rescue protocol**: 4-step structured escalation (5s wait → 10s gentle nudge → 15s scaffold with options → 20s pivot topic). Applies to all coaching scenarios (casual_chat, job_interview). IELTS has its own Part 2 rescue.
- **Session-count adaptation**: Sessions 1-3 COMFORT mode (max patience, celebrate everything), 4-7 BUILDING (start pushing gently), 8+ GROWTH (challenge more, expect more). Driven by `[SESSION_NUMBER]` placeholder.
- **In-context vocabulary upgrade**: AI models better alternatives naturally when user uses weak/vague words (e.g., user says "good" → AI uses "enjoyable"). No explicit correction — lead by example.
- **Casual chat uses profile level**: Starts at `[BEGINNER/INTERMEDIATE/ADVANCED]` from V2 profile instead of detecting from scratch each session.
- `ielts_speaking`: `IELTS_SPEAKING_PROMPT_TEMPLATE` — IELTS examiner persona, 3-part structure (Part 1 familiar topics → Part 2 cue card monologue → Part 3 abstract discussion), semantic transition phrases as self-checkpoints (no turn counting), Option C hybrid level adaptation (topic difficulty adapts silently, structure stays rigid), no grammar drill mid-test (log_grammar_error tool response overridden), session-end feedback with estimated band + pronunciation disclaimer, cue card topic bank (10 topics, 3 tiers), rescue mechanism for Part 2 freezes. Vocab word injection skipped (`buildSystemInstruction` guards `scenario !== "ielts_speaking"`).
- **IELTS topic repetition prevention**: Part 2 cue cards avoid repeats via `[PAST_IELTS_CUECARD_TOPICS]` placeholder — populated by `getPastIeltsCueCardTopics()` DB query (all past `part2_topic` values across IELTS sessions). Part 1/3 topics use `[PAST_TOPICS]` (best-effort, model-generated). `buildV2Profile` merges IELTS-specific fields (`part1_topics`, `part3_topics`, `part2_topic`) into `[PAST_TOPICS]`. Bank exhaustion rule: pick least-recently-used, change 1-2 bullet points, never announce reuse. IELTS V2 schema includes `topics_discussed` (union of all parts) for cross-scenario compatibility.
- Position of `CRITICAL — TOOL CALL TIMING` block at end of onboarding prompt is load-bearing (§11.4).

## Post-Session Flow
- Triggered on WS close if `userId` exists and `sessionDurationSecs > MIN_MEANINGFUL_SESSION_SECONDS`.
- V1 summary: mechanical fallback saved immediately → upgraded by `gemini-2.0-flash` REST call asynchronously.
- V2 summary: structured JSON via `gemini-2.0-flash` for `job_interview`/`casual_chat`/`ielts_speaking`. Stored in `session_summaries_v2.summary_json`. Includes `session_assessment` block with 4-dimension IELTS scores (Fluency, Vocabulary, Grammar, Confidence 1-10) + feedback + strengths + areas_to_improve. Consumed by `buildV2Profile` for next session's prompt. V2 prompt now includes previous session's measured fluency breakdown (pace/sentence/vocab scores) as calibration context for AI scoring.
- `confidence` (qualitative: pause_frequency, sentence_length, observations) and `session_assessment.confidence` (IELTS-calibrated 1-10 score) coexist — different purposes.
- **Rolling level**: `buildV2Profile` accepts last 3 V2 summaries via `getRecentSessionSummariesV2()`. `computeRollingLevel()` averages level across recent sessions (not snapshot from last session). `computeRollingScore()` averages IELTS dimension scores. Single bad session won't reset perceived level.
- Streak update gated on summary persistence (no summary = no streak increment).
- Fluency signals (pause count, word count, avg pause) POSTed by client at session end.

## Tools — load-bearing
- **Assessment**: only `complete_assessment` (1 tool). `save_user_memory`/`list_user_memories`/`delete_user_memory` removed — caused Vertex retry cascades.
- **Coaching**: 5 base tools — `log_grammar_error`, `save_user_memory`, `mark_vocabulary_taught`, `delete_user_memory`, `list_user_memories`. IELTS adds 6th: `send_answer_guidance` (conditionally declared for `ielts_speaking` only). Tool call instructions embedded in Part 1/2/3 structure blocks. Server computes hints via `computeIeltsHints()` (structure per part + personalized tips from V2 profile scores), sends `questionHint` WS message to frontend, replies `{ output: "success" }` to Gemini. Frontend shows left-side `IeltsHintCard` during user's turn, clears on `ai-speaking` state change. Desktop only (V1).
- **All coaching tool responses are pure status codes** — no instructions, no `mandatory_next_step`, no `reason` text. System prompt is the single source of truth for behavior (drill protocol, IELTS no-drill, etc.). Instructions in tool responses caused Vertex re-planning → double-replies / two-questions-in-one-turn. Response shapes: `{ output: "success" }`, `{ output: "skipped" }` (phonetic gate rejected), `{ output: "ignored" }` (key not in allowlist). Only `list_user_memories` carries data (awaited read, model explicitly requested it).
- **`log_grammar_error` "skipped" response**: When phonetic gate rejects a correction (ASR disagrees with model's `original_text`), response is `{ output: "skipped" }`. `TOOL_INSTRUCTIONS` tells model: "skipped" = ambiguous audio, do NOT drill.
- All write tools fire-and-forget (§5.4). Only `list_user_memories` awaits (coaching only).
- `complete_assessment` server-gated `userTurnsCompleted < 3` → rejected (§11.4). Budget: max 5 calls.
- `save_user_memory` ALWAYS success-shaped. **Never return `note:"rate_limited"`** — triggers Vertex retry storm (§11.3).
- `MEMORY_KEY_ALLOWLIST` in `shared/gemini-utils.ts`. Unknown keys→`{ output: "ignored" }`.

## Session Limits
- 9-min hard cap; 2-min warning at 7 min. `MIN_MEANINGFUL_SESSION_SECONDS=30`.
- `DAILY_SESSION_LIMIT=4` sessions/user/UTC-day (admins exempt). `DAILY_AUDIO_LIMIT_SECONDS=3600`.
- Concurrent: 1 active session per user (in-memory Map). NO global cap across users.
- `GEMINI_SESSION_COOLDOWN_MS=3000`. >5 connects/30s without turnComplete→abuse signal. `audioWithoutTurnTimer` 10s→failure.
- `MIN_ACCOUNT_AGE_MS=2000`. `recordSessionFailure` on Gemini 1008+abuse codes (NOT 1006/1007).

## Vertex 2.5 Quirks
See `docs/VERTEX_QUIRKS.md`. Active: §11.1 rephrase-block · §11.2 cross-frame split · §11.3 retry storm · §11.4 premature assessment · §11.5 SDK reuse · §11.6 VAD disabled · §11.7 noise teardown · §11.8 toolCallInTurn persistence · §11.9 sendClientContent crashes chirp3.

## Constants — DO NOT CHANGE WITHOUT TESTING
| Constant | Where | Value | Reason |
|---|---|---|---|
| `SPEECH_THRESHOLD` | useAudioPipeline | 0.008 | Lower→false-trigger on breathing |
| `MIN_START_FRAMES` | useAudioPipeline | 2 frames | **Floor 2** — 1 re-creates ghost-window failure |
| `ACTIVITY_WINDOW_TIMEOUT_MS` | both handlers | 60000 | Safety auto-close if no button press within 60s |
| `SERVER_SILENCE_RMS_THRESHOLD` | both handlers | 0.005 | Server-side silence gate — drops frames below RMS threshold to prevent phantom ASR during pauses |
| `temperature` | both handlers | 0.5 | 0.6→canned; 0.4→too rigid |
| `MAX_SAVES_PER_TURN` | coaching-handler | 2 | Assessment has no save tools |
| `REQUIRED_USER_TURNS` | assessment-handler | 3 | Server gate on `complete_assessment` |
| `GEMINI_SESSION_COOLDOWN_MS` | shared/gemini-utils | 3000 | SDK concurrency insurance |
| `FIRST_CHUNK_BUFFER`/`BUFFER_AHEAD`/`MAX_DRIFT`/fade-in | useAudioPipeline | 50/80/500ms+64 samples+15ms | Eliminates clicks/seam artifacts. Fade 256→64 (2.7ms): prevents consonant clipping |
| Voice | both handlers | Aoede | Clear warm female voice for English tutoring |
| `POST_AI_ECHO_GRACE` | useAudioPipeline | 300ms | Echo tail window after AI stops; 150ms was too short for laptop speakers |
| `ADAPTIVE_SAFETY_MULT` | useAudioPipeline | 2.5 | Multiplier for adaptive noise floor → threshold |
| `ADAPTIVE_FLOOR`/`CEIL` | useAudioPipeline | 0.008/0.04 | Bounds for adaptive threshold drift |
| `EXPECTED_FRAME_MS` | useAudioPipeline | 42 | Expected ms/frame; deviation >20% triggers scale correction |
| Spurious start limit | useAudioPipeline | 4 in 90s | Triggers PTT suggestion banner |
| Echo onset window | useAudioPipeline | 300-800ms post-AI | Decaying RMS pattern = echo, suppressed |
| Heartbeat | both handlers | 25s ping/15s pong | 40s grace; <30s tripped on cellular |
| `DAILY_SESSION_LIMIT` | session-limits | 4 | Sessions/user/UTC-day; admins exempt |
| `DAILY_AUDIO_LIMIT_SECONDS` | session-limits | 3600 | 1 hour wall-clock practice/day |
| `MIN_ACCOUNT_AGE_MS` | session-limits | 2000 | Anti-abuse: accounts must be ≥2s old |
| `MAX_CHUNKS_PER_SECOND` | session-limits | 100 | Real speech ~20; above = suspected abuse |
| WS connect timeout | useWebSocket | 12s | Cellular handshake + Gemini setup can take 5-8s on slow 4G |

## UI Animation Rules — DO NOT CHANGE
- **VoiceOrb**: only inner orb `transform:scale()` reacts to volume. No Framer Motion on orb (was 10–12ms/frame vs 2–3ms CSS).
- **Mic bars**: read `micVolumeRef.current` in rAF loop (unthrottled), NOT `micVolume` state.
- **AI bars**: driven by `aiAnalyserRef` freq data, bins `[2,4,7,10,13,15,18]`. Do NOT restore `@keyframes aria-wave` — fake cadence.

## AI Instructions
- Be concise. No explanations unless asked.
- No summaries after completing task.
- Think before acting. Plan first, then execute.

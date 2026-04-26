# CLAUDE.md — AI English Tutor (Coach Aria)

Complete project reference for AI assistants. Read this file in full before touching any code.

---

## 1. Project Overview

A real-time AI English conversation coach called **Coach Aria**. Users speak into their microphone; Aria responds with voice. The app does grammar correction, vocabulary coaching, fluency scoring, and tracks progress across sessions.

**Core experience:** One-page voice interface → hold a natural spoken conversation with Aria → receive gentle grammar corrections mid-conversation → see progress on a dashboard.

**Stack summary:** React + Vite frontend, Express + WebSocket backend, Gemini Live API for real-time voice AI, PostgreSQL for persistence.

---

## 2. Complete Tech Stack with Exact Versions

### Root workspace
| Package | Version |
|---|---|
| TypeScript | ~5.9.2 |
| pnpm (workspace manager) | catalog |
| Prettier | ^3.8.1 |

### Backend (`artifacts/api-server`)
| Package | Version |
|---|---|
| Node.js | runtime default |
| Express | ^5 |
| ws (WebSocket server) | ^8.20.0 |
| @google/genai (Gemini SDK) | ^1.50.1 |
| jsonwebtoken | ^9.0.3 |
| bcryptjs | ^3.0.3 |
| pg (PostgreSQL client) | ^8.20.0 |
| drizzle-orm | catalog |
| pino (structured logging) | ^9 |
| pino-http | ^10 |
| cors | ^2 |
| cookie-parser | ^1.4.7 |
| esbuild (bundler) | ^0.27.3 |
| vitest (testing) | ^4.1.5 |

### Frontend (`artifacts/english-tutor`)
| Package | Version |
|---|---|
| React | catalog |
| React DOM | catalog |
| Vite | catalog |
| Tailwind CSS | catalog |
| @vitejs/plugin-react | catalog |
| @tailwindcss/vite | catalog |

---

## 3. Monorepo Structure

```
workspace/                          ← pnpm workspace root
├── CLAUDE.md                       ← this file
├── package.json                    ← root scripts: build, typecheck
├── pnpm-workspace.yaml             ← workspace + catalog definitions
├── tsconfig.json                   ← base TS config
│
├── artifacts/
│   ├── api-server/                 ← Node.js backend
│   │   ├── src/
│   │   │   ├── index.ts            ← server entrypoint (HTTP + WS)
│   │   │   ├── app.ts              ← Express app, middleware, routes mount
│   │   │   ├── gemini-live.ts      ← entire WS relay + Gemini session logic
│   │   │   ├── db.ts               ← all DB queries and schema init
│   │   │   ├── lib/
│   │   │   │   └── logger.ts       ← pino logger instance
│   │   │   └── routes/
│   │   │       ├── index.ts        ← route aggregator
│   │   │       ├── auth.ts         ← POST /api/auth/register, /login
│   │   │       ├── dashboard.ts    ← GET /api/dashboard + memory/summary routes
│   │   │       ├── sessions.ts     ← session fluency score submission
│   │   │       ├── onboarding.ts   ← onboarding status check
│   │   │       └── health.ts       ← GET /api/health
│   │   ├── build.mjs               ← esbuild config
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   ├── english-tutor/              ← React frontend
│   │   ├── src/
│   │   │   ├── App.tsx             ← entire frontend: ~1800 lines, single component
│   │   │   ├── Dashboard.tsx       ← progress dashboard (separate page)
│   │   │   ├── main.tsx            ← React entry point
│   │   │   └── index.css           ← Tailwind base styles
│   │   ├── index.html
│   │   ├── vite.config.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   └── mockup-sandbox/             ← Vite preview server for canvas mockups only
│       └── (not part of the product)
│
├── packages/
│   ├── db/                         ← shared DB pool (@workspace/db)
│   │   └── src/index.ts            ← pg Pool, connects via DATABASE_URL
│   └── api-zod/                    ← shared Zod schemas (@workspace/api-zod)
│
└── scripts/
    └── post-merge.sh               ← runs after task-agent merges
```

---

## 4. Architecture — How All Pieces Connect

```
┌─────────────────────────────────────────────────────────────────┐
│  Browser (React + Web Audio API)                                 │
│                                                                  │
│  Mic → ScriptProcessorNode → RMS VAD → activityStart/End msgs   │
│  Web Audio API ← AudioBufferSourceNode ← enqueueAiAudio()       │
└──────────────────────┬──────────────────────────────────────────┘
                       │ WebSocket (ws://.../api/ws/gemini-live?
                       │           scenario=X&token=JWT)
                       │ Uplink:  binary PCM frames + JSON control msgs
                       │ Downlink: JSON {type:"audio"/"ready"/"turnComplete"/...}
┌──────────────────────▼──────────────────────────────────────────┐
│  Node.js / Express (artifacts/api-server)                        │
│                                                                  │
│  WebSocketServer on /api/ws/gemini-live                          │
│  • JWT auth on WS upgrade                                        │
│  • Per-connection Gemini Live session                            │
│  • Binary PCM frames → base64 → geminiSession.sendRealtimeInput  │
│  • activityStart/End JSON → geminiSession.sendRealtimeInput      │
│  • Gemini audio chunks → JSON {type:"audio"} → client WS        │
│  • Tool calls (save_user_memory etc.) → PostgreSQL               │
│  • On session close → AI-generated summary → PostgreSQL          │
│                                                                  │
│  REST API on /api/...                                            │
│  • /auth/register, /auth/login (JWT issued, 7-day expiry)        │
│  • /dashboard (session stats, streak, fluency history)           │
│  • /sessions/fluency (POST — submit fluency signals)             │
│  • /onboarding/status (GET — has user done assessment?)          │
│  • /memories, /memories/:key (GET/PUT/DELETE)                    │
│  • /memories/summaries, /memories/summaries/:id (GET/DELETE)     │
└──────────────────────┬──────────────────────────────────────────┘
                       │ Gemini Live SDK (@google/genai)
                       │ WebSocket to Google's servers
                       │ Uplink: audio/pcm;rate=16000 + activityStart/End
                       │ Downlink: audio/pcm;rate=24000 + toolCalls + turnComplete
┌──────────────────────▼──────────────────────────────────────────┐
│  Gemini Live API                                                  │
│  Model: models/gemini-3.1-flash-live-preview                     │
│  responseModalities: AUDIO only                                  │
│  automaticActivityDetection: disabled                            │
└─────────────────────────────────────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────────────────────┐
│  PostgreSQL (Replit managed, via DATABASE_URL)                   │
│  Tables: users, grammar_logs, user_memories, session_summaries,  │
│          session_logs, vocabulary_bank, user_vocabulary          │
└─────────────────────────────────────────────────────────────────┘
```

---

## 5. Environment Variables

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string — provided by Replit |
| `GEMINI_API_KEY` | Yes | Google Gemini API key — stored as Replit secret |
| `JWT_SECRET` | No | JWT signing secret. Defaults to `english-tutor-dev-secret-change-in-prod`. **Set this in production.** |
| `PORT` | Yes | HTTP server port — assigned by Replit per artifact. Server will throw if missing. |
| `NODE_ENV` | No | Set to `development` by the dev script. Controls pino-pretty logging and DEV console logs in the browser. |

---

## 6. All pnpm Scripts

### Root workspace
```bash
pnpm build          # typecheck all packages then build all artifacts
pnpm typecheck      # typecheck libs + all artifact packages
pnpm typecheck:libs # typecheck shared packages only
```

### `artifacts/api-server`
```bash
pnpm dev        # NODE_ENV=development, build then start (used by workflow)
pnpm build      # esbuild bundle → dist/index.mjs
pnpm start      # node --enable-source-maps ./dist/index.mjs
pnpm typecheck  # tsc --noEmit
pnpm test       # vitest run
```

### `artifacts/english-tutor`
```bash
pnpm dev        # vite dev server, binds 0.0.0.0 (used by workflow)
pnpm build      # vite production build
pnpm serve      # vite preview of production build
pnpm typecheck  # tsc --noEmit
```

### Running in Replit
Two persistent workflows manage the services:
- **`artifacts/api-server: API Server`** → runs `pnpm --filter @workspace/api-server run dev`
- **`artifacts/english-tutor: web`** → runs `pnpm --filter @workspace/english-tutor run dev`

---

## 7. Key Files

### `artifacts/api-server/src/gemini-live.ts` (~1120 lines)
**The most important server file.** Contains everything related to the real-time session:
- `MEMORY_KEY_ALLOWLIST` — set of permitted memory keys
- `COACH_ARIA_CORE` — the complete Aria persona system prompt
- `ONBOARDING_SYSTEM_PROMPT` — assessment-only prompt
- `SCENARIO_ROLES` — per-scenario role injections (`job_interview`, `restaurant`, `casual_chat`)
- `buildSystemInstruction()` — assembles final system prompt from persona + scenario + memory + fluency + mood + vocab
- `buildFluencyBlock()` — injects difficulty guidance based on fluency score
- `inferMoodHintFromContext()` — keyword scan of recent summaries and memories to pre-infer mood
- `attachGeminiLiveRelay()` — mounts the WebSocket server, handles the full session lifecycle
- All tool call handlers: `log_grammar_error`, `save_user_memory`, `delete_user_memory`, `list_user_memories`, `mark_vocabulary_taught`, `complete_assessment`
- Session close handler: AI-generated summary via `gemini-2.0-flash` if session >60s

### `artifacts/english-tutor/src/App.tsx` (~1800 lines)
**The entire frontend.** Single React component (plus a few helpers). Contains:
- Auth screens (login/register)
- Onboarding/assessment flow
- Main session UI (desktop + mobile layouts)
- Full Web Audio API pipeline: mic capture, RMS VAD, PCM downsampling, audio playback scheduling
- All WebSocket message handling
- Barge-in logic
- Fluency signal collection and submission
- `decodeGeminiAudio()` — base64 PCM → Float32Array
- `enqueueAiAudio()` — the audio scheduling engine (see Audio Pipeline section)
- `stopAiAudio()` — immediate audio cutoff (barge-in / session end)

### `artifacts/api-server/src/db.ts`
All PostgreSQL queries. Schema initialised on server start via `initDb()`. Every DB function is in this file — no ORM queries elsewhere.

### `artifacts/english-tutor/src/Dashboard.tsx`
Progress dashboard component: Overview tab (streak, fluency score, heatmap), Sessions tab (fluency history chart), Mistakes tab (grammar log), Memory tab (Aria's stored facts + session summaries).

---

## 8. Complete Audio Pipeline

### Microphone → Gemini

```
Browser mic (getUserMedia)
  ↓ MediaStreamAudioSourceNode
  ↓ AnalyserNode (RMS for VAD + volume display)
  ↓ ScriptProcessorNode (2048 samples, ~50ms frames)
      │
      ├── RMS VAD: if rms > 0.008 → activityStart JSON
      │           if silence ≥ 18 frames AND speech ≥ 6 frames → activityEnd JSON
      │
      └── Audio send: if ws OPEN && session active && !isAiSpeaking
              downsampleBuffer(input, nativeSampleRate, 16000)
              → Int16Array (PCM 16kHz 16-bit mono signed little-endian)
              → wsRef.current.send(int16Data.buffer)  [binary frame]
                    ↓
              Node.js WebSocket server receives binary frame
              → forwardAudioChunk() applies guards (see Guard Order section)
              → triggerBuf.toString("base64")
              → geminiSession.sendRealtimeInput({ audio: { mimeType: "audio/pcm;rate=16000", data: base64 } })
                    ↓
              Gemini Live API receives raw 16kHz PCM
```

### Gemini → Browser playback

```
Gemini Live API generates audio response
  → serverContent.modelTurn.parts[].inlineData
     { mimeType: "audio/pcm;rate=24000", data: base64 }
        ↓
  Node.js: if (!turnInterrupted) → clientWs.send({ type:"audio", mimeType, data })
        ↓
  Browser handleMessage: type === "audio" → enqueueAiAudio(data, mimeType)
        ↓
  enqueueAiAudio():
    1. Stop keepAlive oscillator if present (first chunk only)
    2. Resume AudioContext if suspended; queue chunk if resume fails
    3. decodeGeminiAudio(base64) → Int16LE bytes → Float32 (÷ 32768)
    4. If isFirstChunkOfTurn: apply 256-sample (~10ms) linear fade-in to buffer
    5. masterGain: cancelScheduledValues → setValueAtTime(current) → linearRampToValueAtTime(1, now+0.015)
    6. Schedule start time:
       - nextPlayTimeRef === 0 → currentTime + 0.05 (50ms)
       - nextPlayTimeRef stale by >500ms → currentTime + 0.08 (80ms)
       - nextPlayTimeRef slightly behind → currentTime + 0.01 (10ms)
       - else → use nextPlayTimeRef as-is (seamless chain)
    7. source.start(nextPlayTimeRef); nextPlayTimeRef += buffer.duration
    8. Set isFirstChunkOfTurnRef = false
        ↓
  Web Audio API plays PCM at 24kHz through masterGain → speakers
```

---

## 9. All Features

### Coach Aria Persona
Defined in `COACH_ARIA_CORE` (gemini-live.ts). Key traits:
- Never opens with "I"; opens with user name, reaction word, or "So…"
- Uses "let's", contractions, short sentences
- Natural backchannels during user speech ("uh-huh", "right", "mm-hmm")
- Never says "Certainly", "Absolutely", "Indeed", "Great question!"
- Temperature: 0.7 (set in Gemini session config)
- Infers mood from session context (keyword scan) before the user speaks

### Scenarios
Three selectable roleplay contexts, injected into system prompt:
- **`casual_chat`** (default): free-flowing friend conversation
- **`job_interview`**: Aria plays a hiring manager; dual role: interviewer + coach
- **`restaurant`**: Aria plays a server; guides ordering and food conversation

### Grammar Correction — 7-Step Drill Protocol
When user makes a grammar error, Aria must:
1. Call `log_grammar_error` tool (→ DB)
2. Acknowledge warmly ("Almost! Good try!")
3. Echo the mistake ("You said: '[their phrase]'")
4. Demonstrate the correction ("The correct way is: '[corrected]'")
5. Invite repetition ("Can you say that with me?")
6. Wait for user attempt
7. Praise genuinely ("Yes! That's it!") then resume conversation

The verbal drill is mandatory — Aria must never just log silently and continue.

### Memory System
**Per-user key-value facts** stored in `user_memories` table. Persisted across sessions.

Allowed keys (MEMORY_KEY_ALLOWLIST — only these can be saved, enforced server-side):
`name`, `nickname`, `age`, `city`, `country`, `job`, `hobby`, `hobbies`, `goal`, `english_goal`, `native_language`, `interests`, `family`, `personality`, `learning_style`, `favourite_topics`, `level`

Aria has three memory tools: `save_user_memory`, `delete_user_memory`, `list_user_memories`. She must call `list_user_memories` before telling the user what she remembers, and must confirm before saving or deleting.

**Session summaries**: At session close, if session lasted >60 seconds AND (memories were saved OR turns >5), the server calls `gemini-2.0-flash` to generate a 2–3 sentence coaching summary. Stored in `session_summaries`. Up to 3 most recent summaries are injected into the next session's system prompt.

### Fluency Scoring
Client-side signals collected during session: pause durations between speech turns, word counts per turn, long-word counts (>7 chars). On session end, signals are POSTed to `POST /api/sessions/fluency`. Server computes three sub-scores:
- **Pace score**: based on average pause duration (shorter pauses = higher score)
- **Sentence score**: based on average words per turn
- **Vocab score**: based on ratio of long words

Final fluency score (1–10) = weighted average. Stored on the session summary. Latest score injected into next session's system prompt to calibrate Aria's language difficulty.

### Vocabulary Tracking
Server picks one unused word from `vocabulary_bank` for each session (50 built-in professional/interview/casual words). Aria is instructed to introduce it naturally. When taught, Aria calls `mark_vocabulary_taught` tool → stored in `user_vocabulary` so the same word isn't assigned again.

### Streak & Heatmap Dashboard
`users.current_streak` and `users.longest_streak` updated on session close, timezone-aware (stored per user in `users.timezone`). Dashboard shows: current streak, longest streak, 7-day activity dots, fluency trend chart, grammar mistakes log, memory/summary panels.

### Barge-In (Hold-to-Talk During AI Speech)
Lets the user interrupt Aria mid-speech by holding the mic button:
- `onPointerDown` → `handleBargeInStart()`:
  - `stopAiAudio()` — cuts AI audio immediately
  - Sets `isBargeInActiveRef = true`
  - Sends `{ type: "bargeInStart" }` JSON to server
  - Server calls `geminiSession.sendRealtimeInput({ activityStart: {} })` immediately
- During hold: binary PCM frames flow to server (NOT blocked); VAD activity signals ARE blocked (prevents double activityStart/End)
- `onPointerUp` → `handleBargeInEnd()`:
  - Sets `isBargeInActiveRef = false`
  - Sends `{ type: "bargeInEnd" }` JSON to server
  - Server calls `geminiSession.sendRealtimeInput({ activityEnd: {} })`
- **Spacebar**: single-tap interrupt only — sends `{ type: "interrupt" }` → does NOT hold

### Stop Aria Button
Visible during AI speech. Sends `{ type: "interrupt" }` → server sets `turnInterrupted = true` → drops subsequent Gemini audio for that turn → browser calls `stopAiAudio()`.

### Onboarding / Assessment Flow
New users (no `initial_level` in DB) are routed to an assessment session:
- Uses `ONBOARDING_SYSTEM_PROMPT` — different system prompt, no grammar correction, no memory saving
- Aria asks exactly 3 questions in order
- After 3rd answer, Aria calls `complete_assessment` tool with `level` (1–10) and a warm message
- Server saves level to `users.initial_level`, sends `{ type: "assessment_complete" }` to browser
- Browser shows result screen with assessed level

---

## 10. Deliberately Tuned Constants — DO NOT CHANGE

### Activity Detection (pure RMS — NO VAD library)
**IMPORTANT**: Silero VAD was completely removed (task #77). There is NO onnxruntime, NO ONNX model, NO `vad-chunk.ts`, NO `vad-bootstrap.ts`, NO `silero_vad.onnx`, NO VAD library of any kind. **Do not add any VAD library.**

```typescript
// App.tsx — in onaudioprocess closure
const SPEECH_THRESHOLD = 0.008;       // RMS amplitude threshold for speech
const SILENCE_FRAMES_TO_END = 18;     // 18 × ~50ms = ~900ms silence → activityEnd
const MIN_SPEECH_FRAMES = 6;          // must have ≥ 6 speech frames (~300ms) before activityEnd
```

These values were tuned to eliminate false positives from breathing/background noise while remaining responsive to actual speech. Do not lower SPEECH_THRESHOLD without testing extensively — it will cause false triggers.

### Audio Scheduling (Web Audio API)
```typescript
// App.tsx — in enqueueAiAudio()
const FIRST_CHUNK_BUFFER = 0.05;   // 50ms — lookahead for first chunk of each turn
const BUFFER_AHEAD = 0.08;         // 80ms — re-anchor lookahead after large drift
// MAX_DRIFT = 0.5 (500ms)         — threshold for stale nextPlayTimeRef
// Gain fade-in = 15ms             — linearRampToValueAtTime(1, now + 0.015)
// Buffer fade-in = 256 samples    — applied to first chunk of each turn only
// isFirstChunkOfTurnRef resets on: turnComplete handler AND stopAiAudio()
// nextPlayTimeRef resets to 0 on: turnComplete handler AND stopAiAudio()
```

### Barge-In Audio Guard
Binary PCM frames are sent when: `ws OPEN && sessionActive && !isAiSpeaking`
The `isBargeInActiveRef` check was **intentionally removed** from the binary send block.
VAD signals (`activityStart`/`activityEnd` JSON) ARE still blocked by `isBargeInActiveRef`.
Do not re-add `isBargeInActiveRef` to the binary send guard — it breaks barge-in.

### Gemini Session Config
```typescript
model: "models/gemini-3.1-flash-live-preview"
responseModalities: [Modality.AUDIO]   // AUDIO only — no text output
thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }
generationConfig: { temperature: 0.7 }
realtimeInputConfig: { automaticActivityDetection: { disabled: true } }
```

`automaticActivityDetection` is disabled because the server manages activity manually via `activityStart`/`activityEnd`. Enabling it would cause double-detection and erratic behavior.

### Greeting Trigger
On `setupComplete` from Gemini, the server sends (in order, synchronously):
1. `sendRealtimeInput({ activityStart: {} })`
2. `sendRealtimeInput({ audio: { mimeType: "audio/pcm;rate=16000", data: 100ms_noise_buffer } })`
3. `sendRealtimeInput({ activityEnd: {} })`
4. Sends `{ type: "ready", userId }` to browser

The 100ms noise buffer (very low amplitude random noise, not silence) is used instead of a text prompt because `responseModalities: AUDIO` means Gemini only responds to audio input in the activity window. A text `clientContent` message cannot trigger an audio greeting in this configuration.

The browser starts a **silent keepAlive oscillator** (gain=0) in `startSession` to prevent AudioContext auto-suspension during the 1–4 second gap while Gemini generates the greeting. The oscillator is stopped on the first real audio chunk in `enqueueAiAudio`.

### `forwardAudioChunk` Guard Order (do not reorder)
```typescript
if (!geminiSession) return;          // 1. no session
if (turnInterrupted) return;         // 2. turn was interrupted
if (!inActivityWindow) return;       // 3. not in an open activity window
if (aiSpeaking) return;              // 4. Gemini is currently speaking
// forward the chunk
```

### Memory Key Allowlist
```typescript
const MEMORY_KEY_ALLOWLIST = new Set([
  "name", "nickname", "age", "city", "country", "job", "hobby", "hobbies",
  "goal", "english_goal", "native_language", "interests", "family",
  "personality", "learning_style", "favourite_topics", "level",
]);
```
Keys not in this set are silently ignored — the tool call returns `{ output: "ignored" }` without writing to the DB.

---

## 11. WebSocket Message Types

WebSocket endpoint: `ws://<host>/api/ws/gemini-live?scenario=<scenario>&token=<JWT>`

### Browser → Server

| Message | Format | When sent |
|---|---|---|
| PCM audio | Binary `ArrayBuffer` (Int16Array) | Every `onaudioprocess` frame when session active, not AI speaking |
| activityStart | `{ type: "activityStart" }` | RMS crosses SPEECH_THRESHOLD (VAD) |
| activityEnd | `{ type: "activityEnd" }` | After ≥18 silence frames AND ≥6 speech frames |
| interrupt | `{ type: "interrupt" }` | User taps Stop button or spacebar |
| bargeInStart | `{ type: "bargeInStart" }` | User presses and holds mic button during AI speech |
| bargeInEnd | `{ type: "bargeInEnd" }` | User releases mic button after barge-in |
| sensitivity | `{ type: "sensitivity", value: number }` | User adjusts mic sensitivity slider |
| pong | `{ type: "pong" }` | Response to server ping keepalive |

### Server → Browser

| Message | Format | When sent |
|---|---|---|
| ready | `{ type: "ready", userId: number }` | After Gemini `setupComplete` and greeting trigger sent |
| audio | `{ type: "audio", mimeType: string, data: string }` | Each Gemini audio chunk (base64 PCM 24kHz) |
| turnComplete | `{ type: "turnComplete" }` | Gemini signals end of its speaking turn |
| activityState | `{ type: "activityState", active: boolean }` | Mirrors the activityStart/End state to browser |
| grammar_correction | `{ type: "grammar_correction", data: { original, corrected, type } }` | When Aria calls `log_grammar_error` tool |
| correction_prompt | `{ type: "correction_prompt", original, corrected }` | (Legacy) inline correction display |
| transcript | `{ type: "transcript", text: string }` | Input transcription from Gemini |
| assessment_complete | `{ type: "assessment_complete", level: number, message: string }` | When onboarding `complete_assessment` tool fires |
| vocabulary_taught | `{ type: "vocabulary_taught", word: string }` | When `mark_vocabulary_taught` tool fires |
| vad_error | `{ type: "vad_error" }` | Server-side activity detection warning |
| error | `{ type: "error", message: string }` | Fatal session error |
| ping | `{ type: "ping" }` | Server keepalive (browser must reply with pong) |

---

## 12. Database Schema

All tables created/migrated in `db.ts` `initDb()` on server start. All migrations are additive (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`) — safe to run repeatedly.

### `users`
| Column | Type | Notes |
|---|---|---|
| id | SERIAL PK | |
| username | VARCHAR(50) UNIQUE | lowercased on insert |
| password_hash | TEXT | bcrypt, 10 rounds |
| created_at | TIMESTAMP | |
| current_streak | INT | default 0 |
| longest_streak | INT | default 0 |
| last_session_date | DATE | for streak calculation |
| initial_level | INTEGER | set after onboarding (1–10) |
| timezone | VARCHAR(50) | default 'UTC'; used for streak date calc |

### `grammar_logs`
| Column | Type | Notes |
|---|---|---|
| id | SERIAL PK | |
| session_id | VARCHAR(255) | random UUID per session |
| user_id | INTEGER FK → users | |
| original_text | TEXT | what user said |
| corrected_text | TEXT | correct version |
| mistake_type | VARCHAR(50) | e.g. "tense", "article", "preposition" |
| created_at | TIMESTAMP | |

### `user_memories`
| Column | Type | Notes |
|---|---|---|
| id | SERIAL PK | |
| user_id | INTEGER FK → users | CASCADE delete |
| key | VARCHAR(100) | lowercased/trimmed; UNIQUE per user |
| value | TEXT | |
| updated_at | TIMESTAMP | upserted on write |

Unique constraint: `(user_id, key)` — one value per key per user, upserted.

### `session_summaries`
| Column | Type | Notes |
|---|---|---|
| id | SERIAL PK | |
| user_id | INTEGER FK → users | CASCADE delete |
| summary | TEXT | AI-generated 2–3 sentence coaching summary |
| created_at | TIMESTAMP | |
| fluency_score | NUMERIC(4,1) | overall fluency score for the session |
| pace_score | NUMERIC(4,1) | pause-based sub-score |
| sentence_score | NUMERIC(4,1) | sentence-length sub-score |
| vocab_score | NUMERIC(4,1) | vocabulary richness sub-score |

### `session_logs`
| Column | Type | Notes |
|---|---|---|
| id | SERIAL PK | |
| user_id | INTEGER FK → users | CASCADE delete |
| session_id | VARCHAR(255) | UUID |
| created_at | TIMESTAMP | indexed (user_id, created_at) |

Used for streak calculation and session count.

### `vocabulary_bank`
| Column | Type | Notes |
|---|---|---|
| id | SERIAL PK | |
| word | VARCHAR(100) UNIQUE | |
| definition | TEXT | |
| example_sentence | TEXT | |
| category | VARCHAR(50) | "professional", "interview", "casual" |
| difficulty | VARCHAR(20) | "beginner", "intermediate", "advanced" |

Seeded with 50 words on `initDb()`. `ON CONFLICT DO NOTHING` — safe to re-run.

### `user_vocabulary`
| Column | Type | Notes |
|---|---|---|
| id | SERIAL PK | |
| user_id | INTEGER FK → users | CASCADE delete |
| word | VARCHAR(100) | |
| taught_at | TIMESTAMP | |

Unique constraint: `(user_id, word)`. Tracks which vocabulary words have been taught to each user.

---

## 13. Known Issues and Deliberate Limitations

- **Single file frontend**: `App.tsx` is ~1800 lines. This is intentional — the session state is deeply interconnected (audio refs, WS ref, VAD closure vars) and splitting it would require complex prop-drilling or context. Do not refactor it without a clear plan.
- **ScriptProcessorNode deprecated**: The Web Audio spec deprecated `ScriptProcessorNode` in favour of `AudioWorklet`. This project uses `ScriptProcessorNode` because it works reliably without additional build tooling. Do not migrate to AudioWorklet without extensive testing — timing differences can break VAD.
- **No reconnect logic**: If the WebSocket drops mid-session, the user must restart manually. This is a known limitation, not a bug to silently paper over.
- **Session summaries are not deduplicated**: Multiple short sessions in quick succession can generate similar summaries. The system prompt injection uses the 3 most recent; older ones are retained in DB.
- **Fluency score is heuristic**: The pace/sentence/vocab signals are rough proxies. The score is directionally correct but not clinically accurate.
- **Mobile browser mic**: On some mobile browsers (especially iOS Safari), the AudioContext requires a user gesture to start. The app has a "Tap to resume audio" prompt fallback with a chunk queue to handle this.

---

## 14. How to Run Locally

```bash
# 1. Install dependencies
pnpm install

# 2. Set environment variables
# Create a .env file or set in your shell:
#   DATABASE_URL=postgresql://...
#   GEMINI_API_KEY=your_key_here
#   JWT_SECRET=your_secret_here

# 3. Start the API server (port from $PORT, default via Replit workflow)
pnpm --filter @workspace/api-server run dev

# 4. Start the frontend (in a separate terminal)
pnpm --filter @workspace/english-tutor run dev

# 5. Open browser at the Vite dev server URL
```

In Replit, both services are managed by the configured workflows and start automatically.

---

## 15. Non-Obvious Architectural Decisions

### Why is `automaticActivityDetection` disabled?

Gemini Live has built-in VAD, but it's tuned for direct browser-to-Gemini connections. Because audio travels through the server relay (browser → server → Gemini), there is latency and potential re-encoding. More importantly, the app needs to suppress activity signals during AI speech (to prevent echo feedback) and during barge-in hold (to prevent double activityStart). Manual control via `activityStart`/`activityEnd` gives the server complete authority over when Gemini "listens". Gemini's built-in VAD would conflict with this.

### Why is audio relayed through the server instead of connecting the browser directly to Gemini?

Three reasons:
1. **Security**: The Gemini API key must never be exposed to the browser. A server relay keeps it server-side.
2. **Tool calls**: Gemini's tool calls (save_user_memory, log_grammar_error, etc.) need to write to PostgreSQL. Only the server has DB access.
3. **Session orchestration**: The server manages state across the entire session (turn interruption, activity windows, greeting trigger, session close summary generation). A direct browser connection would have no place to put this logic.

### Why does barge-in send binary audio during hold but suppress VAD signals?

During barge-in hold, the user IS speaking and that audio must reach Gemini (it's the purpose of barge-in). But the client-side RMS VAD also detects this speech and would emit its own `activityStart`/`activityEnd` signals — which would conflict with the barge-in's explicit `activityStart` that the server already sent. Suppressing VAD signals during hold (`isBargeInActiveRef` blocks the JSON signal blocks but not the binary send) means Gemini gets the audio without receiving duplicate/conflicting activity boundaries.

### Why does the greeting use a noise buffer instead of a text prompt?

The Gemini session is configured with `responseModalities: [Modality.AUDIO]` — audio output only, no text. In this mode, Gemini only produces a response when it receives audio in an activity window (`activityStart` → audio → `activityEnd`). Sending a text `clientContent` message does not trigger an audio response in audio-only mode. The 100ms low-amplitude noise buffer acts as a synthetic "user turn" that opens and closes an activity window, which signals Gemini to take its turn and produce the greeting in audio.

### Why is there a keepAlive oscillator?

The Web Audio API's `AudioContext` auto-suspends when no audio nodes are actively producing output — typically after 30 seconds of silence, but some browsers are more aggressive. After `startSession` creates the context, the warm-up buffer plays for 10ms and then nothing plays for 1–4 seconds while Gemini generates the greeting. If the context suspends, `resume()` requires a user gesture in the call stack. Since the audio arrives via a WebSocket callback (no user gesture), `resume()` throws, the chunk is dropped, and the greeting is silent. A zero-gain oscillator keeps the audio graph "warm" (context stays running) without producing any audible output. It is stopped the moment the first real audio chunk arrives.

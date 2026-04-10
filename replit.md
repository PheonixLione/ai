# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Structure

```text
artifacts-monorepo/
├── artifacts/              # Deployable applications
│   ├── api-server/         # Express API server (also hosts /ws WebSocket relay)
│   ├── english-tutor/      # AI English Tutor - React+Vite frontend
│   └── mockup-sandbox/     # Design mockup sandbox
├── lib/                    # Shared libraries
│   ├── api-spec/           # OpenAPI spec + Orval codegen config
│   ├── api-client-react/   # Generated React Query hooks
│   ├── api-zod/            # Generated Zod schemas from OpenAPI
│   └── db/                 # Drizzle ORM schema + DB connection
├── scripts/                # Utility scripts (single workspace package)
│   └── src/                # Individual .ts scripts, run via `pnpm --filter @workspace/scripts run <script>`
├── pnpm-workspace.yaml     # pnpm workspace (artifacts/*, lib/*, lib/integrations/*, scripts)
├── tsconfig.base.json      # Shared TS options (composite, bundler resolution, es2022)
├── tsconfig.json           # Root TS project references
└── package.json            # Root package with hoisted devDeps
```

## AI English Tutor App

The main app is a single-page voice tutor at `artifacts/english-tutor` (served at `/`).

### Architecture
- **Frontend** (`artifacts/english-tutor`): React + Vite + Tailwind. Single page with mic capture, Web Audio API playback, real-time visualizer.
- **Backend** (`artifacts/api-server`): Express + ws. Relays audio between browser and Gemini Live API via WebSocket.

### Audio Pipeline
- Browser captures mic at 16kHz, 16-bit PCM little-endian
- Sends binary PCM chunks over WebSocket to `/ws/gemini-live`
- Backend relays to Gemini Live API (`models/gemini-2.0-flash-live-preview`)
- Gemini returns 24kHz audio, backend forwards to browser as base64 JSON
- Browser decodes and plays via Web Audio API

### Key Design Decisions
- **Manual VAD with client-side speech detection**: Gemini's automatic VAD is disabled (`automaticActivityDetection.disabled: true`). The frontend computes RMS audio volume and sends `activityStart`/`activityEnd` signals when speech onset/offset is detected (threshold: 0.015 RMS, 750ms silence for end-of-speech).
- **Greeting trigger**: After `setupComplete`, the backend sends a synthetic `activityStart` → brief noise audio → `activityEnd` to Gemini, triggering the AI greeting from the system instruction.
- **Interrupt button**: During AI speech, a red "Interrupt" button appears (or press Space on desktop). Tapping sends an `interrupt` message to stop AI audio mid-sentence.
- **Continuous audio streaming**: Browser mic audio streams continuously to Gemini. Audio is NOT gated — Gemini receives all audio regardless of UI state. Turn-taking is managed by activityStart/activityEnd signals.
- **WebSocket Routing**: `/ws` path is proxied to the API server (configured in artifact.toml).

### Environment Variables
- `GEMINI_API_KEY` (secret) — required for Gemini Live API access

## TypeScript & Composite Projects

Every package extends `tsconfig.base.json` which sets `composite: true`. The root `tsconfig.json` lists all packages as project references. This means:

- **Always typecheck from the root** — run `pnpm run typecheck` (which runs `tsc --build --emitDeclarationOnly`). This builds the full dependency graph so that cross-package imports resolve correctly. Running `tsc` inside a single package will fail if its dependencies haven't been built yet.
- **`emitDeclarationOnly`** — we only emit `.d.ts` files during typecheck; actual JS bundling is handled by esbuild/tsx/vite...etc, not `tsc`.
- **Project references** — when package A depends on package B, A's `tsconfig.json` must list B in its `references` array. `tsc --build` uses this to determine build order and skip up-to-date packages.

## Root Scripts

- `pnpm run build` — runs `typecheck` first, then recursively runs `build` in all packages that define it
- `pnpm run typecheck` — runs `tsc --build --emitDeclarationOnly` using project references

## Packages

### `artifacts/api-server` (`@workspace/api-server`)

Express 5 API server. Routes live in `src/routes/` and use `@workspace/api-zod` for request and response validation and `@workspace/db` for persistence.

- Entry: `src/index.ts` — reads `PORT`, creates http.Server, attaches Gemini Live WebSocket relay
- App setup: `src/app.ts` — mounts CORS, JSON/urlencoded parsing, routes at `/api`
- Routes: `src/routes/index.ts` mounts sub-routers; `src/routes/health.ts` exposes `GET /health`
- Gemini relay: `src/gemini-live.ts` — WebSocket server at `/ws/gemini-live`
- Depends on: `@workspace/db`, `@workspace/api-zod`, `ws`
- `pnpm --filter @workspace/api-server run dev` — run the dev server
- `pnpm --filter @workspace/api-server run build` — production esbuild bundle

### `artifacts/english-tutor` (`@workspace/english-tutor`)

React + Vite + Tailwind single-page app for the AI English Tutor.

- Entry: `src/App.tsx` — all app logic self-contained
- Mic capture: AudioContext at 16kHz + ScriptProcessor → binary PCM → WebSocket
- Playback: base64 PCM from WS → Float32Array → AudioBuffer → AudioBufferSource
- Client-side VAD: RMS-based speech detection sends activityStart/activityEnd to backend
- Interrupt: red button (or Space key) sends interrupt message to stop AI mid-sentence
- Visualizer: pulsing circle + expanding rings driven by mic volume / AI state (only during active sessions)

### `lib/db` (`@workspace/db`)

Database layer using Drizzle ORM with PostgreSQL.

### `lib/api-spec` (`@workspace/api-spec`)

Owns the OpenAPI 3.1 spec and Orval codegen config.

Run codegen: `pnpm --filter @workspace/api-spec run codegen`

### `lib/api-zod` (`@workspace/api-zod`)

Generated Zod schemas from the OpenAPI spec.

### `lib/api-client-react` (`@workspace/api-client-react`)

Generated React Query hooks and fetch client from the OpenAPI spec.

### `scripts` (`@workspace/scripts`)

Utility scripts package.

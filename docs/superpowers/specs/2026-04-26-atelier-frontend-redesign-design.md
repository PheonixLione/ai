# Coach Aria — "Atelier" Frontend Redesign

**Status:** approved · **Date:** 2026-04-26 · **Scope:** `artifacts/english-tutor` only

## 1. Goals & non-goals

### Goals
- Replace the indigo / violet dark UI with a warm editorial **"Atelier"** palette that reads premium and human.
- Mobile-first across every screen (iPhone + Android), with proper touch targets, no horizontal scroll, keyboard-safe layouts.
- Full **light + dark mode**, system-detected, with manual toggle persisted in `localStorage`.
- Voice orb is the **hero** of the coaching session — it visibly reacts to mic RMS and AI speech.
- Animations via the **`motion`** package (the rebranded `framer-motion`; `import from "motion/react"`).

### Non-goals
- No changes to WebSocket, audio pipeline, session lifecycle, barge-in, grammar-correction protocol, memory system, or any backend.
- No refactor of `App.tsx` into many small files. We swap the visual layer in place; refs / state / handlers stay where they are. Add **new** primitive components for theme + reusable UI; keep the existing screen-render functions but rewrite their JSX.

## 2. Design tokens

### Light mode (default)

| Token | Hex | Used for |
|---|---|---|
| `--color-bone` | `#F8F4EC` | App background |
| `--color-cream` | `#FDFAF2` | Card background |
| `--color-coral` | `#E76F51` | Primary CTA, voice orb, links |
| `--color-coral-strong` | `#CC5A3D` | Pressed / hover on coral |
| `--color-spark` | `#C7D67A` | Accent — energy moments only (turn complete, streak hit, success) |
| `--color-coffee` | `#1A1614` | Primary text |
| `--color-stone` | `#7A726A` | Secondary / metadata text |
| `--color-line` | `#E5DDD0` | Borders, hairlines |

### Dark mode

| Token | Hex | Used for |
|---|---|---|
| `--color-bone` | `#0F0D0B` | App background (black coffee) |
| `--color-cream` | `#1A1614` | Card background (dark roast) |
| `--color-coral` | `#E76F51` | Same primary |
| `--color-coral-strong` | `#F08266` | Brighter for dark contrast |
| `--color-spark` | `#C7D67A` | Same accent |
| `--color-coffee` | `#F8F4EC` | Primary text (bone-ivory) |
| `--color-stone` | `#A09890` | Secondary / metadata text |
| `--color-line` | `#2B2421` | Borders, hairlines |

### Shared
| Token | Value |
|---|---|
| `--color-error` | `#C44536` (warm red, not red-blue) |
| `--color-success` | derived from `--color-spark` |
| `--color-amber` | `#E8A856` (warning banner) |
| `--font-display` | `Fraunces, Georgia, serif` |
| `--font-sans` | `"IBM Plex Sans", system-ui, sans-serif` |
| `--font-mono` | `"JetBrains Mono", ui-monospace, monospace` |
| `--radius-sm` | `0.5rem` |
| `--radius-md` | `1rem` |
| `--radius-lg` | `1.5rem` |
| `--radius-pill` | `9999px` |

### Tailwind 4 wiring (`index.css`)
- `@import "tailwindcss"`
- `@theme { --color-* … }` for all light tokens above
- `@custom-variant dark (&:where(.dark, .dark *))` so `dark:` utilities apply when `<html class="dark">`
- A `.dark { --color-* … }` override block for dark-mode token values
- Body: `bg-bone text-coffee font-sans antialiased`
- `*` selector resets default border color to `--color-line`

## 3. Type system
- **Display (Fraunces, variable):** screen titles, hero numbers, the dashboard's "Your Current Level" digit. Variable axes used: `wght 400→700`, `opsz 144`, `SOFT 50` (Fraunces' soft variant for warmth on hero numbers only).
- **Sans (IBM Plex Sans):** body, labels, buttons, navigation. 400 / 500 / 600 / 700.
- **Mono (JetBrains Mono):** numerals where alignment matters — fluency scores, RMS debug, mistake counts, dates in metadata.

## 4. Motion rules
| Surface | Motion |
|---|---|
| Page entry | Fade + 8 px slide-up, 350 ms, ease-out |
| Card stagger | 60 ms stagger, 250 ms each |
| Voice orb idle | Slow breathing scale 1.0 → 1.04 → 1.0 over 4 s |
| Voice orb listening | `scale = 1 + micVolume * 0.35` (already calculated) — no spring, just smooth interpolation |
| Voice orb AI-speaking | Continuous pulse + gentle hue shift toward spark |
| Banner (warning, error) | Fade + slide-down 220 ms, ease-out |
| Theme toggle | 220 ms color transition |
| Tab switch (dashboard) | `AnimatePresence` cross-fade, 200 ms |
| Mistake card list | `AnimatePresence` + `layout` for adds |

Reduce-motion: if `(prefers-reduced-motion: reduce)`, fall back to opacity-only transitions ≤ 150 ms; orb breathing disabled, scale-with-mic still works.

## 5. Component inventory

### New primitive files
- `src/lib/theme.tsx` — `ThemeProvider`, `useTheme()`, system detection + localStorage
- `src/components/ui/Button.tsx` — `<Button variant="primary"|"ghost"|"outline" size="sm"|"md"|"lg">`
- `src/components/ui/Card.tsx` — `<Card>`, `<CardHeader>`, `<CardBody>`
- `src/components/ui/Input.tsx` — labelled input with floating-label states
- `src/components/ui/ThemeToggle.tsx` — sun/moon icon button, animated swap
- `src/components/ui/TopBanner.tsx` — extracts the existing `topBanner` JSX into one component, used by all screens
- `src/components/ui/BottomNav.tsx` — mobile bottom nav (App ↔ Dashboard ↔ Memory)
- `src/components/VoiceOrb.tsx` — the hero orb extracted from App.tsx, props `state`, `micVolume`, `size`

### Reused, restyled
- `StreakWidget.tsx`, `ActivityHeatmap.tsx`, `MilestoneToast` — same logic, new colors, mono font for numbers
- `Dashboard.tsx` — same data flow, redesigned cards
- `App.tsx` — same hooks/handlers, screens rewritten

## 6. Screen layouts

All layouts: 16 px gutters at < 640 px, 24 px at ≥ 640 px, 32 px at ≥ 1024 px. Max content width 480 px on mobile, 640 px on tablet, 720 px on dashboard.

### 6.1 Auth (Login / Signup)
**Mobile:** single column, centered, max-width 360 px. Top: small Coach Aria mark (Fraunces wordmark, no logo image). 32 px gap, then card with tab toggle (Log In / Sign Up), inputs, primary CTA. Below card: footer link to opposite mode.

**Desktop:** same column, vertically centered. Background: cream surface with a single decorative coral arc (SVG, 12% opacity) bottom-right.

### 6.2 Onboarding — Welcome
Hero: small "Meet your coach" eyebrow in stone, Fraunces "Coach Aria" headline 48/56, italic. One-line subtitle. A cream card listing the 3 questions. Single coral pill CTA "Start Assessment". Subtle log-out link.

### 6.3 Onboarding — Assessment
Center-stage voice orb (180 px on mobile, 240 px on desktop). Above orb: small label "Fluency Assessment" in stone. Below orb: status text in Fraunces serif italic ("Coach Aria is listening…"). Pulse rings render only when listening. Skip button appears after 8 s as a quiet ghost button.

### 6.4 Onboarding — Result
Big number — Fraunces 144 px on mobile, 196 px desktop, soft variant — centered. The "/10" tail in stone. Below: warm message in cream card. Below that: 10-segment level bar (filled segments coral, empty segments line). Single CTA "Start Learning".

### 6.5 Main Coaching Session — *the hero screen*
**Mobile (default):**
- Top bar (sticky, 56 px, safe-area-aware): username + theme toggle + dashboard icon + logout
- Hero zone (centered, full viewport): voice orb 200 px, status text below it, mic-level bars
- Below hero: scenario picker as a horizontal card stack OR streak chip if streak > 0 (idle state)
- Bottom area (fixed, safe-area-aware): big primary "Start Training" pill OR active-session controls (stop / hold-to-speak / end)
- Floating bottom-right: feedback FAB (corrections badge)
- Slide-up sheet on FAB: corrections list

**Desktop:**
- Two-pane: hero left (60% width), feedback rail right (40%, sticky)
- Hero pane keeps the same vertical structure
- No FAB on desktop

**Voice orb states (`<VoiceOrb state={...} micVolume={0..1} />`):**
- `idle`: solid coral with subtle inner gradient, 4 s breathing
- `connecting`: coral with rotating spark arc
- `listening`: coral with 3 expanding rings, scale tied to mic
- `ai-speaking`: coral with chartreuse spark glow + 5-bar audio waveform inside
- `error`: warm red with crossed icon

### 6.6 Dashboard — overview tab
Header row: back button (24 px stone arrow) + Fraunces title "My Progress" + theme toggle. Below: 3 stat cards in a row (mobile: 2-column + 1-wide-bottom; desktop: 3-equal). Each stat card: icon in coral pill on the left, big mono digit, stone label beneath.

Tabs row: editorial-style underline tabs (not the dark pill toggle). Active tab: coffee text + coral underline 2 px, rest: stone text.

Overview body sections (each in a cream card): Streak widget (restyled), Activity heatmap (12 weeks, coral intensity scale), Fluency level card with horizontal bar (gradient stone → coral), Skills breakdown (3 mono bars), Fluency trend chart (SVG line in coral, gradient fill), Most recent session, Top mistakes, Recent corrections.

### 6.7 Dashboard — memory tab
Two-column on desktop: "What Aria Remembers" + "Session History". Single column on mobile.
Each memory entry: small mono key chip in coral, value in serif italic, edit/delete on hover/tap. Session summaries: collapsible cards with date in mono, summary in serif body.

### 6.8 Bottom nav (mobile only)
Fixed bottom, 64 px tall + safe-area-bottom. Three items: **Home** (mic icon), **Progress** (chart), **Memory** (book). Active: coral icon + coffee label, inactive: stone icon. Hidden on auth + onboarding screens (they're full-screen flows).

## 7. Accessibility & touch
- All touch targets ≥ 44 × 44 CSS px (verified per component)
- Color contrast: cream/coffee 15.4:1 (AAA), coral on cream 4.7:1 (AA), spark on coffee in dark mode 8.1:1 (AAA)
- Focus rings: 2 px coral with 2 px offset, never just outline removal
- Voice orb has `role="status" aria-live="polite"` with `statusText` as accessible name
- All interactive elements have `aria-label` where text is icon-only
- `prefers-reduced-motion` honored (see Motion rules)

## 8. Keyboard / mobile-keyboard handling
- All `min-h-screen` containers use `min-h-[100dvh]` (dynamic viewport) so iOS Safari's keyboard doesn't push content off
- Auth form: input row uses `position: relative`, no fixed elements over the keyboard
- Session screen's bottom controls use `position: fixed` with `padding-bottom: env(safe-area-inset-bottom)` and become `position: relative` when an input is focused (rare on this screen, but covered)

## 9. File-by-file changes

| File | Change |
|---|---|
| `index.html` | Replace Inter Google-font link with Fraunces + IBM Plex Sans + JetBrains Mono. Add `<meta name="theme-color">` for both modes. |
| `index.css` | Full rewrite — `@theme` tokens, `@custom-variant dark`, base body styles, motion-respecting keyframes, font setup. |
| `main.tsx` | Wrap `<App />` in `<ThemeProvider>`. |
| `package.json` | Add `motion` dep. |
| `pnpm-lock.yaml` | Regenerated by `pnpm install`. |
| `src/lib/theme.tsx` | NEW: provider + hook + system detection + storage |
| `src/components/ui/*` | NEW primitives |
| `src/components/VoiceOrb.tsx` | NEW |
| `src/components/StreakWidget.tsx` | Restyled |
| `src/components/ActivityHeatmap.tsx` | Restyled |
| `src/Dashboard.tsx` | Visuals rewritten; data fetching + state untouched |
| `src/App.tsx` | All JSX in render branches rewritten to use new tokens + primitives + `motion`; **all hooks/refs/handlers/state/effects unchanged**. |

## 10. Verification before deploy
1. `pnpm typecheck` clean
2. Vite dev build renders all 5 screens without console errors
3. Toggle dark mode — every screen still legible, no white flashes
4. Resize to 320 px width — no horizontal scroll on any screen
5. iOS Safari simulator: keyboard opens on auth → form not clipped
6. With session active: orb scales with mic, AI speaking shows spark glow
7. Build output ≤ existing build size + 60 KB (motion adds ~30 KB gzipped)
8. Production deploy `aria-frontend` succeeds, `/` returns 200

## 11. Out of scope (deferred)
- Custom WebGL or Lottie for the orb — CSS gradients + motion are sufficient
- Onboarding tour / tooltips — current screens already explain themselves
- Per-component visual regression tests — manual QA on devices is enough for v1
- Dark-mode auto-switch with sunrise/sunset — system preference is fine

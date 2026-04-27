# Google OAuth Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add "Continue with Google" OAuth login to Coach Aria, supporting new account creation and linking to existing email-matched accounts.

**Architecture:** Frontend uses Google Identity Services (GIS) to get a signed ID token from Google; the backend verifies it with `google-auth-library`, then issues a Coach Aria JWT identical to the regular login flow. DB gains `google_id` and `avatar_url` columns; `username` column widens to VARCHAR(255).

**Tech Stack:** `google-auth-library` (backend token verification), Google Identity Services JS (`accounts.google.com/gsi/client`), existing Express/JWT/bcrypt/pg patterns.

---

## Files

| Action | Path | Responsibility |
|--------|------|----------------|
| Modify | `artifacts/api-server/package.json` | Add `google-auth-library` dependency |
| Modify | `artifacts/api-server/src/db.ts` | Widen username; add google_id, avatar_url |
| **Create** | `artifacts/api-server/src/routes/google-auth.ts` | `POST /auth/google` handler |
| Modify | `artifacts/api-server/src/routes/index.ts` | Register google-auth router under `/auth` |
| Modify | `artifacts/english-tutor/Dockerfile` | Add `VITE_GOOGLE_CLIENT_ID` build arg |
| Modify | `artifacts/english-tutor/index.html` | Add GIS `<script>` tag |
| Modify | `artifacts/english-tutor/src/App.tsx` | `window.google` type + Google button in AuthScreen |

---

## Task 1: Install google-auth-library

**Files:**
- Modify: `artifacts/api-server/package.json`

- [ ] Add `"google-auth-library": "^9.15.1"` to the `"dependencies"` object in `artifacts/api-server/package.json`

- [ ] Run install from workspace root

```bash
pnpm install
```

Expected: pnpm-lock.yaml updated, no errors.

- [ ] Commit

```bash
git add artifacts/api-server/package.json pnpm-lock.yaml
git commit -m "deps(api-server): add google-auth-library"
```

---

## Task 2: DB migration — widen username + add OAuth columns

**Files:**
- Modify: `artifacts/api-server/src/db.ts` (before `logger.info("DB tables ready")` at line 175)

- [ ] Insert two migration queries before `logger.info("DB tables ready")`:

```typescript
  await pool.query(`
    ALTER TABLE users
    ALTER COLUMN username TYPE VARCHAR(255)
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS google_id VARCHAR(255) UNIQUE,
    ADD COLUMN IF NOT EXISTS avatar_url TEXT
  `);
```

- [ ] Commit

```bash
git add artifacts/api-server/src/db.ts
git commit -m "db: widen username to VARCHAR(255), add google_id and avatar_url"
```

---

## Task 3: Create POST /auth/google route

**Files:**
- Create: `artifacts/api-server/src/routes/google-auth.ts`

- [ ] Create `artifacts/api-server/src/routes/google-auth.ts`:

```typescript
import { Router } from "express";
import { OAuth2Client } from "google-auth-library";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";
import { signJwt } from "../lib/jwt-utils";
import { rateLimit } from "../lib/security";

const router = Router();

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const client = new OAuth2Client(GOOGLE_CLIENT_ID);

const googleLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });

router.post("/google", googleLimiter, async (req, res) => {
  const { token } = req.body as { token?: string };

  if (!token) {
    res.status(400).json({ error: "token is required" });
    return;
  }

  if (!GOOGLE_CLIENT_ID) {
    logger.error("GOOGLE_CLIENT_ID env var not set");
    res.status(500).json({ error: "OAuth not configured" });
    return;
  }

  try {
    const ticket = await client.verifyIdToken({
      idToken: token,
      audience: GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();
    if (!payload) {
      res.status(401).json({ error: "Invalid Google token" });
      return;
    }

    const { sub: googleId, email, picture } = payload;

    if (!email) {
      res.status(400).json({ error: "Google account has no email" });
      return;
    }

    const emailLower = email.toLowerCase();

    // Find by google_id first, then fall back to matching email as username
    const existing = await pool.query<{ id: number; username: string }>(
      `SELECT id, username FROM users WHERE google_id = $1 OR username = $2 LIMIT 1`,
      [googleId, emailLower]
    );

    if (existing.rows.length > 0) {
      const { id: userId, username } = existing.rows[0];
      // Back-fill google_id/avatar_url if user previously signed up via email
      await pool.query(
        `UPDATE users SET google_id = $1, avatar_url = $2 WHERE id = $3 AND google_id IS NULL`,
        [googleId, picture ?? null, userId]
      );
      const jwtToken = signJwt({ userId, username });
      logger.info({ userId, username }, "Google OAuth login");
      res.json({ token: jwtToken, username });
      return;
    }

    // New user — random password makes the account Google-only
    const randomPassword = crypto.randomBytes(32).toString("hex");
    const passwordHash = await bcrypt.hash(randomPassword, 12);

    const result = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, google_id, avatar_url)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [emailLower, passwordHash, googleId, picture ?? null]
    );

    const userId = result.rows[0].id;
    const jwtToken = signJwt({ userId, username: emailLower });
    logger.info({ userId, username: emailLower }, "Google OAuth signup");
    res.status(201).json({ token: jwtToken, username: emailLower });
  } catch (err) {
    logger.error({ err }, "Google OAuth error");
    res.status(401).json({ error: "Google authentication failed" });
  }
});

export default router;
```

- [ ] Commit

```bash
git add artifacts/api-server/src/routes/google-auth.ts
git commit -m "feat(api): POST /api/auth/google — verify Google ID token, find or create user"
```

---

## Task 4: Register google-auth router

**Files:**
- Modify: `artifacts/api-server/src/routes/index.ts`

- [ ] Replace the entire file:

```typescript
import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import googleAuthRouter from "./google-auth";
import dashboardRouter from "./dashboard";
import sessionsRouter from "./sessions";
import onboardingRouter from "./onboarding";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use("/auth", googleAuthRouter);
router.use(dashboardRouter);
router.use(sessionsRouter);
router.use(onboardingRouter);

export default router;
```

- [ ] Typecheck

```bash
pnpm --filter @workspace/api-server typecheck
```

Expected: no errors.

- [ ] Commit

```bash
git add artifacts/api-server/src/routes/index.ts
git commit -m "feat(api): mount Google OAuth router at /api/auth"
```

---

## Task 5: Add VITE_GOOGLE_CLIENT_ID to frontend Dockerfile

**Files:**
- Modify: `artifacts/english-tutor/Dockerfile`

- [ ] After the existing `ARG VITE_API_URL` / `ENV VITE_API_URL=$VITE_API_URL` block, add:

```dockerfile
ARG VITE_GOOGLE_CLIENT_ID
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID
```

The section should look like:

```dockerfile
# VITE_API_URL is baked into the JS bundle at build time
ARG VITE_API_URL
ENV VITE_API_URL=$VITE_API_URL

ARG VITE_GOOGLE_CLIENT_ID
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID
```

- [ ] Commit

```bash
git add artifacts/english-tutor/Dockerfile
git commit -m "build(frontend): add VITE_GOOGLE_CLIENT_ID build arg"
```

---

## Task 6: Add GIS script tag to index.html

**Files:**
- Modify: `artifacts/english-tutor/index.html`

- [ ] Add before the closing `</head>`:

```html
    <script src="https://accounts.google.com/gsi/client" async></script>
  </head>
```

- [ ] Commit

```bash
git add artifacts/english-tutor/index.html
git commit -m "feat(frontend): load Google Identity Services library"
```

---

## Task 7: Add Google button to AuthScreen

**Files:**
- Modify: `artifacts/english-tutor/src/App.tsx`

- [ ] Add `window.google` global type declaration after the import block (before the `type SessionState` line):

```typescript
declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential: string }) => void;
          }) => void;
          prompt: () => void;
        };
      };
    };
  }
}
```

- [ ] Add `GOOGLE_CLIENT_ID` constant after the `API_ORIGIN` / `getApiBase` block:

```typescript
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;
```

- [ ] Inside `AuthScreen`, add `googleLoading` state and a ref after the existing state declarations (after `const [loading, setLoading] = useState(false);`):

```typescript
  const [googleLoading, setGoogleLoading] = useState(false);
  const googleCallbackRef = useRef<((r: { credential: string }) => void) | null>(null);
```

- [ ] Add the GIS credential handler, initializer effect, and click handler inside `AuthScreen`, between `handleSubmit` and the `return` statement:

```typescript
  // Reassign every render so the GIS callback always holds current state
  googleCallbackRef.current = async (response: { credential: string }) => {
    setGoogleLoading(true);
    setError("");
    try {
      const res = await fetch(`${getApiBase()}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: response.credential }),
      });
      const data = (await res.json()) as { token?: string; username?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Google sign-in failed");
      } else if (data.token && data.username) {
        localStorage.setItem("auth_token", data.token);
        localStorage.setItem("auth_username", data.username);
        onAuth(data.token, data.username);
      }
    } catch {
      setError("Network error — please try again");
    } finally {
      setGoogleLoading(false);
    }
  };

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return;
    const init = () => {
      if (!window.google) return;
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: (r) => googleCallbackRef.current?.(r),
      });
    };
    if (window.google) {
      init();
    } else {
      const script = document.querySelector<HTMLScriptElement>('script[src*="gsi/client"]');
      script?.addEventListener("load", init, { once: true });
    }
  }, []);

  const handleGoogleClick = () => {
    if (!window.google || !GOOGLE_CLIENT_ID) return;
    window.google.accounts.id.prompt();
  };
```

- [ ] Add the "or" divider and Google button inside the Card, between `</form>` and `</Card>`:

```tsx
            {GOOGLE_CLIENT_ID && (
              <>
                <div className="flex items-center gap-3 my-5">
                  <div className="flex-1 h-px bg-line" />
                  <span className="text-xs text-stone font-mono uppercase tracking-wider">or</span>
                  <div className="flex-1 h-px bg-line" />
                </div>

                <button
                  type="button"
                  onClick={handleGoogleClick}
                  disabled={googleLoading}
                  className="w-full flex items-center justify-center gap-3 px-4 py-3 rounded-[var(--radius-md)] border border-line bg-bone dark:bg-roast text-coffee text-sm font-semibold transition-colors hover:bg-line/40 disabled:opacity-50 disabled:cursor-not-allowed min-h-[44px]"
                >
                  <svg viewBox="0 0 24 24" className="w-5 h-5 flex-shrink-0" aria-hidden>
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/>
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                  </svg>
                  {googleLoading ? "Signing in…" : "Continue with Google"}
                </button>
              </>
            )}
```

- [ ] Typecheck

```bash
pnpm --filter @workspace/english-tutor typecheck
```

Expected: no errors.

- [ ] Commit

```bash
git add artifacts/english-tutor/src/App.tsx
git commit -m "feat(frontend): add Google OAuth button to AuthScreen"
```

---

## Task 8: Deploy backend

- [ ] Build API server Docker image

```bash
docker build -f artifacts/api-server/Dockerfile \
  -t us-central1-docker.pkg.dev/ai-english-tutor-494506/aria-repo/api-server:latest .
```

Expected: build completes successfully.

- [ ] Push

```bash
docker push us-central1-docker.pkg.dev/ai-english-tutor-494506/aria-repo/api-server:latest
```

Expected: `latest: digest: sha256:...`

- [ ] Deploy to Cloud Run with all secrets

```bash
gcloud run deploy aria-api \
  --image=us-central1-docker.pkg.dev/ai-english-tutor-494506/aria-repo/api-server:latest \
  --region=us-central1 \
  --platform=managed \
  --allow-unauthenticated \
  --port=3000 \
  --min-instances=1 \
  --timeout=3600 \
  --session-affinity \
  --set-secrets=GEMINI_API_KEY=GEMINI_API_KEY:latest \
  --set-secrets=DATABASE_URL=DATABASE_URL:latest \
  --set-secrets=JWT_SECRET=JWT_SECRET:latest \
  --set-secrets=GOOGLE_CLIENT_ID=GOOGLE_CLIENT_ID:latest \
  --set-secrets=GOOGLE_CLIENT_SECRET=GOOGLE_CLIENT_SECRET:latest \
  --memory=512Mi \
  --cpu=1
```

Expected: `Service [aria-api] revision [...] has been deployed and is serving 100 percent of traffic.`

---

## Task 9: Deploy frontend

- [ ] Build frontend Docker image with both build args

```bash
docker build -f artifacts/english-tutor/Dockerfile \
  --build-arg VITE_API_URL=https://aria-api-1070326192395.us-central1.run.app \
  --build-arg VITE_GOOGLE_CLIENT_ID=1070326192395-qtuajrvvp84ajmc3ilaun2ffpftmnd7p.apps.googleusercontent.com \
  -t us-central1-docker.pkg.dev/ai-english-tutor-494506/aria-repo/frontend:latest .
```

Expected: vite build succeeds.

- [ ] Push

```bash
docker push us-central1-docker.pkg.dev/ai-english-tutor-494506/aria-repo/frontend:latest
```

Expected: `latest: digest: sha256:...`

- [ ] Deploy to Cloud Run

```bash
gcloud run deploy aria-frontend \
  --image=us-central1-docker.pkg.dev/ai-english-tutor-494506/aria-repo/frontend:latest \
  --region=us-central1
```

Expected: `Service [aria-frontend] revision [...] has been deployed and is serving 100 percent of traffic.`

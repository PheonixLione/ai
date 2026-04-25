# VAD Fresh-Deployment Runbook

## Purpose

Verify that the Silero VAD model is correctly downloaded and validated during a
**cold start** — i.e. when no cached model file exists on disk. This replicates
what happens on the very first boot of a new deployment.

## Automated unit tests

The quickest way to confirm the behaviour is to run the dedicated test suite:

```bash
pnpm --filter @workspace/api-server test:vad
```

What the tests cover:

| Test | What it checks |
|------|----------------|
| `ensureVadModel — downloads model when file is absent` | Model is fetched from GitHub and written to disk (>1 MB) |
| `ensureVadModel — skips download when file already exists` | Re-running on a warm cache is a no-op (mtime unchanged) |
| `loadAndVerifyVadSession — returns active session from existing model` | ONNX session loads, I/O contract matches, self-test passes |
| `loadAndVerifyVadSession — full cold-start: download + load + self-test` | End-to-end cold-start path succeeds |
| `loadAndVerifyVadSession — returns null for a corrupt/empty model file` | Corrupt model disables VAD gracefully instead of crashing |

Each test that removes the model file automatically restores (or deletes the
downloaded copy) in a `finally` block, so the workspace is always left clean.

## Manual end-to-end test (simulating a real deployment)

If you need to test against the running server rather than in isolation:

```bash
# 1. Navigate to the api-server package
cd artifacts/api-server

# 2. Temporarily move the model file out of the way
mv silero_vad.onnx silero_vad.onnx.bak

# 3. Build and start the server normally
pnpm dev 2>&1 | tee /tmp/vad-start.log

# 4. In another terminal, look for the download and activation messages
grep -E "downloading|downloaded|self-test passed|VAD active|VAD disabled" /tmp/vad-start.log

# 5. Restore the model file (the server will also have re-downloaded it)
mv silero_vad.onnx.bak silero_vad.onnx 2>/dev/null || true
```

### Expected log lines on a successful cold start

```
WARN  Silero VAD model not found — downloading from GitHub (this is a one-time download of ~2 MB)
INFO  Silero VAD model downloaded and saved successfully  {"bytes":2327524}
INFO  Silero VAD model loaded — verifying I/O contract
INFO  Silero VAD startup self-test passed — VAD active  {"testConfidence":...}
```

### Failure indicators

If you see either of these, VAD has been disabled and all audio is forwarded to
Gemini without filtering:

```
ERROR Silero VAD I/O contract mismatch — VAD disabled ...
WARN  Failed to load or verify Silero VAD model — VAD disabled ...
```

## CI and offline environments

The two download tests (`downloads model when file is absent` and
`full cold-start`) make a live HTTPS request to `raw.githubusercontent.com`.

**Implications for CI:**

- Runs with outbound network access will succeed (the model is ~2.3 MB).
- Air-gapped or network-restricted runners will fail those two tests.
  To skip them in restricted environments, pre-seed the model file before running:
  ```bash
  # Pre-seed the model so the download tests are never triggered
  ls artifacts/api-server/silero_vad.onnx 2>/dev/null || \
    curl -fsSL https://github.com/snakers4/silero-vad/raw/v5.1.2/src/silero_vad/data/silero_vad.onnx \
         -o artifacts/api-server/silero_vad.onnx
  pnpm --filter @workspace/api-server test:vad
  ```
- Consider scheduling `test:vad` as a nightly or pre-release job rather than
  on every PR commit if network latency is a concern.

## Key constants

| Item | Value |
|------|-------|
| Model file path | `artifacts/api-server/silero_vad.onnx` |
| Model source URL | `https://github.com/snakers4/silero-vad/raw/v5.1.2/src/silero_vad/data/silero_vad.onnx` |
| Model size | ~2.3 MB |
| Bootstrap module | `artifacts/api-server/src/vad-bootstrap.ts` |
| Test file | `artifacts/api-server/test/vad-startup.test.ts` |

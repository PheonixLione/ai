/**
 * VAD startup integration test
 *
 * Verifies that the Silero VAD model is correctly downloaded on first boot and
 * that the ONNX session loads, validates its I/O contract, and passes the
 * self-test — exactly as it does during a real server cold-start.
 *
 * Run with:
 *   pnpm --filter @workspace/api-server test:vad
 *
 * The test temporarily renames the model file to simulate a fresh deployment
 * (no pre-cached model on disk). The original file is always restored, even
 * when an assertion fails.
 */

import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, renameSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// --------------------------------------------------------------------------
// Resolve paths relative to THIS file (test/ lives next to src/ and the
// onnx model at the package root).
// --------------------------------------------------------------------------
const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = join(__dirname, "..");
const MODEL_PATH   = join(PACKAGE_ROOT, "silero_vad.onnx");
const MODEL_BACKUP = join(PACKAGE_ROOT, "silero_vad.onnx.bak");

// --------------------------------------------------------------------------
// Import the module under test.
// vad-bootstrap.ts is compiled alongside src/ — use a relative path from test/
// --------------------------------------------------------------------------
// We use a dynamic import so the path is resolved at runtime (avoids issues
// when the working directory differs).
const { ensureVadModel, loadAndVerifyVadSession } = await import(
  join(PACKAGE_ROOT, "src/vad-bootstrap.ts")
);

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------
function backupModel() {
  if (existsSync(MODEL_PATH)) {
    renameSync(MODEL_PATH, MODEL_BACKUP);
  }
}

function restoreModel() {
  if (existsSync(MODEL_BACKUP)) {
    renameSync(MODEL_BACKUP, MODEL_PATH);
  }
}

async function deleteDownloadedModel() {
  if (existsSync(MODEL_PATH)) {
    await unlink(MODEL_PATH);
  }
}

// --------------------------------------------------------------------------
// Tests
// --------------------------------------------------------------------------

await test("ensureVadModel — downloads model when file is absent", async () => {
  backupModel();
  try {
    assert.equal(existsSync(MODEL_PATH), false, "Pre-condition: model must not exist before test");

    await ensureVadModel(MODEL_PATH);

    assert.equal(existsSync(MODEL_PATH), true, "Model file must exist after ensureVadModel()");

    const { statSync } = await import("node:fs");
    const { size } = statSync(MODEL_PATH);
    assert.ok(size > 1_000_000, `Expected model size > 1 MB, got ${size} bytes`);
  } finally {
    await deleteDownloadedModel();
    restoreModel();
  }
});

await test("ensureVadModel — skips download when file already exists", async () => {
  assert.equal(existsSync(MODEL_PATH), true, "Pre-condition: model must already exist");

  const { statSync } = await import("node:fs");
  const beforeMtime = statSync(MODEL_PATH).mtimeMs;

  await ensureVadModel(MODEL_PATH);

  const afterMtime = statSync(MODEL_PATH).mtimeMs;
  assert.equal(beforeMtime, afterMtime, "File must not be re-written when it already exists");
});

await test("loadAndVerifyVadSession — returns active session from existing model", async () => {
  assert.equal(existsSync(MODEL_PATH), true, "Pre-condition: model must exist");

  const session = await loadAndVerifyVadSession(MODEL_PATH);

  assert.notEqual(session, null, "loadAndVerifyVadSession must return a non-null session");
  assert.ok(
    session.inputNames.includes("input"),
    `Expected 'input' in inputNames, got: ${session.inputNames}`,
  );
  assert.ok(
    session.outputNames.includes("output"),
    `Expected 'output' in outputNames, got: ${session.outputNames}`,
  );
});

await test("loadAndVerifyVadSession — full cold-start: download + load + self-test", async () => {
  backupModel();
  try {
    assert.equal(existsSync(MODEL_PATH), false, "Pre-condition: model must not exist before test");

    const session = await loadAndVerifyVadSession(MODEL_PATH);

    assert.equal(existsSync(MODEL_PATH), true, "Model file must be present after cold-start");
    assert.notEqual(session, null, "Session must be active after successful cold-start");

    const { statSync } = await import("node:fs");
    const { size } = statSync(MODEL_PATH);
    assert.ok(size > 1_000_000, `Downloaded model size should be > 1 MB, got ${size} bytes`);
  } finally {
    await deleteDownloadedModel();
    restoreModel();
  }
});

await test("loadAndVerifyVadSession — returns null for a corrupt/empty model file", async () => {
  const CORRUPT_PATH = join(PACKAGE_ROOT, "silero_vad_corrupt.onnx");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(CORRUPT_PATH, Buffer.from("not-a-valid-onnx-model"));
  try {
    const session = await loadAndVerifyVadSession(CORRUPT_PATH);
    assert.equal(session, null, "Must return null (VAD disabled) for a corrupt model");
  } finally {
    await unlink(CORRUPT_PATH);
  }
});

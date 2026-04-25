import { existsSync } from "fs";
import { writeFile } from "fs/promises";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import ort from "onnxruntime-node";
import { logger } from "./lib/logger";

export const VAD_MODEL_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "silero_vad.onnx");

export const VAD_MODEL_URL =
  "https://github.com/snakers4/silero-vad/raw/v5.1.2/src/silero_vad/data/silero_vad.onnx";

export const EXPECTED_VAD_INPUTS = ["input", "state", "sr"];
export const EXPECTED_VAD_OUTPUTS = ["output", "stateN"];

/**
 * Ensures the Silero VAD ONNX model file exists at `dest`.
 * If missing, downloads it from the official GitHub source and writes it to disk.
 * Throws on download or write failure so the caller can disable VAD gracefully.
 */
export async function ensureVadModel(dest: string): Promise<void> {
  if (existsSync(dest)) return;

  logger.warn(
    { dest, url: VAD_MODEL_URL },
    "Silero VAD model not found — downloading from GitHub (this is a one-time download of ~2 MB)",
  );

  const response = await fetch(VAD_MODEL_URL);
  if (!response.ok) {
    throw new Error(`VAD model download failed: HTTP ${response.status} ${response.statusText}`);
  }

  const buffer = await response.arrayBuffer();
  await writeFile(dest, Buffer.from(buffer));
  logger.info({ dest, bytes: buffer.byteLength }, "Silero VAD model downloaded and saved successfully");
}

/**
 * Loads the Silero VAD ONNX session, validates its I/O contract, and runs a
 * one-shot self-test with a silent audio chunk.
 *
 * Returns the active `InferenceSession` on success, or `null` if anything
 * fails (VAD is disabled gracefully in that case).
 */
export async function loadAndVerifyVadSession(modelPath: string): Promise<ort.InferenceSession | null> {
  try {
    await ensureVadModel(modelPath);

    const sess = await ort.InferenceSession.create(modelPath);

    logger.info(
      { modelPath, inputNames: sess.inputNames, outputNames: sess.outputNames },
      "Silero VAD model loaded — verifying I/O contract",
    );

    const missingInputs = EXPECTED_VAD_INPUTS.filter((n) => !sess.inputNames.includes(n));
    const missingOutputs = EXPECTED_VAD_OUTPUTS.filter((n) => !sess.outputNames.includes(n));
    if (missingInputs.length > 0 || missingOutputs.length > 0) {
      logger.error(
        { missingInputs, missingOutputs, inputNames: sess.inputNames, outputNames: sess.outputNames },
        "Silero VAD I/O contract mismatch — VAD disabled, all audio will be forwarded to Gemini",
      );
      return null;
    }

    const dummyInput = new ort.Tensor("float32", new Float32Array(512), [1, 512]);
    const dummyState = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
    const dummySr = new ort.Tensor("int64", BigInt64Array.from([BigInt(16000)]), [1]);
    const testResult = await sess.run({ input: dummyInput, state: dummyState, sr: dummySr });
    const testConf = (testResult["output"].data as Float32Array)[0];
    logger.info(
      { testConfidence: testConf, stateNDims: testResult["stateN"].dims },
      "Silero VAD startup self-test passed — VAD active",
    );

    return sess;
  } catch (err) {
    logger.warn(
      { err, modelPath },
      "Failed to load or verify Silero VAD model — VAD disabled, all audio will be forwarded to Gemini",
    );
    return null;
  }
}

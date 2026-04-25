/**
 * VAD ring-buffer windowing logic extracted from forwardAudioChunk.
 *
 * Keeping this as a pure-ish async function (no WebSocket, no logger) makes it
 * straightforward to unit-test: callers supply a mocked vadSession and an
 * ort-compatible Tensor factory so that no real ONNX binary is needed.
 */

export const VAD_WINDOW = 512;
export const VAD_THRESHOLD = 0.15;

// ---------------------------------------------------------------------------
// Minimal structural interfaces so the module doesn't depend on the real
// onnxruntime-node at import time — tests can supply lightweight fakes.
// ---------------------------------------------------------------------------

export interface TensorLike {
  data: Float32Array | BigInt64Array;
}

export interface OrtLike {
  Tensor: new (
    type: string,
    data: Float32Array | BigInt64Array,
    dims: number[]
  ) => TensorLike;
}

export interface VadSessionLike {
  run(feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>>;
}

// ---------------------------------------------------------------------------
// Per-connection mutable state — callers create one instance per WebSocket
// connection and pass it into processVadChunk on every audio chunk.
// ---------------------------------------------------------------------------

export interface VadChunkState {
  vadRingBuf: Float32Array;
  vadRingLen: number;
  vadState: Float32Array;
  vadPendingRaw: Buffer[];
}

export function createVadChunkState(): VadChunkState {
  return {
    vadRingBuf: new Float32Array(VAD_WINDOW * 4),
    vadRingLen: 0,
    vadState: new Float32Array(2 * 1 * 128).fill(0),
    vadPendingRaw: [],
  };
}

// ---------------------------------------------------------------------------
// Action returned by processVadChunk
// ---------------------------------------------------------------------------

export type VadAction =
  | { kind: "buffering" }               // < 512 samples accumulated — keep waiting
  | { kind: "discard" }                 // all windows non-speech — pending queue cleared
  | { kind: "flush"; chunks: Buffer[] } // speech confirmed — caller should send these chunks

// ---------------------------------------------------------------------------
// Core logic
// ---------------------------------------------------------------------------

/**
 * Process one incoming PCM chunk (Int16 LE) through the VAD ring buffer.
 *
 * Mutates `state` in-place (ring buffer, LSTM state, pending queue).
 * Throws if `vadSession.run` throws — the caller is responsible for the
 * error-fallback path (flushing pending audio so speech is never silently lost).
 *
 * @param onWindowResult  Optional callback invoked for every 512-sample window
 *   evaluated. Receives the raw Silero confidence score, the threshold it was
 *   compared against, and whether the window was classified as speech.
 *   Intended for debug logging in the caller — keeps this module logger-free.
 */
export async function processVadChunk(
  raw: Buffer,
  state: VadChunkState,
  vadSession: VadSessionLike,
  ortLib: OrtLike,
  onWindowResult?: (confidence: number, threshold: number, isSpeech: boolean) => void
): Promise<VadAction> {
  state.vadPendingRaw.push(raw);

  const numSamples = Math.floor(raw.length / 2); // 2 bytes per Int16 sample
  if (numSamples === 0) {
    return { kind: "buffering" };
  }

  // Grow ring buffer if needed (unusually large chunk)
  if (state.vadRingLen + numSamples > state.vadRingBuf.length) {
    const bigger = new Float32Array(state.vadRingLen + numSamples + VAD_WINDOW);
    bigger.set(state.vadRingBuf.subarray(0, state.vadRingLen));
    state.vadRingBuf = bigger;
  }

  // Convert Int16 LE → Float32 normalised to [-1, 1] and append to ring buffer
  for (let i = 0; i < numSamples; i++) {
    state.vadRingBuf[state.vadRingLen + i] = raw.readInt16LE(i * 2) / 32768.0;
  }
  state.vadRingLen += numSamples;

  // Process complete 512-sample windows
  let chunkHasSpeech = false;
  let windowsProcessed = 0;

  while (state.vadRingLen >= VAD_WINDOW) {
    const window = state.vadRingBuf.slice(0, VAD_WINDOW);

    const inputTensor = new ortLib.Tensor("float32", window, [1, VAD_WINDOW]);
    const stateTensor = new ortLib.Tensor("float32", state.vadState, [2, 1, 128]);
    const srTensor = new ortLib.Tensor(
      "int64",
      BigInt64Array.from([BigInt(16000)]),
      [1]
    );

    // eslint-disable-next-line no-await-in-loop
    const results = await vadSession.run({
      input: inputTensor,
      state: stateTensor,
      sr: srTensor,
    });

    // Update LSTM state; slide ring buffer forward by one window
    state.vadState = results["stateN"].data as Float32Array;
    state.vadRingBuf.copyWithin(0, VAD_WINDOW, state.vadRingLen);
    state.vadRingLen -= VAD_WINDOW;
    windowsProcessed++;

    const confidence = (results["output"].data as Float32Array)[0];
    const isSpeech = confidence >= VAD_THRESHOLD;
    if (isSpeech) {
      chunkHasSpeech = true;
    }
    onWindowResult?.(confidence, VAD_THRESHOLD, isSpeech);
  }

  if (windowsProcessed === 0) {
    // Not enough samples for even one window — keep buffering
    return { kind: "buffering" };
  }

  if (!chunkHasSpeech) {
    state.vadPendingRaw = [];
    return { kind: "discard" };
  }

  // Speech confirmed — hand the chunks back to the caller; clear the queue
  const chunks = state.vadPendingRaw.slice();
  state.vadPendingRaw = [];
  return { kind: "flush", chunks };
}

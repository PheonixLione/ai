/**
 * Unit tests for the VAD ring-buffer windowing logic in vad-chunk.ts.
 *
 * These tests use a minimal fake VAD session so no real ONNX binary is needed.
 * They exercise every branch in processVadChunk:
 *
 *   1. Sub-512-sample chunks → "buffering" (no window scored yet)
 *   2. Partial accumulation across calls → buffering until 512 samples arrive,
 *      then processed correctly
 *   3. Exactly-512-sample chunk → one window, speech/non-speech decision
 *   4. Over-512-sample chunks → multiple windows processed in one call
 *   5. Speech confirmed → "flush" with all pending raw chunks returned
 *   6. Non-speech only → "discard", pending queue cleared
 *   7. Re-guard after async await: stale state mid-inference is handled by caller
 *   8. Ring-buffer growth when an unusually large chunk arrives
 */

import { describe, it, expect, vi } from "vitest";
import {
  createVadChunkState,
  processVadChunk,
  VAD_WINDOW,
  VAD_THRESHOLD,
  type VadSessionLike,
  type OrtLike,
  type TensorLike,
} from "./vad-chunk.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a Buffer containing `samples` Int16 LE samples all set to `value`.
 * Each sample is 2 bytes, so the buffer length is samples * 2.
 */
function makePcmBuffer(samples: number, value = 0): Buffer {
  const buf = Buffer.alloc(samples * 2, 0);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(value, i * 2);
  }
  return buf;
}

/**
 * Create a fake OrtLike that returns trivial TensorLike objects.
 * The dims and data are stored so callers can inspect what was passed in.
 */
function makeOrt(): OrtLike {
  return {
    Tensor: class FakeTensor implements TensorLike {
      data: Float32Array | BigInt64Array;
      constructor(
        _type: string,
        data: Float32Array | BigInt64Array,
        _dims: number[]
      ) {
        this.data = data;
      }
    } as unknown as OrtLike["Tensor"],
  };
}

/**
 * Create a fake VadSessionLike that returns a fixed confidence score for every
 * inference call and tracks how many times `run` was called.
 */
function makeVadSession(confidence: number): VadSessionLike & { callCount: number } {
  const session = {
    callCount: 0,
    async run(_feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>> {
      session.callCount++;
      return {
        output: { data: new Float32Array([confidence]) },
        stateN: { data: new Float32Array(2 * 1 * 128).fill(0) },
      };
    },
  };
  return session;
}

/**
 * Create a fake session whose confidence alternates per window call.
 * `confidences[i]` is returned for the i-th `run()` call (cyclically).
 */
function makeVadSessionSeq(confidences: number[]): VadSessionLike & { callCount: number } {
  const session = {
    callCount: 0,
    async run(_feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>> {
      const c = confidences[session.callCount % confidences.length]!;
      session.callCount++;
      return {
        output: { data: new Float32Array([c]) },
        stateN: { data: new Float32Array(2 * 1 * 128).fill(0) },
      };
    },
  };
  return session;
}

// ---------------------------------------------------------------------------
// Tests: sub-512-sample chunk (pass-through buffering)
// ---------------------------------------------------------------------------

describe("sub-512-sample chunk", () => {
  it("returns 'buffering' and does not call VAD session", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.9); // high confidence — should not matter
    const ort = makeOrt();

    // 100 samples = 200 bytes, well below the 512-sample window
    const raw = makePcmBuffer(100, 1000);
    const action = await processVadChunk(raw, state, session, ort);

    expect(action.kind).toBe("buffering");
    expect(session.callCount).toBe(0);
  });

  it("stores the chunk in vadPendingRaw", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0);
    const ort = makeOrt();

    const raw = makePcmBuffer(200);
    await processVadChunk(raw, state, session, ort);

    expect(state.vadPendingRaw).toHaveLength(1);
    expect(state.vadPendingRaw[0]).toBe(raw);
  });

  it("accumulates samples in the ring buffer", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0);
    const ort = makeOrt();

    await processVadChunk(makePcmBuffer(100), state, session, ort);
    await processVadChunk(makePcmBuffer(200), state, session, ort);

    expect(state.vadRingLen).toBe(300);
  });
});

// ---------------------------------------------------------------------------
// Tests: partial accumulation across multiple calls
// ---------------------------------------------------------------------------

describe("partial chunk accumulation across calls", () => {
  it("stays 'buffering' until 512 samples arrive, then evaluates", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.8); // speech
    const ort = makeOrt();

    // Send three chunks that sum to exactly 512 samples
    const chunk1 = makePcmBuffer(200, 500); // 200 samples
    const chunk2 = makePcmBuffer(200, 500); // 200 samples
    const chunk3 = makePcmBuffer(112, 500); // 112 samples → total 512

    const r1 = await processVadChunk(chunk1, state, session, ort);
    expect(r1.kind).toBe("buffering");
    expect(session.callCount).toBe(0);

    const r2 = await processVadChunk(chunk2, state, session, ort);
    expect(r2.kind).toBe("buffering");
    expect(session.callCount).toBe(0);

    const r3 = await processVadChunk(chunk3, state, session, ort);
    // Now exactly 512 samples have accumulated; one window should be evaluated
    expect(session.callCount).toBe(1);
    // High confidence → flush all three accumulated raw chunks
    expect(r3.kind).toBe("flush");
    if (r3.kind === "flush") {
      expect(r3.chunks).toHaveLength(3);
      expect(r3.chunks[0]).toBe(chunk1);
      expect(r3.chunks[1]).toBe(chunk2);
      expect(r3.chunks[2]).toBe(chunk3);
    }
  });

  it("clears the pending queue after flush", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.9);
    const ort = makeOrt();

    await processVadChunk(makePcmBuffer(400), state, session, ort); // buffering
    await processVadChunk(makePcmBuffer(200), state, session, ort); // triggers window

    // vadPendingRaw must be empty after flush
    expect(state.vadPendingRaw).toHaveLength(0);
    // Ring buffer should still hold remaining samples (600 - 512 = 88)
    expect(state.vadRingLen).toBe(88);
  });

  it("keeps sub-window leftover samples for the next call", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.0); // non-speech
    const ort = makeOrt();

    // 600 samples → one window processed (512), 88 left
    await processVadChunk(makePcmBuffer(600), state, session, ort);

    expect(state.vadRingLen).toBe(88);
  });
});

// ---------------------------------------------------------------------------
// Tests: exactly-512-sample chunk
// ---------------------------------------------------------------------------

describe("exactly-512-sample chunk", () => {
  it("processes exactly one window with speech → flush", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(VAD_THRESHOLD); // exactly at threshold → speech
    const ort = makeOrt();

    const raw = makePcmBuffer(VAD_WINDOW, 10000);
    const action = await processVadChunk(raw, state, session, ort);

    expect(session.callCount).toBe(1);
    expect(action.kind).toBe("flush");
    if (action.kind === "flush") {
      expect(action.chunks).toHaveLength(1);
      expect(action.chunks[0]).toBe(raw);
    }
  });

  it("processes exactly one window with non-speech → discard", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(VAD_THRESHOLD - 0.01); // just below threshold
    const ort = makeOrt();

    const raw = makePcmBuffer(VAD_WINDOW);
    const action = await processVadChunk(raw, state, session, ort);

    expect(session.callCount).toBe(1);
    expect(action.kind).toBe("discard");
    expect(state.vadPendingRaw).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Tests: multi-window chunks (> 512 samples)
// ---------------------------------------------------------------------------

describe("multi-window chunks", () => {
  it("processes two complete windows from one chunk", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.8);
    const ort = makeOrt();

    const raw = makePcmBuffer(VAD_WINDOW * 2, 5000); // 1024 samples = 2 windows
    const action = await processVadChunk(raw, state, session, ort);

    expect(session.callCount).toBe(2);
    expect(action.kind).toBe("flush");
  });

  it("processes three windows, ring buffer has zero leftover", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.9);
    const ort = makeOrt();

    await processVadChunk(makePcmBuffer(VAD_WINDOW * 3), state, session, ort);

    expect(session.callCount).toBe(3);
    expect(state.vadRingLen).toBe(0);
  });

  it("multi-window chunk: speech in any window → flush (first window speech)", async () => {
    const state = createVadChunkState();
    // First window = speech, second window = non-speech
    const session = makeVadSessionSeq([0.9, 0.0]);
    const ort = makeOrt();

    const action = await processVadChunk(makePcmBuffer(VAD_WINDOW * 2, 3000), state, session, ort);

    expect(session.callCount).toBe(2); // LSTM state updated for both windows
    expect(action.kind).toBe("flush");
  });

  it("multi-window chunk: speech in any window → flush (second window speech)", async () => {
    const state = createVadChunkState();
    // First window = non-speech, second window = speech
    const session = makeVadSessionSeq([0.0, 0.9]);
    const ort = makeOrt();

    const action = await processVadChunk(makePcmBuffer(VAD_WINDOW * 2, 3000), state, session, ort);

    expect(session.callCount).toBe(2);
    expect(action.kind).toBe("flush");
  });

  it("multi-window chunk: all windows non-speech → discard", async () => {
    const state = createVadChunkState();
    const session = makeVadSessionSeq([0.0, 0.1, 0.2]); // all below threshold
    const ort = makeOrt();

    const action = await processVadChunk(makePcmBuffer(VAD_WINDOW * 3), state, session, ort);

    expect(session.callCount).toBe(3);
    expect(action.kind).toBe("discard");
    expect(state.vadPendingRaw).toHaveLength(0);
  });

  it("chunk with remainder leaves leftover in ring buffer", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.8);
    const ort = makeOrt();

    // 700 samples = 1 full window (512) + 188 leftover
    await processVadChunk(makePcmBuffer(700), state, session, ort);

    expect(session.callCount).toBe(1);
    expect(state.vadRingLen).toBe(188);
  });
});

// ---------------------------------------------------------------------------
// Tests: LSTM state update (temporal continuity)
// ---------------------------------------------------------------------------

describe("LSTM state continuity", () => {
  it("updates vadState after each window inference", async () => {
    const sentinelState = new Float32Array(2 * 1 * 128).fill(0.42);
    const session = {
      callCount: 0,
      async run(_feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>> {
        session.callCount++;
        return {
          output: { data: new Float32Array([0.9]) },
          stateN: { data: sentinelState },
        };
      },
    };
    const state = createVadChunkState();
    const ort = makeOrt();

    await processVadChunk(makePcmBuffer(VAD_WINDOW), state, session, ort);

    // vadState should now be the sentinel value returned by the fake session
    expect(state.vadState).toBe(sentinelState);
  });

  it("updates state even for non-speech windows", async () => {
    const sentinelState = new Float32Array(2 * 1 * 128).fill(0.77);
    const session = {
      callCount: 0,
      async run(_feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>> {
        session.callCount++;
        return {
          output: { data: new Float32Array([0.0]) }, // non-speech
          stateN: { data: sentinelState },
        };
      },
    };
    const state = createVadChunkState();
    const ort = makeOrt();

    await processVadChunk(makePcmBuffer(VAD_WINDOW), state, session, ort);

    expect(state.vadState).toBe(sentinelState);
  });
});

// ---------------------------------------------------------------------------
// Tests: ring-buffer growth for oversized chunks
// ---------------------------------------------------------------------------

describe("ring buffer growth", () => {
  it("grows the buffer when a single chunk exceeds the initial capacity", async () => {
    const state = createVadChunkState();
    const initialCapacity = state.vadRingBuf.length; // VAD_WINDOW * 4 = 2048

    const session = makeVadSession(0.0);
    const ort = makeOrt();

    // Send a chunk that is larger than the initial ring buffer capacity
    // but not a multiple of VAD_WINDOW so some samples remain after processing
    const hugeSamples = initialCapacity + 300; // 2348 samples
    await processVadChunk(makePcmBuffer(hugeSamples), state, session, ort);

    // Buffer should have grown to accommodate the data
    expect(state.vadRingBuf.length).toBeGreaterThan(initialCapacity);

    // Correct number of windows should have been processed
    const expectedWindows = Math.floor(hugeSamples / VAD_WINDOW);
    expect(session.callCount).toBe(expectedWindows);
  });
});

// ---------------------------------------------------------------------------
// Tests: correct Float32 normalisation of PCM data
// ---------------------------------------------------------------------------

describe("PCM normalisation", () => {
  it("normalises maximum positive Int16 value to ≈ 1.0", async () => {
    const capturedInputs: Float32Array[] = [];
    const session = {
      callCount: 0,
      async run(feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>> {
        session.callCount++;
        capturedInputs.push(new Float32Array((feeds["input"]!.data as Float32Array)));
        return {
          output: { data: new Float32Array([0.0]) },
          stateN: { data: new Float32Array(2 * 1 * 128) },
        };
      },
    };
    const state = createVadChunkState();
    const ort = makeOrt();

    // Max Int16 value = 32767 → normalised = 32767 / 32768 ≈ 0.99997
    const raw = makePcmBuffer(VAD_WINDOW, 32767);
    await processVadChunk(raw, state, session, ort);

    expect(capturedInputs).toHaveLength(1);
    const firstSample = capturedInputs[0]![0]!;
    expect(firstSample).toBeCloseTo(32767 / 32768, 4);
  });

  it("normalises minimum negative Int16 value to exactly -1.0", async () => {
    const capturedInputs: Float32Array[] = [];
    const session = {
      callCount: 0,
      async run(feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>> {
        session.callCount++;
        capturedInputs.push(new Float32Array((feeds["input"]!.data as Float32Array)));
        return {
          output: { data: new Float32Array([0.0]) },
          stateN: { data: new Float32Array(2 * 1 * 128) },
        };
      },
    };
    const state = createVadChunkState();
    const ort = makeOrt();

    // Min Int16 = -32768 → normalised = -32768 / 32768 = -1.0
    const raw = makePcmBuffer(VAD_WINDOW, -32768);
    await processVadChunk(raw, state, session, ort);

    expect(capturedInputs[0]![0]!).toBeCloseTo(-1.0, 5);
  });
});

// ---------------------------------------------------------------------------
// Tests: empty / zero-byte chunks
// ---------------------------------------------------------------------------

describe("edge case: empty buffer", () => {
  it("returns 'buffering' and does not call VAD for a zero-byte chunk", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.9);
    const ort = makeOrt();

    const action = await processVadChunk(Buffer.alloc(0), state, session, ort);

    expect(action.kind).toBe("buffering");
    expect(session.callCount).toBe(0);
  });

  it("still pushes the empty buffer to vadPendingRaw for consistency", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0);
    const ort = makeOrt();

    await processVadChunk(Buffer.alloc(0), state, session, ort);

    // The pending queue should contain the empty buffer (it will be
    // flushed harmlessly when speech is eventually confirmed).
    expect(state.vadPendingRaw).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Tests: fallback pass-through when VAD session throws
// ---------------------------------------------------------------------------

describe("error-fallback: VAD session throws", () => {
  it("propagates the error so the caller's catch block can flush pending audio", async () => {
    const state = createVadChunkState();
    const brokenSession: VadSessionLike = {
      async run() {
        throw new Error("ONNX shape mismatch");
      },
    };
    const ort = makeOrt();

    // Pre-populate pending queue to confirm it is NOT cleared by processVadChunk on error
    state.vadPendingRaw.push(makePcmBuffer(100));

    await expect(
      processVadChunk(makePcmBuffer(VAD_WINDOW), state, brokenSession, ort)
    ).rejects.toThrow("ONNX shape mismatch");

    // Pending queue must survive so the caller can flush it
    expect(state.vadPendingRaw.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Tests: sequential calls simulate a realistic audio stream
// ---------------------------------------------------------------------------

describe("realistic audio stream simulation", () => {
  it("buffers three small chunks then flushes on the fourth that crosses 512", async () => {
    const state = createVadChunkState();
    const session = makeVadSession(0.9);
    const ort = makeOrt();

    // 128 samples each → 4th call pushes us over 512
    const c1 = makePcmBuffer(128, 100);
    const c2 = makePcmBuffer(128, 200);
    const c3 = makePcmBuffer(128, 300);
    const c4 = makePcmBuffer(128, 400);

    expect((await processVadChunk(c1, state, session, ort)).kind).toBe("buffering");
    expect((await processVadChunk(c2, state, session, ort)).kind).toBe("buffering");
    expect((await processVadChunk(c3, state, session, ort)).kind).toBe("buffering");

    const r4 = await processVadChunk(c4, state, session, ort);
    expect(r4.kind).toBe("flush");
    if (r4.kind === "flush") {
      expect(r4.chunks).toHaveLength(4);
    }
    expect(session.callCount).toBe(1);
  });

  it("after a discard, next speech chunk still flushes correctly", async () => {
    const state = createVadChunkState();
    const session = makeVadSessionSeq([0.0, 0.9]); // first window non-speech, second speech
    const ort = makeOrt();

    // First full window: non-speech → discard
    const r1 = await processVadChunk(makePcmBuffer(VAD_WINDOW, 50), state, session, ort);
    expect(r1.kind).toBe("discard");
    expect(state.vadPendingRaw).toHaveLength(0);

    // Second full window: speech → flush
    const chunk2 = makePcmBuffer(VAD_WINDOW, 5000);
    const r2 = await processVadChunk(chunk2, state, session, ort);
    expect(r2.kind).toBe("flush");
    if (r2.kind === "flush") {
      expect(r2.chunks).toHaveLength(1);
      expect(r2.chunks[0]).toBe(chunk2);
    }
  });
});

/**
 * Integration tests: vadQueue serialiser under concurrent load.
 *
 * These tests verify that the per-connection promise-chain used in
 * gemini-live.ts (vadQueue) correctly serialises processVadChunk calls so
 * that:
 *
 *   1. Chunks are forwarded to Gemini sendRealtimeInput in the EXACT order
 *      they arrived, even when multiple chunks land concurrently and VAD
 *      inference is slow (simulated network/ONNX latency).
 *
 *   2. The LSTM state is never accessed by two concurrent processVadChunk
 *      calls at the same time, preventing LSTM state races.
 *
 *   3. The serialiser still preserves order when VAD inference times differ
 *      significantly between chunks (worst-case reordering scenario).
 *
 * The pattern under test mirrors gemini-live.ts lines ~836-838:
 *
 *   vadQueue = vadQueue
 *     .then(() => forwardAudioChunk(data))
 *     .catch(err => logger.warn(...));
 *
 * All external dependencies (ONNX session, Gemini session) are replaced with
 * lightweight in-process fakes — no real network or ONNX binary is needed.
 */

import { describe, it, expect, vi } from "vitest";
import {
  createVadChunkState,
  processVadChunk,
  VAD_WINDOW,
  type VadChunkState,
  type VadSessionLike,
  type OrtLike,
  type TensorLike,
} from "./vad-chunk.js";

// ---------------------------------------------------------------------------
// Helpers — mirrors the helpers in vad-chunk.test.ts but kept local so this
// file is self-contained and can be read independently.
// ---------------------------------------------------------------------------

/** Build a Buffer with `samples` Int16 LE samples all set to `value`. */
function makePcmBuffer(samples: number, value = 1000): Buffer {
  const buf = Buffer.alloc(samples * 2, 0);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(value, i * 2);
  }
  return buf;
}

/** Minimal OrtLike factory — stores data, never actually runs a model. */
function makeOrt(): OrtLike {
  return {
    Tensor: class FakeTensor implements TensorLike {
      data: Float32Array | BigInt64Array;
      constructor(_type: string, data: Float32Array | BigInt64Array, _dims: number[]) {
        this.data = data;
      }
    } as unknown as OrtLike["Tensor"],
  };
}

/**
 * Create a fake VAD session that always returns `confidence` for every
 * inference call.  An optional `delayMs` simulates slow ONNX inference so
 * that out-of-order completions are possible without the queue.
 */
function makeVadSession(
  confidence: number,
  delayMs: number = 0
): VadSessionLike & { callCount: number } {
  const session = {
    callCount: 0,
    async run(_feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>> {
      session.callCount++;
      if (delayMs > 0) {
        await new Promise<void>((r) => setTimeout(r, delayMs));
      }
      return {
        output: { data: new Float32Array([confidence]) },
        stateN: { data: new Float32Array(2 * 1 * 128).fill(0) },
      };
    },
  };
  return session;
}

/**
 * Create a fake VAD session where the i-th `run()` call waits `delays[i]` ms.
 * This simulates chunks that complete out of order if they were processed in
 * parallel instead of serially.
 */
function makeVadSessionWithPerCallDelays(
  confidence: number,
  delays: number[]
): VadSessionLike & { callCount: number } {
  const session = {
    callCount: 0,
    async run(_feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>> {
      const callIndex = session.callCount;
      session.callCount++;
      const delay = delays[callIndex] ?? 0;
      if (delay > 0) {
        await new Promise<void>((r) => setTimeout(r, delay));
      }
      return {
        output: { data: new Float32Array([confidence]) },
        stateN: { data: new Float32Array(2 * 1 * 128).fill(0) },
      };
    },
  };
  return session;
}

// ---------------------------------------------------------------------------
// The core helper that replicates gemini-live.ts's forwardAudioChunk +
// vadQueue pattern.  Returns a function that enqueues a chunk exactly as the
// production code does and records every sendRealtimeInput call.
// ---------------------------------------------------------------------------

interface QueuedForwarder {
  /** Enqueue a chunk — mirrors vadQueue = vadQueue.then(() => forwardAudioChunk(data)) */
  enqueue(raw: Buffer): void;
  /** Wait for the entire queue to drain. */
  drain(): Promise<void>;
  /** Ordered list of base64 chunks that reached sendRealtimeInput. */
  sentChunks: string[];
  /** Ordered list of chunk indices that reached sendRealtimeInput. */
  sentIndices: number[];
}

function buildQueuedForwarder(
  vadSession: VadSessionLike,
  ortLib: OrtLike
): QueuedForwarder {
  const state: VadChunkState = createVadChunkState();
  const sentChunks: string[] = [];
  const sentIndices: number[] = [];
  let chunkIndex = 0;

  // Mirrors the per-connection vadQueue in gemini-live.ts
  let vadQueue: Promise<void> = Promise.resolve();
  // Track the tail of the queue so we can await full drain.
  let queueTail: Promise<void> = Promise.resolve();

  function enqueue(raw: Buffer): void {
    const myIndex = chunkIndex++;

    // Replicate the exact promise-chain pattern from gemini-live.ts:836-838
    const next: Promise<void> = vadQueue.then(async () => {
      const action = await processVadChunk(raw, state, vadSession, ortLib);
      if (action.kind === "flush") {
        for (const chunk of action.chunks) {
          sentChunks.push(chunk.toString("base64"));
          sentIndices.push(myIndex);
        }
      }
    });

    // Errors are swallowed by .catch to keep the chain alive (production pattern)
    vadQueue = next.catch(() => {});
    queueTail = next.catch(() => {});
  }

  async function drain(): Promise<void> {
    await queueTail;
  }

  return { enqueue, drain, sentChunks, sentIndices };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("vadQueue serialiser — ordering under concurrent load", () => {
  it("sends N speech chunks in arrival order (uniform fast inference)", async () => {
    const N = 10;
    const ort = makeOrt();
    // High confidence → every chunk flushes; fast inference (no delay)
    const vadSession = makeVadSession(0.9, 0);
    const forwarder = buildQueuedForwarder(vadSession, ort);

    const chunks: Buffer[] = [];
    for (let i = 0; i < N; i++) {
      // Each chunk is exactly one VAD_WINDOW so it always produces a single flush
      const buf = makePcmBuffer(VAD_WINDOW, (i + 1) * 100);
      chunks.push(buf);
    }

    // Fire all enqueue calls synchronously — they all race to get on the queue
    for (const buf of chunks) {
      forwarder.enqueue(buf);
    }

    await forwarder.drain();

    // Every chunk must have reached Gemini
    expect(forwarder.sentChunks).toHaveLength(N);

    // Chunks must arrive in the exact order they were enqueued
    for (let i = 0; i < N; i++) {
      expect(forwarder.sentIndices[i]).toBe(i);
    }

    // Verify the actual base64 payloads match the original buffers in order
    for (let i = 0; i < N; i++) {
      expect(forwarder.sentChunks[i]).toBe(chunks[i]!.toString("base64"));
    }
  });

  it("preserves order when inference time is longest-first (worst-case reordering)", async () => {
    const N = 6;
    const ort = makeOrt();

    // Delays deliberately inversely proportional to arrival order so without
    // the queue the last chunk would complete first (maximum reordering risk).
    // Each chunk = 1 VAD window → 1 run() call each, so N delays for N chunks.
    const delays = Array.from({ length: N }, (_, i) => (N - i) * 5); // [30,25,20,15,10,5]
    const vadSession = makeVadSessionWithPerCallDelays(0.9, delays);
    const forwarder = buildQueuedForwarder(vadSession, ort);

    const chunks: Buffer[] = Array.from({ length: N }, (_, i) =>
      makePcmBuffer(VAD_WINDOW, (i + 1) * 500)
    );

    for (const buf of chunks) {
      forwarder.enqueue(buf);
    }

    await forwarder.drain();

    expect(forwarder.sentChunks).toHaveLength(N);
    for (let i = 0; i < N; i++) {
      expect(forwarder.sentIndices[i]).toBe(i);
      expect(forwarder.sentChunks[i]).toBe(chunks[i]!.toString("base64"));
    }
  });

  it("preserves order when inference time is shortest-first (ascending latency)", async () => {
    const N = 6;
    const ort = makeOrt();
    // Delays increase with arrival order — later chunks take longer
    const delays = Array.from({ length: N }, (_, i) => i * 5); // [0,5,10,15,20,25]
    const vadSession = makeVadSessionWithPerCallDelays(0.9, delays);
    const forwarder = buildQueuedForwarder(vadSession, ort);

    const chunks: Buffer[] = Array.from({ length: N }, (_, i) =>
      makePcmBuffer(VAD_WINDOW, (i + 1) * 300)
    );

    for (const buf of chunks) {
      forwarder.enqueue(buf);
    }

    await forwarder.drain();

    expect(forwarder.sentChunks).toHaveLength(N);
    for (let i = 0; i < N; i++) {
      expect(forwarder.sentIndices[i]).toBe(i);
    }
  });

  it("sends only speech chunks and drops silence chunks, in order", async () => {
    const ort = makeOrt();
    // Alternate: speech, silence, speech, silence, speech
    // confidence sequence: 0.9, 0.0, 0.9, 0.0, 0.9
    let callIndex = 0;
    const confidences = [0.9, 0.0, 0.9, 0.0, 0.9];
    const vadSession: VadSessionLike & { callCount: number } = {
      callCount: 0,
      async run(_feeds: Record<string, TensorLike>) {
        const c = confidences[callIndex % confidences.length]!;
        callIndex++;
        vadSession.callCount++;
        return {
          output: { data: new Float32Array([c]) },
          stateN: { data: new Float32Array(2 * 1 * 128).fill(0) },
        };
      },
    };

    const forwarder = buildQueuedForwarder(vadSession, ort);

    const chunks: Buffer[] = Array.from({ length: 5 }, (_, i) =>
      makePcmBuffer(VAD_WINDOW, (i + 1) * 200)
    );

    for (const buf of chunks) {
      forwarder.enqueue(buf);
    }

    await forwarder.drain();

    // Only chunks 0, 2, 4 (speech) should reach Gemini
    expect(forwarder.sentChunks).toHaveLength(3);
    expect(forwarder.sentIndices).toEqual([0, 2, 4]);
    expect(forwarder.sentChunks[0]).toBe(chunks[0]!.toString("base64"));
    expect(forwarder.sentChunks[1]).toBe(chunks[2]!.toString("base64"));
    expect(forwarder.sentChunks[2]).toBe(chunks[4]!.toString("base64"));
  });

  it("LSTM state is updated sequentially — no concurrent state mutation", async () => {
    const N = 8;
    const stateSnapshots: Float32Array[] = [];
    const ort = makeOrt();

    // Session that records the vadState it receives on each call and
    // returns a unique sentinel state so we can track propagation.
    const sentinels = Array.from({ length: N }, (_, i) =>
      new Float32Array(2 * 1 * 128).fill(i + 1)
    );
    let runCallCount = 0;

    const vadSession: VadSessionLike = {
      async run(feeds: Record<string, TensorLike>) {
        const callIdx = runCallCount++;
        // Capture the state tensor that was passed in at call time
        stateSnapshots.push(new Float32Array(feeds["state"]!.data as Float32Array));
        await new Promise<void>((r) => setTimeout(r, 5));
        return {
          output: { data: new Float32Array([0.9]) },
          stateN: { data: sentinels[callIdx]! },
        };
      },
    };

    const forwarder = buildQueuedForwarder(vadSession, ort);

    for (let i = 0; i < N; i++) {
      forwarder.enqueue(makePcmBuffer(VAD_WINDOW, 1000));
    }

    await forwarder.drain();

    // All N chunks flushed (all speech)
    expect(forwarder.sentChunks).toHaveLength(N);

    // Each call must have seen the state returned by the PREVIOUS call,
    // proving no two calls ran concurrently (no state race).
    // Call 0 starts with zeros (initial state).
    expect(stateSnapshots[0]!.every((v) => v === 0)).toBe(true);
    // Call k must see sentinel[k-1]
    for (let k = 1; k < N; k++) {
      const expected = sentinels[k - 1]!;
      expect(Array.from(stateSnapshots[k]!)).toEqual(Array.from(expected));
    }
  });

  it("handles a large burst of 50 chunks without losing or reordering any", async () => {
    const N = 50;
    const ort = makeOrt();
    // Random-ish delays (0–10 ms) to stress the queue under real event-loop pressure
    const delays = Array.from({ length: N }, (_, i) => (i * 3) % 11);
    const vadSession = makeVadSessionWithPerCallDelays(0.9, delays);
    const forwarder = buildQueuedForwarder(vadSession, ort);

    const chunks = Array.from({ length: N }, (_, i) =>
      makePcmBuffer(VAD_WINDOW, (i % 200) + 1)
    );

    for (const buf of chunks) {
      forwarder.enqueue(buf);
    }

    await forwarder.drain();

    expect(forwarder.sentChunks).toHaveLength(N);
    for (let i = 0; i < N; i++) {
      expect(forwarder.sentIndices[i]).toBe(i);
    }
  });

  it("queue continues processing after one chunk's inference is slow", async () => {
    const ort = makeOrt();
    // Chunk 2 (index 1) takes 40 ms; others complete quickly
    const delays = [0, 40, 0, 0, 0];
    const vadSession = makeVadSessionWithPerCallDelays(0.9, delays);
    const forwarder = buildQueuedForwarder(vadSession, ort);

    const N = 5;
    const chunks = Array.from({ length: N }, (_, i) =>
      makePcmBuffer(VAD_WINDOW, (i + 1) * 150)
    );

    for (const buf of chunks) {
      forwarder.enqueue(buf);
    }

    await forwarder.drain();

    // All 5 chunks must still arrive in order despite chunk 2's slow path
    expect(forwarder.sentChunks).toHaveLength(N);
    for (let i = 0; i < N; i++) {
      expect(forwarder.sentIndices[i]).toBe(i);
      expect(forwarder.sentChunks[i]).toBe(chunks[i]!.toString("base64"));
    }
  });
});

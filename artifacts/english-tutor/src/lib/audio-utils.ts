// Pure audio helpers — no React, no refs, no side effects.
// Used by useAudioPipeline for mic-to-Gemini downsampling and Gemini-to-speaker decoding.

export function downsampleBuffer(buffer: Float32Array, inputSampleRate: number, outputSampleRate: number): Float32Array {
  if (inputSampleRate === outputSampleRate) return buffer;
  const sampleRateRatio = inputSampleRate / outputSampleRate;
  const newLength = Math.round(buffer.length / sampleRateRatio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
    let accum = 0, count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = accum / count;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

export function decodeGeminiAudio(base64Str: string): Float32Array {
  const binaryStr = atob(base64Str);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  // Use DataView with explicit little-endian flag to prevent waveform inversion
  const dataView = new DataView(bytes.buffer);
  const float32Data = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < float32Data.length; i++) {
    const int16 = dataView.getInt16(i * 2, true); // true = force little-endian
    float32Data[i] = int16 / 32768.0;
  }
  return float32Data;
}

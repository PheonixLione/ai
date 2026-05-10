import { getApiBase } from "./api";

// Capability snapshot captured at session start. All fields privacy-safe —
// no audio, no PII, just hardware/feature flags and outcome.
export type AudioDiagnostics = {
  audioContextRequested: number;
  audioContextSampleRate: number;
  micSampleRate: number | null;
  channelCount: number | null;
  autoGainControl: boolean | null;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  audioWorkletSupported: boolean;
  isIos: boolean;
};

export type SessionDiagnosticsPayload = AudioDiagnostics & {
  scenario: string;
  sessionDurationMs: number;
  sessionCompleted: boolean;
  errorCount: number;
  endReason: string;
  browserPlatform: string;
  userAgent: string;
  connectionType: string | null;
  connectionDownlink: number | null;
};

type NavConn = { effectiveType?: string; downlink?: number };
function getConn(): NavConn | undefined {
  return (navigator as unknown as { connection?: NavConn }).connection;
}

export function buildPayload(args: {
  audio: AudioDiagnostics;
  scenario: string;
  sessionDurationMs: number;
  sessionCompleted: boolean;
  errorCount: number;
  endReason: string;
}): SessionDiagnosticsPayload {
  const c = getConn();
  return {
    ...args.audio,
    scenario: args.scenario,
    sessionDurationMs: args.sessionDurationMs,
    sessionCompleted: args.sessionCompleted,
    errorCount: args.errorCount,
    endReason: args.endReason,
    browserPlatform:
      (navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData?.platform
        ?? navigator.platform ?? "unknown",
    userAgent: navigator.userAgent.slice(0, 200),
    connectionType: c?.effectiveType ?? null,
    connectionDownlink: typeof c?.downlink === "number" ? c.downlink : null,
  };
}

export function postDiagnostics(payload: SessionDiagnosticsPayload, token: string | null): void {
  const url = `${getApiBase()}/api/diagnostics`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    keepalive: true,
  }).catch(() => { /* fire-and-forget; diagnostics never blocks UX */ });
}

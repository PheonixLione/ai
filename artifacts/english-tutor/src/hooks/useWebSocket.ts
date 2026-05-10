import { useCallback, useRef } from "react";
import { getWsUrl } from "../lib/api";

// ─────────────────────────────────────────────────────────────────────────────
// useWebSocket — owns the live-session WebSocket, message routing, and
// the connection-establishment timeout. Does NOT own audio.
//
// Both AssessmentScreen and CoachingScreen instantiate this hook. The screen
// passes message-type handlers; the hook calls them as JSON frames arrive.
// Binary frames go from the audio loop directly through `sendBinary`.
// ─────────────────────────────────────────────────────────────────────────────

export type WsMessageHandlers = {
  onReady: (userId: number | null, sessionId: string | null) => void;
  onAudio: (data: string, mimeType: string | undefined) => void;
  onTurnComplete: () => void;
  onGrammarCorrection: (original: string, corrected: string, mistakeType: string) => void;
  onCorrectionPrompt: (original: string, corrected: string) => void;
  onTranscript: (text: string) => void;
  onAssessmentComplete: (level: number, message: string, scores: {
    fluency: { score: number; feedback: string };
    vocabulary: { score: number; feedback: string };
    grammar: { score: number; feedback: string };
    confidence: { score: number; feedback: string };
  } | null, strengths: string[], areasToImprove: string[]) => void;
  onVadError: () => void;
  onSessionWarning: (minutesLeft: number, dailyMinutesRemaining: number | undefined) => void;
  onSessionLimit: (message: string) => void;
  onError: (message: string) => void;
  onQuestionHint?: (hint: { part: string; question: string; structure: string[]; tips: string[] }) => void;
  // Fired on WS close. The screen does fluency POST + state cleanup here.
  onClose: (code: number) => void;
  // Fired if the connection-open timeout fires — message carries the reason.
  onConnectTimeout: (message: string) => void;
  // Fired on ws.onerror.
  onWsError: (message: string) => void;
  // Fired on ws.onopen so the screen can update statusText to "Setting up...".
  onOpen?: () => void;
  onTrialEnd?: () => void;
};

export type ConnectOptions = {
  scenario: string;
  token: string;
  vadThreshold?: number;
  wsUrl?: string;
  handlers: WsMessageHandlers;
};

export type UseWebSocketResult = {
  connect: (opts: ConnectOptions) => void;
  close: () => void;
  send: (msg: Record<string, unknown>) => void;
  sendBinary: (buf: ArrayBuffer) => void;
  isOpen: () => boolean;
  // Server-assigned session id from the `ready` message. Sent back when POSTing
  // fluency at session-end so the score attaches to the correct session_summary
  // (instead of guessing "most recent" and racing the AI summary generation).
  sessionIdRef: React.MutableRefObject<string | null>;
  wsRef: React.MutableRefObject<WebSocket | null>;
  clearConnectTimeout: () => void;
};

export function useWebSocket(): UseWebSocketResult {
  const wsRef = useRef<WebSocket | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const connTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearConnectTimeout = useCallback(() => {
    if (connTimeoutRef.current) {
      clearTimeout(connTimeoutRef.current);
      connTimeoutRef.current = null;
    }
  }, []);

  const isOpen = useCallback((): boolean => {
    return !!wsRef.current && wsRef.current.readyState === WebSocket.OPEN;
  }, []);

  const send = useCallback((msg: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }, []);

  const sendBinary = useCallback((buf: ArrayBuffer) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(buf);
    }
  }, []);

  const close = useCallback(() => {
    clearConnectTimeout();
    if (wsRef.current) {
      // Pass an explicit 1000 + reason so the server logs a clean "code: 1000"
      // close instead of "code: 1005 (no status)". 1005 is what `ws.close()`
      // with no args produces per the WebSocket spec — RFC-correct, but it
      // tripped the screens' onClose handlers into "Session Lost" warnings on
      // every successful end-of-session.
      wsRef.current.close(1000, "client_finished");
      wsRef.current = null;
    }
  }, [clearConnectTimeout]);

  const connect = useCallback((opts: ConnectOptions) => {
    // Reset session id so we don't accidentally tag this session's fluency POST
    // with the previous session's id if the new `ready` message hasn't arrived yet.
    sessionIdRef.current = null;

    const ws = new WebSocket(opts.wsUrl ?? getWsUrl(opts.scenario, opts.token, opts.vadThreshold));
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    // 12-second timeout — fires only if Gemini never sends setupComplete.
    // Cleared on "ready", so this only kills genuinely hung connections.
    // 12s instead of 7s because cellular handshake + Gemini setup can take
    // 5–8s on a slow 4G link, and the previous 7s tripped on real mobile
    // networks before setup was actually hung.
    connTimeoutRef.current = setTimeout(() => {
      // Same rationale as in close() — pass an explicit code so the server
      // log isn't a 1005. The user already sees a friendly error via
      // onConnectTimeout; we don't need a parallel "Session Lost" warning.
      wsRef.current?.close(1000, "connect_timeout");
      opts.handlers.onConnectTimeout("Connection timed out. Please try again.");
    }, 12000);

    ws.onopen = () => opts.handlers.onOpen?.();

    ws.onerror = () => opts.handlers.onWsError("Connection error — please try again");

    ws.onmessage = (event: MessageEvent) => {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(event.data as string); } catch { return; }

      const type = msg.type as string;
      const h = opts.handlers;
      if (type === "ready") {
        clearConnectTimeout();
        const serverUserId = msg.userId as number | null | undefined;
        if (serverUserId != null) {
          localStorage.setItem("auth_user_id", String(serverUserId));
        }
        const serverSessionId = msg.sessionId as string | undefined;
        if (typeof serverSessionId === "string" && serverSessionId.length > 0) {
          sessionIdRef.current = serverSessionId;
        }
        h.onReady(serverUserId ?? null, sessionIdRef.current);
      } else if (type === "audio") {
        h.onAudio(msg.data as string, msg.mimeType as string | undefined);
      } else if (type === "turnComplete") {
        h.onTurnComplete();
      } else if (type === "grammar_correction") {
        const data = msg.data as { original: string; corrected: string; type: string } | undefined;
        if (data) {
          h.onGrammarCorrection(data.original, data.corrected, data.type);
        }
      } else if (type === "correction_prompt") {
        h.onCorrectionPrompt(msg.original as string ?? "", msg.corrected as string ?? "");
      } else if (type === "transcript") {
        h.onTranscript((msg.text as string) ?? "");
      } else if (type === "assessment_complete") {
        const scores = (msg.scores as {
          fluency: { score: number; feedback: string };
          vocabulary: { score: number; feedback: string };
          grammar: { score: number; feedback: string };
          confidence: { score: number; feedback: string };
        }) ?? null;
        const strengths = Array.isArray(msg.strengths) ? (msg.strengths as string[]) : [];
        const areasToImprove = Array.isArray(msg.areas_to_improve) ? (msg.areas_to_improve as string[]) : [];
        h.onAssessmentComplete(msg.level as number, msg.message as string, scores, strengths, areasToImprove);
      } else if (type === "vad_error") {
        h.onVadError();
      } else if (type === "sessionWarning") {
        const minutesLeft = (msg.minutesLeft as number) ?? 2;
        const dailyMinutesRemaining = msg.dailyMinutesRemaining as number | undefined;
        h.onSessionWarning(minutesLeft, dailyMinutesRemaining);
      } else if (type === "sessionLimit") {
        const message = (msg.message as string) ?? "Session limit reached. Start a new session to continue.";
        h.onSessionLimit(message);
      } else if (type === "questionHint") {
        h.onQuestionHint?.(msg as unknown as { part: string; question: string; structure: string[]; tips: string[] });
      } else if (type === "trialEnd") {
        h.onTrialEnd?.();
      } else if (type === "error") {
        const message = (msg.message as string) ?? "Something went wrong";
        h.onError(message);
      }
    };

    ws.onclose = (e: CloseEvent) => {
      opts.handlers.onClose(e.code);
    };
  }, [clearConnectTimeout]);

  return {
    connect,
    close,
    send,
    sendBinary,
    isOpen,
    sessionIdRef,
    wsRef,
    clearConnectTimeout,
  };
}

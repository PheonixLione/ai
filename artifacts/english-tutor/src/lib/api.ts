// Network constants and URL builders shared by every screen and hook.
//
// In production, VITE_API_URL is injected at build time pointing at the API Cloud Run service.
// In dev, falls back to the same host (Vite proxy handles /api routing).

export const API_ORIGIN = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "")
  ?? `${window.location.protocol}//${window.location.host}`;

export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;

// Build identifier baked in by the Dockerfile at compile time. The same value
// is written by nginx to /version.txt; the client polls that and shows a
// non-blocking "refresh available" banner when the loaded bundle is stale.
// "dev" sentinel disables polling in local development.
export const BUILD_ID = (import.meta.env.VITE_BUILD_ID as string | undefined) ?? "dev";

export const WS_PATH = "/api/ws/gemini-live";

export function getApiBase(): string {
  return API_ORIGIN;
}

export function getWsUrl(scenario: string, token: string, vadThreshold?: number): string {
  const wsOrigin = API_ORIGIN.replace(/^http/, "ws"); // https→wss, http→ws
  const params = new URLSearchParams({ scenario, token });
  if (vadThreshold !== undefined) {
    params.set("vadThreshold", vadThreshold.toFixed(2));
  }
  return `${wsOrigin}${WS_PATH}?${params.toString()}`;
}

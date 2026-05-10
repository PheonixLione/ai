// One-time, module-load iOS detection. Used by the audio visualiser to
// pick a code path that doesn't depend on AnalyserNode or ScriptProcessor
// taps of buffered playback — both of which are unreliable on WebKit
// regardless of how they're wired. Detection covers iPhone, iPad, iPod,
// and modern iPadOS (which masquerades as MacIntel + reports touch
// support). Chrome / Firefox on iOS are forced to WebKit by Apple, so
// they all show up here too.
export const IS_IOS: boolean =
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

// One-time mobile detection. Used to gate UX behaviours that should
// differ between PC and phone — e.g. show the launch-capacity modal once
// per tab session on phones (where users tap-navigate constantly and
// would otherwise see it pop every screen change), but every refresh on
// PC. Covers iOS (via IS_IOS) plus Android. Deliberately UA-based and
// snapshot at module load: cheap, deterministic, and good enough for a
// UX hint — we are not making security decisions on this.
export const IS_MOBILE: boolean =
  IS_IOS ||
  (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent));

// Low-end device detection. Gates aggressive performance reductions (fewer
// bars, 30fps rAF, no ping rings) for devices that can't sustain 60fps
// during active sessions. iPhone 11/XR/SE2 are 2x DPR; iPhone 12+ are 3x.
// Android uses deviceMemory API (Chrome-only, falls back to 8 = "unknown").
export const IS_LOW_END: boolean = IS_MOBILE && (
  (IS_IOS && typeof window !== "undefined" && window.devicePixelRatio <= 2) ||
  (!IS_IOS && ((navigator as any).deviceMemory ?? 8) <= 4)
);

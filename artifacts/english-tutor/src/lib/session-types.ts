// Shared session-related types used by hooks, screens, and App.

export type SessionState = "idle" | "connecting" | "ready" | "listening" | "ai-speaking" | "error";

export type Correction = {
  id: string;
  original: string;
  corrected: string;
  mistakeType: string;
};

export type Scenario = {
  key: string;
  label: string;
  description: string;
};

export type OnboardingStep = "welcome" | "assessment" | "result";

export type TopBannerState = { message: string; tone: "info" | "warning" | "error" } | null;

export const SCENARIOS: Scenario[] = [
  {
    key: "job_interview",
    label: "Job Interview",
    description: "Practice answering tough interview questions with a strict hiring manager",
  },
  {
    key: "casual_chat",
    label: "Casual Chat",
    description: "Have a relaxed, free-flowing conversation on any topic you like",
  },
  {
    key: "ielts_speaking",
    label: "IELTS Speaking",
    description: "Practice the 3-part IELTS Speaking test with a realistic examiner",
  },
];

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential: string }) => void;
          }) => void;
          prompt: () => void;
        };
      };
    };
  }
}

export {};

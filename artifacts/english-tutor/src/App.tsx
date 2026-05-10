import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { LandingScreen } from "./screens/LandingScreen";
import { CalibrationProvider } from "./hooks/useCalibration";
import { useUpdateChecker } from "./hooks/useUpdateChecker";
import { getApiBase } from "./lib/api";
import "./lib/session-types"; // pull in the global Window.google augmentation

type Screen = "auth" | "trial" | "trial-voice" | "app" | "dashboard" | "onboarding";

// App-only screens — lazy loaded; never downloaded by landing-page visitors.
// Each dynamic import() becomes its own chunk, so coachaira.tech never pays
// for audio-pipeline code, motion, WebSocket logic, VoiceOrb, etc.
const AuthScreen = lazy(() => import("./screens/AuthScreen").then(m => ({ default: m.AuthScreen })));
const GuestTrial = lazy(() => import("./components/GuestTrial").then(m => ({ default: m.GuestTrial })));
const TrialScreen = lazy(() => import("./screens/TrialScreen").then(m => ({ default: m.TrialScreen })));
const AssessmentScreen = lazy(() => import("./screens/AssessmentScreen").then(m => ({ default: m.AssessmentScreen })));
const CoachingScreen = lazy(() => import("./screens/CoachingScreen").then(m => ({ default: m.CoachingScreen })));
const DashboardScreen = lazy(() => import("./screens/DashboardScreen").then(m => ({ default: m.DashboardScreen })));
// UpdateAvailableBanner imports motion/react — keep it lazy so motion stays
// out of the initial bundle entirely.
const UpdateAvailableBanner = lazy(() => import("./components/ui/UpdateAvailableBanner").then(m => ({ default: m.UpdateAvailableBanner })));

// Marketing landing lives at the apex domain; the actual app lives at the
// `chat.` subdomain. Cloud Run maps both to this same service, so we route
// by hostname here.
function isAppHost(): boolean {
  if (typeof window === "undefined") return true;
  const h = window.location.hostname;
  // Local dev (vite) and the chat subdomain → app.
  // Apex coachaira.tech and www → landing page.
  if (h === "coachaira.tech" || h === "www.coachaira.tech") return false;
  return true;
}

export default function App() {
  if (!isAppHost()) {
    return <LandingScreen />;
  }
  // Suspense boundary catches all lazy screen loads. fallback=null is fine
  // because AppInner shows its own loading states (auth form, connecting…).
  return (
    <Suspense fallback={null}>
      <CalibrationProvider>
        <AppInner />
      </CalibrationProvider>
    </Suspense>
  );
}

function AppInner() {
  const [screen, setScreen] = useState<Screen>(() => {
    const t = localStorage.getItem("auth_token");
    return t ? "app" : "trial";
  });
  const [token, setToken] = useState<string | null>(() => localStorage.getItem("auth_token"));
  const [authUsername, setAuthUsername] = useState<string | null>(() => localStorage.getItem("auth_username"));

  const { updateAvailable } = useUpdateChecker();

  const checkOnboardingStatus = useCallback(async (authToken: string) => {
    try {
      const res = await fetch(`${getApiBase()}/api/onboarding-status`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { needsOnboarding: boolean };
        if (data.needsOnboarding) {
          setScreen("onboarding");
        } else {
          setScreen("app");
        }
      } else {
        setScreen("app");
      }
    } catch {
      setScreen("app");
    }
  }, []);

  const handleAuth = useCallback(async (newToken: string, username: string) => {
    setToken(newToken);
    setAuthUsername(username);
    await checkOnboardingStatus(newToken);
  }, [checkOnboardingStatus]);

  const handleLogout = useCallback(() => {
    localStorage.removeItem("auth_token");
    localStorage.removeItem("auth_username");
    localStorage.removeItem("auth_user_id");
    setToken(null);
    setAuthUsername(null);
    setScreen("auth");
  }, []);

  // On initial load when already authenticated, check onboarding status.
  useEffect(() => {
    const storedToken = localStorage.getItem("auth_token");
    if (storedToken && screen === "app") {
      checkOnboardingStatus(storedToken);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The "refresh available" banner is gated by the screens themselves to never
  // interrupt a live conversation. Auth, dashboard, and onboarding screens are
  // safe non-session moments — show it there.
  const showUpdateBannerNonSession = updateAvailable;

  if (screen === "trial") {
    return (
      <>
        <UpdateAvailableBanner visible={showUpdateBannerNonSession} />
        <GuestTrial onTryVoice={() => setScreen("trial-voice")} onSwitchToAuth={() => setScreen("auth")} />
      </>
    );
  }

  if (screen === "trial-voice") {
    return (
      <TrialScreen
        onAuth={handleAuth}
        onSwitchToAuth={() => setScreen("auth")}
        onBack={() => setScreen("trial")}
      />
    );
  }

  if (screen === "auth") {
    return (
      <>
        <UpdateAvailableBanner visible={showUpdateBannerNonSession} />
        <AuthScreen onAuth={handleAuth} />
      </>
    );
  }

  if (screen === "dashboard" && token) {
    return (
      <>
        <UpdateAvailableBanner visible={showUpdateBannerNonSession} />
        <DashboardScreen token={token} onBack={() => setScreen("app")} />
      </>
    );
  }

  if (screen === "onboarding" && token) {
    return (
      <AssessmentScreen
        token={token}
        onComplete={() => setScreen("app")}
        onLogout={handleLogout}
      />
    );
  }

  // Default: live coaching session screen.
  if (token) {
    return (
      <CoachingScreen
        token={token}
        authUsername={authUsername}
        onLogout={handleLogout}
        onShowDashboard={() => setScreen("dashboard")}
      />
    );
  }

  // Fallback if somehow we got here with no token.
  return (
    <>
      <UpdateAvailableBanner visible={showUpdateBannerNonSession} />
      <AuthScreen onAuth={handleAuth} />
    </>
  );
}

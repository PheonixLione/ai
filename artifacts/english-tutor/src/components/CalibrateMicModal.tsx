import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Button } from "./ui/Button";
import { useCalibration } from "../hooks/useCalibration";

type CalibrateMicModalProps = {
  open: boolean;
  onClose: () => void;
  deviceId?: string;
};

// Threshold above which we suggest headphones — empirically ~3× the floor of
// a quiet desktop with a Realtek headset mic. Anything above this strongly
// suggests built-in laptop mic + room noise / speakers nearby, which is the
// scenario where echo cancellation underperforms.
const HEADPHONES_HINT_AMBIENT = 0.015;

export function CalibrateMicModal({ open, onClose, deviceId }: CalibrateMicModalProps) {
  const calibration = useCalibration();
  const liveBarRef = useRef<HTMLDivElement>(null);
  // Local "fresh open" flag — when the modal opens we want the user to see
  // the intro state even if they had previously calibrated successfully.
  const [hasStartedThisOpen, setHasStartedThisOpen] = useState(false);

  // Reset the local flag when the modal closes so the next open shows the
  // intro again. We deliberately do NOT reset the calibration result itself —
  // a user might re-open the modal just to read their last ambient level.
  useEffect(() => {
    if (!open) setHasStartedThisOpen(false);
  }, [open]);

  // 60-fps live RMS bar during calibration. Reads liveRmsRef directly (it's
  // updated every audio callback in useCalibration), mutates DOM directly so
  // we don't pay the React re-render cost at 24 Hz. Same pattern as the
  // existing mic-bars in CoachingScreen.
  useEffect(() => {
    if (!open) return;
    let rafId = 0;
    const tick = () => {
      const el = liveBarRef.current;
      if (el) {
        const rms = calibration.liveRmsRef.current;
        // Map 0..0.04 RMS to 0..100% width — matches the calibration ceiling
        // so a noisy mic visibly fills the bar, a quiet one barely registers.
        const pct = Math.min(100, (rms / 0.04) * 100);
        el.style.width = `${pct}%`;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [open, calibration.liveRmsRef]);

  const start = async () => {
    setHasStartedThisOpen(true);
    await calibration.calibrate(deviceId);
  };

  const showHeadphonesHint =
    calibration.isCalibrated && calibration.ambient !== null && calibration.ambient > HEADPHONES_HINT_AMBIENT;

  // State machine for the body: intro → calibrating → done | error
  let body: React.ReactNode;
  if (calibration.isCalibrating) {
    body = (
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="font-display text-coffee text-2xl leading-tight">Listening…</p>
          <p className="text-coffee/80 text-sm leading-relaxed font-sans">
            Stay quiet for a couple of seconds. Aira is measuring your background noise.
          </p>
        </div>
        <div className="space-y-2">
          <div className="h-2 w-full rounded-full bg-bone border border-line overflow-hidden">
            <div
              ref={liveBarRef}
              className="h-full bg-coral transition-[width] duration-75 ease-out"
              style={{ width: "0%" }}
            />
          </div>
          <p className="font-mono text-[10px] uppercase tracking-widest text-stone">Live mic level</p>
        </div>
      </div>
    );
  } else if (calibration.error) {
    body = (
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="font-display text-coffee text-2xl leading-tight">Couldn&apos;t calibrate</p>
          <p className="text-error text-sm leading-relaxed font-sans">{calibration.error}</p>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="md" onClick={onClose}>
            Close
          </Button>
          <Button size="md" onClick={start}>
            Try again
          </Button>
        </div>
      </div>
    );
  } else if (calibration.isCalibrated && hasStartedThisOpen) {
    body = (
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="font-display text-coffee text-2xl leading-tight">You&apos;re set.</p>
          <p className="text-coffee/80 text-sm leading-relaxed font-sans">
            Aira knows what your room sounds like. She&apos;ll listen for your voice, not the background.
          </p>
        </div>
        <div className="rounded-[var(--radius-md)] bg-bone border border-line px-4 py-3 font-mono text-[11px] leading-relaxed space-y-1">
          <p>
            <span className="text-stone">Background level </span>
            <span className="text-coffee font-bold">
              {calibration.ambient !== null ? calibration.ambient.toFixed(4) : "—"}
            </span>
          </p>
          <p>
            <span className="text-stone">Speech threshold </span>
            <span className="text-coral font-bold">{calibration.threshold.toFixed(4)}</span>
          </p>
        </div>
        {showHeadphonesHint && (
          <div className="rounded-[var(--radius-md)] bg-spark/20 border border-spark/60 px-4 py-3">
            <p className="text-coffee text-sm leading-relaxed font-sans">
              <strong>Tip:</strong> your background sounds a bit loud. For best results, use headphones —
              laptop speakers can confuse the mic.
            </p>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="md" onClick={start}>
            Recalibrate
          </Button>
          <Button size="md" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    );
  } else {
    // Intro state (also shown if isCalibrated but user just opened the modal again).
    body = (
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="font-display text-coffee text-2xl leading-tight">Calibrate your mic</p>
          <p className="text-coffee/80 text-sm leading-relaxed font-sans">
            Every mic and room is a bit different. We&apos;ll listen for{" "}
            <strong className="text-coffee">2 seconds</strong> of your background to teach Aira what
            silence sounds like — so she doesn&apos;t mistake noise for speech, or miss you because
            your room is loud.
          </p>
          <p className="text-stone text-xs leading-relaxed font-sans">
            When you click Start, stay quiet until you see the result.
          </p>
        </div>
        {calibration.isCalibrated && (
          <div className="rounded-[var(--radius-md)] bg-bone border border-line px-4 py-2 font-mono text-[11px] text-stone">
            Last result — ambient {calibration.ambient?.toFixed(4)} · threshold{" "}
            {calibration.threshold.toFixed(4)}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button size="md" onClick={start}>
            Start
          </Button>
        </div>
      </div>
    );
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[60] flex items-center justify-center px-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          aria-modal="true"
          role="dialog"
        >
          <motion.div
            className="absolute inset-0 bg-coffee/55 backdrop-blur-sm"
            onClick={() => {
              if (!calibration.isCalibrating) onClose();
            }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          />
          <motion.div
            className="relative w-full max-w-md bg-cream border border-line rounded-[var(--radius-lg)] shadow-2xl shadow-coffee/20 px-6 py-7"
            initial={{ opacity: 0, y: 16, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 280, damping: 26 }}
          >
            <div className="flex items-center gap-2 mb-4">
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-coral">
                Step 1 of 2
              </span>
              <span className="px-2 py-0.5 rounded-full bg-coral/15 border border-coral/30 text-[10px] font-mono uppercase tracking-wider text-coral">
                Mic check
              </span>
            </div>
            {body}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

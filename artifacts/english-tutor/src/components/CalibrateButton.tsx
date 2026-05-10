import { useState } from "react";
import { Button } from "./ui/Button";
import { CalibrateMicModal } from "./CalibrateMicModal";
import { useCalibration } from "../hooks/useCalibration";

type CalibrateButtonProps = {
  deviceId?: string;
  fullWidth?: boolean;
  // Compact mode collapses the helper line under the button — used inside
  // the assessment welcome card where vertical space is tight.
  compact?: boolean;
};

const MicIcon = ({ className }: { className?: string }) => (
  <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.7}>
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z"
    />
  </svg>
);

const CheckIcon = ({ className }: { className?: string }) => (
  <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
  </svg>
);

export function CalibrateButton({ deviceId, fullWidth, compact }: CalibrateButtonProps) {
  const calibration = useCalibration();
  const [open, setOpen] = useState(false);

  const ready = calibration.isCalibrated;

  return (
    <>
      <div className={fullWidth ? "w-full" : "inline-block"}>
        <Button
          variant={ready ? "soft" : "primary"}
          size="md"
          fullWidth={fullWidth}
          onClick={() => setOpen(true)}
          leftIcon={ready ? <CheckIcon className="w-4 h-4 text-coral" /> : <MicIcon className="w-4 h-4" />}
        >
          {ready ? "Mic calibrated · recalibrate" : "Calibrate mic"}
        </Button>
        {!compact && (
          <p
            className={`text-[11px] mt-2 leading-snug font-sans ${
              ready ? "text-coral" : "text-stone"
            }`}
          >
            {ready
              ? `Background ${calibration.ambient?.toFixed(4) ?? "—"} · threshold ${calibration.threshold.toFixed(4)}`
              : "Required before every session — teaches Aira what your room sounds like."}
          </p>
        )}
      </div>
      <CalibrateMicModal open={open} onClose={() => setOpen(false)} deviceId={deviceId} />
    </>
  );
}

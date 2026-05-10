import { motion } from "motion/react";
import type { Correction } from "../lib/session-types";

export function CorrectionCard({ correction }: { correction: Correction }) {
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.22, ease: "easeOut" }}
      className="bg-cream rounded-[var(--radius-md)] border border-line p-4 space-y-2.5"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 text-error font-mono font-bold text-base leading-none shrink-0">✗</span>
        <p className="text-stone text-sm leading-snug line-through decoration-error/40">{correction.original}</p>
      </div>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 text-coffee font-mono font-bold text-base leading-none shrink-0">✓</span>
        <p className="text-coffee text-sm font-medium leading-snug">{correction.corrected}</p>
      </div>
      <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-mono uppercase tracking-wider bg-spark/30 text-coffee border border-spark/60">
        {correction.mistakeType}
      </span>
    </motion.div>
  );
}

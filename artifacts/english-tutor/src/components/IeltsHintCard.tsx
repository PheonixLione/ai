import { motion } from "motion/react";

export type QuestionHint = {
  part: string;
  question: string;
  structure: string[];
  tips: string[];
};

const PART_LABELS: Record<string, string> = {
  part1: "Part 1",
  part2: "Part 2 — Long Turn",
  part3: "Part 3 — Discussion",
};

export function IeltsHintCard({ hint }: { hint: QuestionHint }) {
  return (
    <motion.div
      initial={{ opacity: 0, x: -20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -20 }}
      transition={{ duration: 0.25, ease: "easeOut" }}
      className="hidden md:block absolute left-5 top-1/2 -translate-y-1/2 z-20 w-64 xl:w-72 bg-cream/95 backdrop-blur-sm border border-line rounded-[var(--radius-lg)] p-4 shadow-lg shadow-coffee/5"
    >
      <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-stone mb-3">
        {PART_LABELS[hint.part] ?? "How to answer"}
      </p>

      <ol className="space-y-1.5">
        {hint.structure.map((s, i) => (
          <li key={i} className="flex gap-2 text-sm leading-snug text-coffee">
            <span className="text-coral font-mono font-bold shrink-0">{i + 1}.</span>
            <span>{s}</span>
          </li>
        ))}
      </ol>

      {hint.tips.length > 0 && (
        <div className="mt-3 pt-2.5 border-t border-line space-y-1.5">
          {hint.tips.map((t, i) => (
            <p key={i} className="text-xs text-stone italic leading-snug">
              {t}
            </p>
          ))}
        </div>
      )}
    </motion.div>
  );
}

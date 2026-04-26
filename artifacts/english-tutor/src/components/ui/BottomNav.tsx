import { motion } from "motion/react";
import type { ReactNode } from "react";

export type NavKey = "session" | "progress" | "memory";

type Item = {
  key: NavKey;
  label: string;
  icon: ReactNode;
};

const items: Item[] = [
  {
    key: "session",
    label: "Practice",
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
      </svg>
    ),
  },
  {
    key: "progress",
    label: "Progress",
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
      </svg>
    ),
  },
  {
    key: "memory",
    label: "Memory",
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25" />
      </svg>
    ),
  },
];

export function BottomNav({
  active,
  onChange,
  hidden,
}: {
  active: NavKey;
  onChange: (next: NavKey) => void;
  hidden?: boolean;
}) {
  if (hidden) return null;
  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-cream/95 backdrop-blur border-t border-line"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      aria-label="Primary"
    >
      <ul className="grid grid-cols-3 px-2 pt-1.5">
        {items.map((item) => {
          const isActive = item.key === active;
          return (
            <li key={item.key} className="relative">
              <button
                type="button"
                onClick={() => onChange(item.key)}
                className={`w-full min-h-[56px] flex flex-col items-center justify-center gap-1 transition-colors ${
                  isActive ? "text-coral" : "text-stone hover:text-coffee"
                }`}
                aria-current={isActive ? "page" : undefined}
              >
                {item.icon}
                <span className="text-[11px] font-sans font-medium tracking-wide">{item.label}</span>
                {isActive && (
                  <motion.span
                    layoutId="bottomnav-pill"
                    className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-[3px] rounded-full bg-coral"
                    transition={{ type: "spring", stiffness: 400, damping: 30 }}
                  />
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function ScenarioIcon({ scenarioKey, className }: { scenarioKey: string; className?: string }) {
  const common = { fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (scenarioKey === "job_interview") {
    return (
      <svg className={className} {...common}>
        <path d="M20 7H4a1 1 0 00-1 1v11a1 1 0 001 1h16a1 1 0 001-1V8a1 1 0 00-1-1z" />
        <path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2" />
        <path d="M3 13h18" />
      </svg>
    );
  }
  if (scenarioKey === "ielts_speaking") {
    return (
      <svg className={className} {...common}>
        <rect x="5" y="4" width="14" height="17" rx="2" />
        <path d="M9 2v3h6V2" />
        <path d="M9 12l2 2 4-4" />
      </svg>
    );
  }
  // casual_chat
  return (
    <svg className={className} {...common}>
      <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
      <path d="M8 10h.01M12 10h.01M16 10h.01" />
    </svg>
  );
}

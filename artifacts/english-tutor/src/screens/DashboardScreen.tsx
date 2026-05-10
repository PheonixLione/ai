import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { StreakWidget } from "../components/StreakWidget";
import { ActivityHeatmap } from "../components/ActivityHeatmap";
import { Card } from "../components/ui/Card";
import { ThemeToggle } from "../components/ui/ThemeToggle";
import { BottomNav } from "../components/ui/BottomNav";
import { getApiBase } from "../lib/api";
import { formatDate } from "../lib/format";
import { MemoryScreen } from "./MemoryScreen";

type SessionRow = {
  id: number;
  summary: string;
  created_at: string;
  session_id?: string | null;
  scenario?: string | null;
  // The structured V2 summary (topics_discussed, breakthroughs,
  // struggled_with, vocabulary, confidence, next_session, summary text).
  // Present for casual_chat / job_interview sessions; null for older
  // sessions or scenarios that don't generate a V2 row.
  summary_json?: Record<string, unknown> | null;
};
type MistakeType = { mistakeType: string; count: number };
type RecentError = { original_text: string; corrected_text: string; mistake_type: string; created_at: string };
type FluencyPoint = { date: string; score: number };
type ActivityDay = { date: string; count: number };
type FluencyBreakdown = {
  pace: number | null;
  sentenceLength: number | null;
  vocabulary: number | null;
};
type DashboardData = {
  totalSessions: number;
  totalCorrections: number;
  wordsLearned: number;
  sessions: SessionRow[];
  topMistakes: MistakeType[];
  recentErrors: RecentError[];
  recentSummary: string | null;
  latestFluencyScore: number | null;
  earliestFluencyScore: number | null;
  currentStreak: number;
  longestStreak: number;
  weekActivity: boolean[];
  fluencyHistory: FluencyPoint[];
  activityHistory: ActivityDay[];
  fluencyBreakdown: FluencyBreakdown | null;
  initialLevel: number | null;
};

type TabKey = "overview" | "sessions" | "mistakes" | "memory";

// ─────────────────────────────────────────────────────────────────────────────
// Cards & widgets
// ─────────────────────────────────────────────────────────────────────────────

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <Card className="p-4 sm:p-5">
      <p className="font-display-soft text-[2.25rem] sm:text-[2.5rem] leading-none text-coral tabular-nums">
        {value}
      </p>
      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-stone mt-2">{label}</p>
    </Card>
  );
}

// Fluency-from-VAD-signals stabilises after a few sessions. Below this threshold
// the assessment level (Aria's qualitative judgment after 3 questions) is a more
// honest representation of where the user actually is than one noisy fluency score.
const FLUENCY_STABILISES_AT = 3;

function FluencyCard({
  score,
  earliestScore,
  initialLevel,
  totalSessions,
}: {
  score: number | null;
  earliestScore: number | null;
  initialLevel: number | null;
  totalSessions: number;
}) {
  // Decide what number to display (the priority that fixes the "I scored 5 in
  // assessment but it shows 1" complaint):
  //   1. 3+ successful sessions AND a fluency score → use fluency score (it's stable now).
  //   2. Otherwise have an assessment level → show that, labelled clearly.
  //   3. Otherwise have only a fluency score → show it as a preliminary estimate.
  //   4. Nothing → empty placeholder.
  const useFluency = score != null && totalSessions >= FLUENCY_STABILISES_AT;
  const useInitial = !useFluency && initialLevel != null;
  const useEarlyFluency = !useFluency && !useInitial && score != null;

  if (!useFluency && !useInitial && !useEarlyFluency) {
    return (
      <Card className="p-5 space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="font-display text-coffee text-base">Your current level</h2>
          <span className="font-mono text-stone text-xs">— / 10</span>
        </div>
        <div className="h-2 rounded-full bg-line overflow-hidden" />
        <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-stone">
          <span>Beginner</span>
          <span className="text-stone">Not measured yet</span>
          <span>Advanced</span>
        </div>
        <p className="text-stone text-xs leading-relaxed pt-1">
          Complete the assessment, or your first practice session, to see your fluency level here.
        </p>
      </Card>
    );
  }

  const displayScore = (useFluency ? score : useInitial ? initialLevel : score) as number;
  const pct = ((displayScore - 1) / 9) * 100;
  const label = displayScore <= 3 ? "Beginner" : displayScore <= 6 ? "Intermediate" : "Advanced";

  const caption = useFluency
    ? `Based on your last ${totalSessions} sessions — pace, sentence length, and vocabulary range.`
    : useInitial
    ? `From your fluency assessment. Aira will refine this number after ${FLUENCY_STABILISES_AT} practice sessions.`
    : `Preliminary estimate from your first session. We'll have a clearer picture after a few more.`;

  // Trend: only show once we're using the fluency-from-sessions number.
  const improvement =
    useFluency && earliestScore != null && earliestScore !== score
      ? parseFloat((score! - earliestScore).toFixed(1))
      : null;

  // When showing the fluency number, surface the original assessment as a small reference
  // so users can connect "I started at 5, now I'm at X."
  const showInitialAsReference = useFluency && initialLevel != null && initialLevel !== displayScore;

  return (
    <Card className="p-5 space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="font-display text-coffee text-base">Your current level</h2>
        <div className="flex items-baseline gap-1">
          <span className="font-mono-tabular font-bold text-coffee text-2xl">{displayScore}</span>
          <span className="font-mono text-stone text-xs">/10</span>
        </div>
      </div>
      <div className="h-2 rounded-full bg-line overflow-hidden">
        <motion.div
          className="h-full rounded-full bg-coral"
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.7, ease: "easeOut" }}
        />
      </div>
      <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-stone">
        <span>Beginner</span>
        <span className="text-coffee font-semibold">{label}</span>
        <span>Advanced</span>
      </div>
      <p className="text-stone text-xs leading-relaxed pt-1">{caption}</p>
      {showInitialAsReference && (
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-line text-xs font-mono">
          <span className="text-stone">Started at</span>
          <span className="text-coffee font-semibold">{initialLevel} / 10</span>
        </div>
      )}
      {improvement != null && (
        <div
          className={`flex items-center gap-2 pt-1 text-xs font-mono ${
            improvement >= 0 ? "text-coral" : "text-error"
          }`}
        >
          <span className="text-base">{improvement >= 0 ? "↑" : "↓"}</span>
          <span className="font-semibold">
            {improvement >= 0 ? "+" : ""}
            {improvement} since first session
          </span>
        </div>
      )}
    </Card>
  );
}

function FluencyChart({ history }: { history: FluencyPoint[] }) {
  if (history.length < 2) {
    return (
      <Card className="p-5 space-y-2">
        <h2 className="font-display text-coffee text-base">Fluency over time</h2>
        <p className="text-sm text-stone text-center py-6">Complete at least 2 sessions to see your trend.</p>
      </Card>
    );
  }

  const W = 520;
  const H = 140;
  const padL = 28;
  const padR = 12;
  const padT = 12;
  const padB = 28;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const minScore = 1;
  const maxScore = 10;

  const toX = (i: number) => padL + (i / (history.length - 1)) * innerW;
  const toY = (s: number) => padT + innerH - ((s - minScore) / (maxScore - minScore)) * innerH;

  const linePath = history
    .map((p, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(p.score).toFixed(1)}`)
    .join(" ");

  const areaPath =
    `${linePath} L${toX(history.length - 1).toFixed(1)},${(padT + innerH).toFixed(1)} L${padL.toFixed(1)},${(padT + innerH).toFixed(1)} Z`;

  const yTicks = [1, 3, 5, 7, 10];
  const xLabels = history.length <= 6
    ? history.map((p, i) => ({ i, label: new Date(p.date).toLocaleDateString(undefined, { month: "short", day: "numeric" }) }))
    : [0, Math.floor((history.length - 1) / 2), history.length - 1].map((i) => ({
        i,
        label: new Date(history[i].date).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      }));

  return (
    <Card className="p-5 space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="font-display text-coffee text-base">Fluency over time</h2>
        <span className="font-mono text-[11px] text-stone">{history.length} sessions</span>
      </div>
      <div className="w-full overflow-hidden">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: "150px" }} aria-label="Fluency progress chart">
          <defs>
            <linearGradient id="fluencyGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-coral)" stopOpacity="0.35" />
              <stop offset="100%" stopColor="var(--color-coral)" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {yTicks.map((tick) => (
            <g key={tick}>
              <line
                x1={padL} y1={toY(tick).toFixed(1)}
                x2={W - padR} y2={toY(tick).toFixed(1)}
                stroke="var(--color-line)" strokeWidth="1"
              />
              <text
                x={padL - 4} y={toY(tick)}
                textAnchor="end" dominantBaseline="middle"
                fontSize="9" fill="var(--color-stone)"
                fontFamily="var(--font-mono)"
              >
                {tick}
              </text>
            </g>
          ))}

          <path d={areaPath} fill="url(#fluencyGrad)" />
          <path d={linePath} fill="none" stroke="var(--color-coral)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

          {history.map((p, i) => (
            <circle
              key={i}
              cx={toX(i).toFixed(1)} cy={toY(p.score).toFixed(1)}
              r="3.5" fill="var(--color-coral)" stroke="var(--color-cream)" strokeWidth="1.5"
            />
          ))}

          {xLabels.map(({ i, label }) => (
            <text
              key={i}
              x={toX(i).toFixed(1)} y={H - 4}
              textAnchor="middle" fontSize="9" fill="var(--color-stone)"
              fontFamily="var(--font-mono)"
            >
              {label}
            </text>
          ))}
        </svg>
      </div>
    </Card>
  );
}

function SkillBar({ label, score }: { label: string; score: number | null }) {
  if (score == null) return null;
  const pct = (score / 10) * 100;
  const rounded = Math.round(score * 10) / 10;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-coffee font-sans">{label}</span>
        <span className="font-mono-tabular text-xs font-bold text-coffee">{rounded}<span className="text-stone">/10</span></span>
      </div>
      <div className="h-1.5 rounded-full bg-line overflow-hidden">
        <motion.div
          className="h-full rounded-full bg-coral"
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.7, ease: "easeOut" }}
        />
      </div>
    </div>
  );
}

function SkillBreakdownCard({ breakdown }: { breakdown: FluencyBreakdown }) {
  const hasAny = breakdown.pace != null || breakdown.sentenceLength != null || breakdown.vocabulary != null;
  if (!hasAny) return null;

  return (
    <Card className="p-5 space-y-4">
      <div className="flex items-baseline justify-between">
        <h2 className="font-display text-coffee text-base">Skills breakdown</h2>
        <span className="font-mono text-[10px] uppercase tracking-wider text-stone">Last session</span>
      </div>
      <div className="space-y-3.5">
        <SkillBar label="Speaking pace" score={breakdown.pace} />
        <SkillBar label="Sentence length" score={breakdown.sentenceLength} />
        <SkillBar label="Vocabulary range" score={breakdown.vocabulary} />
      </div>
    </Card>
  );
}

function MistakeBar({ label, count, max }: { label: string; count: number; max: number }) {
  const pct = max > 0 ? Math.round((count / max) * 100) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-coffee truncate capitalize">{label}</span>
        <span className="font-mono-tabular text-xs font-semibold text-coral shrink-0">{count}×</span>
      </div>
      <div className="h-1.5 rounded-full bg-line overflow-hidden">
        <motion.div
          className="h-full rounded-full bg-coral"
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.7, ease: "easeOut" }}
        />
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Session V2 detail view
// ─────────────────────────────────────────────────────────────────────────────
// session_summaries_v2.summary_json shape (best-effort — schema is generated
// by gemini-2.0-flash so individual fields may be missing or empty arrays):
//   { session_number, date, scenario, level,
//     grammar: { weak_areas, improving_areas, mastered_areas, repeat_mistakes },
//     vocabulary: { learned_this_session, needs_repetition_soon, becoming_natural, fully_mastered },
//     fillers?: { learned_this_session, becoming_natural, fully_mastered },
//     confidence: { score, pause_frequency, sentence_length, observations },
//     session_data: { topics_discussed, questions_asked?, breakthroughs, struggled_with, funny_or_memorable_moments? },
//     next_session: { difficulty, focus_areas, vocab_to_reintroduce, vocab_to_introduce_new, fillers_to_reintroduce?, topics_to_explore?, specific_instructions },
//     summary }
//
// Helpers below render the parts that are most useful to the user. We're
// intentionally permissive — every field is read defensively so a partial
// or schema-drifted JSON still renders something instead of crashing.

function asString(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number") return String(v);
  return null;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => asString(x)).filter((x): x is string => x !== null);
}

function getSection(json: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const sec = json[key];
  if (sec && typeof sec === "object" && !Array.isArray(sec)) return sec as Record<string, unknown>;
  return null;
}

function ChipRow({ label, items, tone = "default" }: { label: string; items: string[]; tone?: "default" | "warn" | "good" }) {
  if (items.length === 0) return null;
  const chipClass =
    tone === "warn"
      ? "bg-error/10 border-error/30 text-coffee"
      : tone === "good"
      ? "bg-coral/15 border-coral/40 text-coffee"
      : "bg-spark/20 border-spark/50 text-coffee";
  return (
    <div className="space-y-1.5">
      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-stone">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item, i) => (
          <span key={i} className={`px-2 py-0.5 rounded-full text-[12px] font-sans border ${chipClass}`}>
            {item}
          </span>
        ))}
      </div>
    </div>
  );
}

function SessionV2Detail({ json }: { json: Record<string, unknown> }) {
  const summaryText = asString(json["summary"]);
  const level = asString(json["level"]);
  const sessionNumber = asString(json["session_number"]);

  const sessionData = getSection(json, "session_data");
  const topics = sessionData ? asStringArray(sessionData["topics_discussed"]) : [];
  const breakthroughs = sessionData ? asStringArray(sessionData["breakthroughs"]) : [];
  const struggled = sessionData ? asStringArray(sessionData["struggled_with"]) : [];
  const memorable = sessionData ? asStringArray(sessionData["funny_or_memorable_moments"]) : [];
  const questions = sessionData ? asStringArray(sessionData["questions_asked"]) : [];

  const grammar = getSection(json, "grammar");
  const grammarWeak = grammar ? asStringArray(grammar["weak_areas"]) : [];
  const grammarImproving = grammar ? asStringArray(grammar["improving_areas"]) : [];
  const grammarMastered = grammar ? asStringArray(grammar["mastered_areas"]) : [];
  const grammarRepeat = grammar ? asStringArray(grammar["repeat_mistakes"]) : [];

  const vocab = getSection(json, "vocabulary");
  const vocabLearned = vocab ? asStringArray(vocab["learned_this_session"]) : [];
  const vocabRepeat = vocab ? asStringArray(vocab["needs_repetition_soon"]) : [];
  const vocabNatural = vocab ? asStringArray(vocab["becoming_natural"]) : [];
  const vocabMastered = vocab ? asStringArray(vocab["fully_mastered"]) : [];

  const fillers = getSection(json, "fillers");
  const fillerLearned = fillers ? asStringArray(fillers["learned_this_session"]) : [];

  const confidence = getSection(json, "confidence");
  const confScore = confidence ? asString(confidence["score"]) : null;
  const confPace = confidence ? asString(confidence["pause_frequency"]) : null;
  const confLen = confidence ? asString(confidence["sentence_length"]) : null;
  const confNotes = confidence ? asString(confidence["observations"]) : null;

  const next = getSection(json, "next_session");
  const nextFocus = next ? asStringArray(next["focus_areas"]) : [];
  const nextDifficulty = next ? asString(next["difficulty"]) : null;
  const nextNotes = next ? asString(next["specific_instructions"]) : null;

  return (
    <div className="space-y-4">
      {summaryText && (
        <p className="font-voice text-coffee text-base leading-relaxed">{summaryText}</p>
      )}

      {(level || sessionNumber) && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          {sessionNumber && (
            <span className="px-2 py-0.5 rounded-full bg-bone border border-line text-stone">
              Session #{sessionNumber}
            </span>
          )}
          {level && (
            <span className="px-2 py-0.5 rounded-full bg-coral/10 border border-coral/30 text-coffee uppercase tracking-wider">
              {level}
            </span>
          )}
        </div>
      )}

      <ChipRow label="Topics discussed" items={topics} />
      <ChipRow label="Questions Aira asked" items={questions} />
      <ChipRow label="Breakthroughs" items={breakthroughs} tone="good" />
      <ChipRow label="Struggled with" items={struggled} tone="warn" />
      <ChipRow label="Memorable moments" items={memorable} />

      {(grammarWeak.length > 0 || grammarImproving.length > 0 || grammarMastered.length > 0 || grammarRepeat.length > 0) && (
        <div className="space-y-2 pt-1">
          <p className="font-display text-coffee text-sm">Grammar</p>
          <ChipRow label="Weak areas" items={grammarWeak} tone="warn" />
          <ChipRow label="Repeat mistakes" items={grammarRepeat} tone="warn" />
          <ChipRow label="Improving" items={grammarImproving} />
          <ChipRow label="Mastered" items={grammarMastered} tone="good" />
        </div>
      )}

      {(vocabLearned.length > 0 || vocabRepeat.length > 0 || vocabNatural.length > 0 || vocabMastered.length > 0 || fillerLearned.length > 0) && (
        <div className="space-y-2 pt-1">
          <p className="font-display text-coffee text-sm">Vocabulary & fillers</p>
          <ChipRow label="Learned this session" items={vocabLearned} tone="good" />
          <ChipRow label="Needs repetition soon" items={vocabRepeat} />
          <ChipRow label="Becoming natural" items={vocabNatural} />
          <ChipRow label="Fully mastered" items={vocabMastered} tone="good" />
          <ChipRow label="Fillers learned" items={fillerLearned} />
        </div>
      )}

      {(confScore || confPace || confLen || confNotes) && (
        <div className="space-y-1.5 pt-1">
          <p className="font-display text-coffee text-sm">Confidence</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-stone">
            {confScore && <span><span className="text-stone/70">score</span> <span className="text-coffee font-semibold">{confScore}/10</span></span>}
            {confPace && <span><span className="text-stone/70">pauses</span> <span className="text-coffee">{confPace}</span></span>}
            {confLen && <span><span className="text-stone/70">sentence length</span> <span className="text-coffee">{confLen}</span></span>}
          </div>
          {confNotes && <p className="text-coffee text-sm leading-relaxed">{confNotes}</p>}
        </div>
      )}

      {(nextFocus.length > 0 || nextDifficulty || nextNotes) && (
        <div className="space-y-1.5 pt-1 border-t border-line">
          <p className="font-display text-coffee text-sm pt-3">Next session plan</p>
          {nextDifficulty && (
            <p className="font-mono text-[11px] text-stone">
              <span className="text-stone/70">difficulty </span>
              <span className="text-coffee">{nextDifficulty}</span>
            </p>
          )}
          <ChipRow label="Focus areas" items={nextFocus} />
          {nextNotes && <p className="text-coffee text-sm leading-relaxed">{nextNotes}</p>}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Dashboard
// ─────────────────────────────────────────────────────────────────────────────

// Tab-scoped cache for the /api/dashboard payload. Survives in-app
// navigation between Home and Progress (so re-entering the dashboard
// renders instantly instead of flashing the loading spinner — a major
// contributor to the "page keeps refreshing" feeling on mobile, where
// users tap between tabs constantly). Cleared when the tab closes, and
// invalidated whenever the auth token changes (different user → must
// not see the previous user's stats). Also bumped via the version
// suffix below if the response shape changes.
const DASHBOARD_CACHE_KEY = "aria_dashboard_cache_v1";

type DashboardCacheEntry = { token: string; data: DashboardData };

function loadCachedDashboard(token: string): DashboardData | null {
  try {
    const raw = sessionStorage.getItem(DASHBOARD_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DashboardCacheEntry;
    if (parsed.token !== token) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function saveCachedDashboard(token: string, data: DashboardData): void {
  try {
    sessionStorage.setItem(
      DASHBOARD_CACHE_KEY,
      JSON.stringify({ token, data } satisfies DashboardCacheEntry),
    );
  } catch {
    // Quota exceeded / storage disabled — silently skip. The fetch path
    // still works; the only loss is the next-mount instant render.
  }
}

export function DashboardScreen({ token, onBack }: { token: string; onBack: () => void }) {
  // Prime from cache on first render so the user sees their stats
  // immediately if they were here earlier this tab session. The fetch
  // below still runs in the background to revalidate.
  const cached = typeof window !== "undefined" ? loadCachedDashboard(token) : null;
  const [data, setData] = useState<DashboardData | null>(cached);
  // No spinner if cache hit — the screen renders fully on first paint.
  // Without a cache, behaviour is identical to before: spinner → fetch.
  const [loading, setLoading] = useState(cached === null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("overview");

  useEffect(() => {
    let cancelled = false;
    // Only show the loading state when there's nothing to show. On a
    // cached re-mount we revalidate silently in the background so the
    // user never sees a flash of "Loading your progress…".
    if (data === null) {
      setLoading(true);
    }
    setError(null);

    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const params = new URLSearchParams({ tz });
    fetch(`${getApiBase()}/api/dashboard?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<DashboardData>;
      })
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setLoading(false);
          saveCachedDashboard(token, d);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          // Only surface the error if we have nothing to show. A failed
          // background revalidation while cached data is on screen is
          // not worth alarming the user about.
          if (data === null) {
            setError(err instanceof Error ? err.message : "Failed to load");
          }
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
    // `data` is intentionally NOT in deps — we use it only as a "has
    // cache?" hint at fetch start; including it would re-fire the
    // fetch every time data updates, defeating the cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const maxMistakeCount = data?.topMistakes[0]?.count ?? 1;

  const tabs: { key: TabKey; label: string }[] = [
    { key: "overview", label: "Overview" },
    { key: "sessions", label: "Sessions" },
    { key: "mistakes", label: "Mistakes" },
    { key: "memory", label: "Memory" },
  ];

  return (
    <div className="min-h-[100svh] bg-bone text-coffee flex flex-col relative overflow-x-hidden">
      <div className="relative z-10 flex flex-col flex-1 max-w-3xl mx-auto w-full px-5 md:px-8 py-6 pb-24 md:pb-10 gap-7">
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={onBack}
              aria-label="Back to session"
              className="w-11 h-11 rounded-full border border-line bg-cream text-stone hover:text-coffee hover:border-coral/40 flex items-center justify-center transition-colors shrink-0"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-stone">Your progress</p>
              <h1 className="font-display text-2xl text-coffee truncate">
                {activeTab === "memory" ? "Memory" : activeTab === "sessions" ? "Sessions" : activeTab === "mistakes" ? "Mistakes" : "Overview"}
              </h1>
            </div>
          </div>
          <ThemeToggle />
        </header>

        {loading && (
          <div className="flex-1 flex items-center justify-center gap-3 text-stone">
            <span className="w-5 h-5 border-2 border-coral border-t-transparent rounded-full animate-spin" />
            <span className="text-sm">Loading your progress…</span>
          </div>
        )}

        {error && (
          <Card className="px-5 py-4 border-error/40">
            <p className="text-error text-sm">Could not load dashboard: {error}</p>
          </Card>
        )}

        {data && !loading && (
          <>
            <div className="grid grid-cols-3 gap-3 sm:gap-4">
              <StatCard label="Sessions" value={data.totalSessions} />
              <StatCard label="Corrections" value={data.totalCorrections} />
              <StatCard label="Words learned" value={data.wordsLearned} />
            </div>

            {/* Editorial underline tabs */}
            <div className="flex gap-6 border-b border-line overflow-x-auto -mx-5 px-5 md:mx-0 md:px-0">
              {tabs.map((t) => {
                const active = activeTab === t.key;
                return (
                  <button
                    key={t.key}
                    onClick={() => setActiveTab(t.key)}
                    className="relative pb-3 text-sm font-semibold transition-colors min-h-[44px] shrink-0"
                  >
                    <span className={active ? "text-coffee" : "text-stone hover:text-coffee"}>{t.label}</span>
                    {active && (
                      <motion.span
                        layoutId="dashboard-tab-underline"
                        className="absolute -bottom-[1px] left-0 right-0 h-[2px] bg-coral rounded-full"
                        transition={{ type: "spring", stiffness: 500, damping: 35 }}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <AnimatePresence mode="wait">
              {activeTab === "overview" && (
                <motion.div
                  key="overview"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18 }}
                  className="space-y-5"
                >
                  <div className="flex justify-center">
                    <StreakWidget
                      currentStreak={data.currentStreak}
                      longestStreak={data.longestStreak}
                      weekActivity={data.weekActivity}
                    />
                  </div>

                  {data.activityHistory && data.activityHistory.length > 0 && (
                    <ActivityHeatmap activityHistory={data.activityHistory} />
                  )}

                  <FluencyCard
                    score={data.latestFluencyScore ?? null}
                    earliestScore={data.earliestFluencyScore ?? null}
                    initialLevel={data.initialLevel ?? null}
                    totalSessions={data.totalSessions}
                  />

                  {data.fluencyBreakdown != null && (
                    <SkillBreakdownCard breakdown={data.fluencyBreakdown} />
                  )}

                  <FluencyChart history={data.fluencyHistory ?? []} />

                  {data.recentSummary ? (
                    <Card className="p-5 space-y-3">
                      <div className="flex items-baseline gap-2">
                        <h2 className="font-display text-coffee text-base">Most recent session</h2>
                        {data.sessions[0] && (
                          <span className="ml-auto font-mono text-[11px] text-stone">{formatDate(data.sessions[0].created_at)}</span>
                        )}
                      </div>
                      <p className="font-voice text-coffee text-lg leading-relaxed">
                        {data.recentSummary}
                      </p>
                    </Card>
                  ) : (
                    <Card className="p-6 text-center text-stone text-sm">
                      No sessions yet — start one to see your progress here.
                    </Card>
                  )}

                  {data.topMistakes.length > 0 && (
                    <Card className="p-5 space-y-4">
                      <h2 className="font-display text-coffee text-base">Mistake breakdown</h2>
                      <div className="space-y-3">
                        {data.topMistakes.slice(0, 5).map((m) => (
                          <MistakeBar key={m.mistakeType} label={m.mistakeType} count={m.count} max={maxMistakeCount} />
                        ))}
                      </div>
                    </Card>
                  )}

                  {data.recentErrors.length > 0 && (
                    <Card className="p-5 space-y-3">
                      <h2 className="font-display text-coffee text-base">Recent corrections</h2>
                      <div className="space-y-3">
                        {data.recentErrors.slice(0, 5).map((e, i) => (
                          <div key={i} className="rounded-[var(--radius-md)] bg-bone border border-line p-3.5 space-y-2">
                            <div className="flex items-start gap-2">
                              <span className="text-error font-mono font-bold text-sm shrink-0">✗</span>
                              <p className="text-stone text-sm leading-snug line-through decoration-error/40">{e.original_text}</p>
                            </div>
                            <div className="flex items-start gap-2">
                              <span className="text-coffee font-mono font-bold text-sm shrink-0">✓</span>
                              <p className="text-coffee text-sm leading-snug font-medium">{e.corrected_text}</p>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-spark/30 text-coffee border border-spark/60">
                                {e.mistake_type}
                              </span>
                              <span className="font-mono text-[10px] text-stone">{formatDate(e.created_at)}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </Card>
                  )}
                </motion.div>
              )}

              {activeTab === "sessions" && (
                <motion.div
                  key="sessions"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18 }}
                  className="space-y-3"
                >
                  {data.sessions.length === 0 ? (
                    <Card className="p-8 text-center text-stone text-sm">No sessions recorded yet.</Card>
                  ) : (
                    data.sessions.map((s) => (
                      <Card key={s.id} className="p-5 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-[10px] uppercase tracking-wider text-coral">Session</span>
                            <span className="font-mono-tabular text-coffee text-sm font-semibold">#{s.id}</span>
                            {s.scenario && (
                              <span className="font-mono text-[10px] uppercase tracking-wider text-stone">
                                · {s.scenario.replace(/_/g, " ")}
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[11px] text-stone">{formatDate(s.created_at)}</span>
                        </div>
                        {/* Prefer the structured V2 breakdown when present —
                            topics, breakthroughs, vocab, confidence, next-
                            session plan. Fall back to the V1 coaching note
                            (gemini-2.0-flash text or the mechanical filler
                            text if the AI generation failed) for older
                            sessions or scenarios that don't generate V2. */}
                        {s.summary_json ? (
                          <SessionV2Detail json={s.summary_json} />
                        ) : (
                          <p className="font-voice text-coffee text-base leading-relaxed">{s.summary}</p>
                        )}
                      </Card>
                    ))
                  )}
                </motion.div>
              )}

              {activeTab === "mistakes" && (
                <motion.div
                  key="mistakes"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18 }}
                  className="space-y-5"
                >
                  {data.topMistakes.length === 0 ? (
                    <Card className="p-8 text-center text-stone text-sm">No grammar corrections recorded yet.</Card>
                  ) : (
                    <>
                      <Card className="p-5 space-y-4">
                        <h2 className="font-display text-coffee text-base">Mistakes by category</h2>
                        <div className="space-y-3.5">
                          {data.topMistakes.map((m) => (
                            <MistakeBar key={m.mistakeType} label={m.mistakeType} count={m.count} max={maxMistakeCount} />
                          ))}
                        </div>
                      </Card>

                      <Card className="p-5 space-y-3">
                        <h2 className="font-display text-coffee text-base">All corrections</h2>
                        <div className="space-y-3">
                          {data.recentErrors.map((e, i) => (
                            <div key={i} className="rounded-[var(--radius-md)] bg-bone border border-line p-3.5 space-y-2">
                              <div className="flex items-start gap-2">
                                <span className="text-error font-mono font-bold text-sm shrink-0">✗</span>
                                <p className="text-stone text-sm leading-snug line-through decoration-error/40">{e.original_text}</p>
                              </div>
                              <div className="flex items-start gap-2">
                                <span className="text-coffee font-mono font-bold text-sm shrink-0">✓</span>
                                <p className="text-coffee text-sm leading-snug font-medium">{e.corrected_text}</p>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-spark/30 text-coffee border border-spark/60">
                                  {e.mistake_type}
                                </span>
                                <span className="font-mono text-[10px] text-stone">{formatDate(e.created_at)}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </Card>
                    </>
                  )}
                </motion.div>
              )}

              {activeTab === "memory" && (
                <motion.div
                  key="memory"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18 }}
                >
                  <MemoryScreen token={token} />
                </motion.div>
              )}
            </AnimatePresence>
          </>
        )}
      </div>

      <BottomNav
        active={activeTab === "memory" ? "memory" : "progress"}
        onChange={(next) => {
          if (next === "session") {
            onBack();
          } else if (next === "memory") {
            setActiveTab("memory");
          } else {
            setActiveTab("overview");
          }
        }}
      />
    </div>
  );
}

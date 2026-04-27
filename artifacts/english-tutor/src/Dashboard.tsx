import { useEffect, useState, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import { StreakWidget } from "./components/StreakWidget";
import { ActivityHeatmap } from "./components/ActivityHeatmap";
import { Card } from "./components/ui/Card";
import { Button } from "./components/ui/Button";
import { ThemeToggle } from "./components/ui/ThemeToggle";
import { BottomNav } from "./components/ui/BottomNav";

const API_ORIGIN = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "")
  ?? `${window.location.protocol}//${window.location.host}`;

function getApiBase(): string {
  return API_ORIGIN;
}

type SessionRow = { id: number; summary: string; created_at: string };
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
};

type TabKey = "overview" | "sessions" | "mistakes" | "memory";

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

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

function FluencyCard({ score, earliestScore }: { score: number; earliestScore: number | null }) {
  const pct = ((score - 1) / 9) * 100;
  const label = score <= 3 ? "Beginner" : score <= 6 ? "Intermediate" : "Advanced";
  const improvement = earliestScore != null && earliestScore !== score
    ? parseFloat((score - earliestScore).toFixed(1))
    : null;

  return (
    <Card className="p-5 space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="font-display text-coffee text-base">Your current level</h2>
        <div className="flex items-baseline gap-1">
          <span className="font-mono-tabular font-bold text-coffee text-2xl">{score}</span>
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
      {improvement != null && (
        <div className={`flex items-center gap-2 pt-2 border-t border-line text-xs font-mono ${improvement >= 0 ? "text-coral" : "text-error"}`}>
          <span className="text-base">{improvement >= 0 ? "↑" : "↓"}</span>
          <span className="font-semibold">{improvement >= 0 ? "+" : ""}{improvement} since first session</span>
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
// Memory tab — same data flow, restyled
// ─────────────────────────────────────────────────────────────────────────────

type MemoryEntry = { key: string; value: string };
type SummaryEntry = { id: number; summary: string; created_at: string };
type VocabEntry = {
  word: string;
  definition: string | null;
  example_sentence: string | null;
  category: string | null;
  difficulty: string | null;
  taught_at: string;
};

function MemoryTab({ token }: { token: string }) {
  const apiBase = getApiBase();
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [summaries, setSummaries] = useState<SummaryEntry[]>([]);
  const [vocabulary, setVocabulary] = useState<VocabEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [expandedSummaryId, setExpandedSummaryId] = useState<number | null>(null);
  const [expandedWord, setExpandedWord] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [confirmDeleteSummaryId, setConfirmDeleteSummaryId] = useState<number | null>(null);

  const authHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const refresh = useCallback(() => {
    setLoading(true);
    setFetchError(null);
    Promise.all([
      fetch(`${apiBase}/api/memories`, { headers: authHeaders }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<{ memories: MemoryEntry[] }>; }),
      fetch(`${apiBase}/api/memories/summaries`, { headers: authHeaders }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<{ summaries: SummaryEntry[] }>; }),
      fetch(`${apiBase}/api/vocabulary`, { headers: authHeaders }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<{ vocabulary: VocabEntry[] }>; }),
    ]).then(([m, s, v]) => {
      setMemories(m.memories ?? []);
      setSummaries(s.summaries ?? []);
      setVocabulary(v.vocabulary ?? []);
      setLoading(false);
    }).catch((err: unknown) => {
      setFetchError(err instanceof Error ? err.message : "Failed to load memory");
      setLoading(false);
    });
  }, [apiBase, token]);

  useEffect(() => { refresh(); }, [refresh]);

  async function handleSaveEdit(key: string) {
    setActionError(null);
    const res = await fetch(`${apiBase}/api/memories/${encodeURIComponent(key)}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ value: editValue }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as Record<string, unknown>;
      setActionError((body.error as string) ?? `Failed to save (HTTP ${res.status})`);
      return;
    }
    setEditingKey(null);
    refresh();
  }

  async function handleDeleteMemory(key: string) {
    setActionError(null);
    const res = await fetch(`${apiBase}/api/memories/${encodeURIComponent(key)}`, { method: "DELETE", headers: authHeaders });
    if (!res.ok) {
      setActionError(`Failed to delete memory (HTTP ${res.status})`);
      return;
    }
    setConfirmDeleteKey(null);
    refresh();
  }

  async function handleDeleteSummary(id: number) {
    setActionError(null);
    const res = await fetch(`${apiBase}/api/memories/summaries/${id}`, { method: "DELETE", headers: authHeaders });
    if (!res.ok) {
      setActionError(`Failed to delete summary (HTTP ${res.status})`);
      return;
    }
    setConfirmDeleteSummaryId(null);
    refresh();
  }

  return (
    <div className="space-y-5">
      <div className="flex items-baseline justify-between">
        <h2 className="font-mono text-[10px] uppercase tracking-[0.18em] text-stone">Memory</h2>
        <button
          onClick={refresh}
          className="font-mono text-[11px] text-stone hover:text-coffee transition-colors flex items-center gap-1.5 min-h-[36px] px-2"
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          Refresh
        </button>
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2 py-10 text-stone text-sm">
          <span className="w-4 h-4 border-2 border-coral border-t-transparent rounded-full animate-spin" />
          Loading memory…
        </div>
      )}

      {fetchError && (
        <div className="bg-error/10 border border-error/30 rounded-[var(--radius-md)] px-4 py-3 text-error text-sm">
          Could not load memory: {fetchError}
        </div>
      )}

      {actionError && (
        <div className="bg-amber/15 border border-amber/40 rounded-[var(--radius-md)] px-4 py-3 text-coffee text-sm flex items-center justify-between gap-2">
          <span>{actionError}</span>
          <button onClick={() => setActionError(null)} className="text-stone hover:text-coffee text-xs min-h-[32px] px-2">Dismiss</button>
        </div>
      )}

      {!loading && !fetchError && (
        <Card className="p-5 space-y-3">
          <div className="flex items-baseline justify-between">
            <h3 className="font-display text-coffee text-base">Vocabulary you've learned</h3>
            {vocabulary.length > 0 && (
              <span className="font-mono text-[11px] text-stone">
                {vocabulary.length} word{vocabulary.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
          {vocabulary.length === 0 ? (
            <p className="text-sm text-stone text-center py-6">
              No words yet — Aria will introduce one each session as you practice.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {vocabulary.map((v) => {
                const isOpen = expandedWord === v.word;
                return (
                  <div key={v.word} className="w-full sm:w-auto">
                    <button
                      onClick={() => setExpandedWord(isOpen ? null : v.word)}
                      className={`px-3 py-1.5 rounded-full text-sm font-voice transition-colors min-h-[36px] ${
                        isOpen
                          ? "bg-coral text-bone"
                          : "bg-bone border border-line text-coffee hover:border-coral"
                      }`}
                    >
                      {v.word}
                    </button>
                    <AnimatePresence>
                      {isOpen && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.18 }}
                          className="mt-2 w-full sm:w-[320px] rounded-[var(--radius-md)] bg-bone border border-line p-3 space-y-2 overflow-hidden"
                        >
                          {v.definition && (
                            <p className="text-sm text-coffee leading-snug">{v.definition}</p>
                          )}
                          {v.example_sentence && (
                            <p className="text-xs text-stone italic leading-snug">
                              "{v.example_sentence}"
                            </p>
                          )}
                          <p className="font-mono text-[10px] uppercase tracking-wider text-stone pt-1 border-t border-line">
                            Learned {formatDate(v.taught_at)}
                          </p>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {!loading && !fetchError && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card className="p-5 space-y-3">
            <h3 className="font-display text-coffee text-base">What Aria remembers</h3>
            {memories.length === 0 ? (
              <p className="text-sm text-stone text-center py-6">No memories saved yet.</p>
            ) : (
              <div className="space-y-2">
                {memories.map((m) => (
                  <div key={m.key} className="rounded-[var(--radius-md)] bg-bone border border-line p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-coral">{m.key.replace(/_/g, " ")}</span>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => { setEditingKey(m.key); setEditValue(m.value); }}
                          className="text-xs text-stone hover:text-coffee transition-colors px-2 py-1 rounded-md min-h-[32px]"
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => setConfirmDeleteKey(m.key)}
                          className="text-xs text-stone hover:text-error transition-colors px-2 py-1 rounded-md min-h-[32px]"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    {editingKey === m.key ? (
                      <div className="flex gap-2">
                        <input
                          className="flex-1 bg-cream border border-line rounded-[var(--radius-sm)] px-3 py-2 text-sm text-coffee focus:outline-none focus:border-coral focus:ring-2 focus:ring-coral/20"
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") handleSaveEdit(m.key); if (e.key === "Escape") setEditingKey(null); }}
                          autoFocus
                        />
                        <Button size="sm" onClick={() => handleSaveEdit(m.key)}>Save</Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditingKey(null)}>Cancel</Button>
                      </div>
                    ) : (
                      <p className="font-voice text-coffee text-base leading-snug">{m.value}</p>
                    )}
                    {confirmDeleteKey === m.key && (
                      <div className="flex items-center gap-2 pt-2 border-t border-line">
                        <span className="text-xs text-stone flex-1">Remove this memory?</span>
                        <Button size="sm" variant="danger" onClick={() => handleDeleteMemory(m.key)}>Remove</Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteKey(null)}>Cancel</Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card className="p-5 space-y-3">
            <h3 className="font-display text-coffee text-base">Session history</h3>
            {summaries.length === 0 ? (
              <p className="text-sm text-stone text-center py-6">No session summaries yet.</p>
            ) : (
              <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
                {summaries.map((s) => (
                  <div key={s.id} className="rounded-[var(--radius-md)] bg-bone border border-line p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        onClick={() => setExpandedSummaryId(expandedSummaryId === s.id ? null : s.id)}
                        className="flex items-center gap-2 text-left flex-1 min-w-0 min-h-[32px]"
                      >
                        <svg
                          className={`w-3.5 h-3.5 text-stone shrink-0 transition-transform ${expandedSummaryId === s.id ? "rotate-90" : ""}`}
                          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                        <span className="font-mono text-[11px] text-stone">{formatDate(s.created_at)}</span>
                      </button>
                      <button
                        onClick={() => setConfirmDeleteSummaryId(s.id)}
                        className="text-xs text-stone hover:text-error transition-colors px-2 py-1 rounded-md min-h-[32px] shrink-0"
                      >
                        Delete
                      </button>
                    </div>
                    <AnimatePresence>
                      {expandedSummaryId === s.id && (
                        <motion.p
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.2 }}
                          className="font-voice text-coffee text-base leading-relaxed pl-5 overflow-hidden"
                                                 >
                          {s.summary}
                        </motion.p>
                      )}
                    </AnimatePresence>
                    {confirmDeleteSummaryId === s.id && (
                      <div className="flex items-center gap-2 pt-2 border-t border-line">
                        <span className="text-xs text-stone flex-1">Delete this summary?</span>
                        <Button size="sm" variant="danger" onClick={() => handleDeleteSummary(s.id)}>Delete</Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteSummaryId(null)}>Cancel</Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Dashboard
// ─────────────────────────────────────────────────────────────────────────────

export default function Dashboard({ token, onBack }: { token: string; onBack: () => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("overview");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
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
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load");
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [token]);

  const maxMistakeCount = data?.topMistakes[0]?.count ?? 1;

  const tabs: { key: TabKey; label: string }[] = [
    { key: "overview", label: "Overview" },
    { key: "sessions", label: "Sessions" },
    { key: "mistakes", label: "Mistakes" },
    { key: "memory", label: "Memory" },
  ];

  return (
    <div className="min-h-[100dvh] bg-bone text-coffee flex flex-col relative overflow-x-hidden">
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

                  {data.latestFluencyScore != null && (
                    <FluencyCard score={data.latestFluencyScore} earliestScore={data.earliestFluencyScore ?? null} />
                  )}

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
                      <Card key={s.id} className="p-5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] uppercase tracking-wider text-coral">Session</span>
                            <span className="font-mono-tabular text-coffee text-sm font-semibold">#{s.id}</span>
                          </div>
                          <span className="font-mono text-[11px] text-stone">{formatDate(s.created_at)}</span>
                        </div>
                        <p className="font-voice text-coffee text-base leading-relaxed">{s.summary}</p>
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
                  <MemoryTab token={token} />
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

import { useEffect, useState } from "react";
import { StreakWidget } from "./components/StreakWidget";
import { ActivityHeatmap } from "./components/ActivityHeatmap";

function getApiBase(): string {
  return `${window.location.protocol}//${window.location.host}`;
}

type SessionRow = {
  id: number;
  summary: string;
  created_at: string;
};

type MistakeType = {
  mistakeType: string;
  count: number;
};

type RecentError = {
  original_text: string;
  corrected_text: string;
  mistake_type: string;
  created_at: string;
};

type FluencyPoint = {
  date: string;
  score: number;
};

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

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function StatCard({ label, value, icon }: { label: string; value: string | number; icon: React.ReactNode }) {
  return (
    <div className="bg-white/5 border border-white/10 rounded-2xl p-5 flex items-center gap-4">
      <div className="w-11 h-11 rounded-xl bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center shrink-0 text-indigo-300">
        {icon}
      </div>
      <div className="min-w-0">
        <p className="text-2xl font-bold text-white leading-none">{value}</p>
        <p className="text-xs text-indigo-300/70 mt-1 font-medium">{label}</p>
      </div>
    </div>
  );
}

function FluencyCard({ score, earliestScore }: { score: number; earliestScore: number | null }) {
  const pct = ((score - 1) / 9) * 100;
  const label =
    score <= 3 ? "Beginner" :
    score <= 6 ? "Intermediate" :
    "Advanced";
  const color =
    score <= 3 ? "from-rose-500 to-orange-500" :
    score <= 6 ? "from-amber-500 to-yellow-400" :
    "from-emerald-500 to-teal-400";

  const improvement = earliestScore != null && earliestScore !== score
    ? parseFloat((score - earliestScore).toFixed(1))
    : null;

  return (
    <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-white">Your Current Level</h2>
        <div className="flex items-baseline gap-1">
          <span className="text-2xl font-bold text-white">{score}</span>
          <span className="text-xs text-white/40">/10</span>
        </div>
      </div>
      <div className="h-3 rounded-full bg-white/10 overflow-hidden">
        <div
          className={`h-full rounded-full bg-gradient-to-r ${color} transition-all duration-700`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex items-center justify-between text-xs text-white/50">
        <span>Beginner</span>
        <span className={`font-semibold ${score <= 3 ? "text-rose-400" : score <= 6 ? "text-amber-400" : "text-emerald-400"}`}>
          {label}
        </span>
        <span>Advanced</span>
      </div>
      {improvement != null && (
        <div className={`flex items-center gap-2 pt-1 border-t border-white/10 ${improvement >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
          <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            {improvement >= 0
              ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
              : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 17h8m0 0V9m0 8l-8-8-4 4-6-6" />
            }
          </svg>
          <span className="text-xs font-semibold">
            {improvement >= 0 ? "+" : ""}{improvement} points since your first session
          </span>
        </div>
      )}
    </div>
  );
}

function FluencyChart({ history }: { history: FluencyPoint[] }) {
  if (history.length < 2) {
    return (
      <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-2">
        <h2 className="text-sm font-semibold text-white">Fluency Over Time</h2>
        <p className="text-sm text-white/40 text-center py-4">
          Complete at least 2 sessions with a fluency score to see your trend.
        </p>
      </div>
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
    <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-white">Fluency Over Time</h2>
        <span className="text-xs text-white/40">{history.length} sessions</span>
      </div>
      <div className="w-full overflow-hidden">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: "140px" }} aria-label="Fluency progress chart">
          <defs>
            <linearGradient id="fluencyGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#818cf8" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#818cf8" stopOpacity="0.03" />
            </linearGradient>
          </defs>

          {yTicks.map((tick) => (
            <g key={tick}>
              <line
                x1={padL} y1={toY(tick).toFixed(1)}
                x2={W - padR} y2={toY(tick).toFixed(1)}
                stroke="rgba(255,255,255,0.07)" strokeWidth="1"
              />
              <text
                x={padL - 4} y={toY(tick)}
                textAnchor="end" dominantBaseline="middle"
                fontSize="9" fill="rgba(255,255,255,0.3)"
              >
                {tick}
              </text>
            </g>
          ))}

          <path d={areaPath} fill="url(#fluencyGrad)" />
          <path d={linePath} fill="none" stroke="#818cf8" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

          {history.map((p, i) => (
            <circle
              key={i}
              cx={toX(i).toFixed(1)} cy={toY(p.score).toFixed(1)}
              r="3.5" fill="#818cf8" stroke="rgba(15,23,42,0.8)" strokeWidth="1.5"
            />
          ))}

          {xLabels.map(({ i, label }) => (
            <text
              key={i}
              x={toX(i).toFixed(1)} y={H - 4}
              textAnchor="middle" fontSize="9" fill="rgba(255,255,255,0.35)"
            >
              {label}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}

function SkillBar({ label, score, color }: { label: string; score: number | null; color: string }) {
  if (score == null) return null;
  const pct = ((score - 0) / 10) * 100;
  const rounded = Math.round(score * 10) / 10;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-white/80 font-medium">{label}</span>
        <span className="text-xs font-bold text-white/60 tabular-nums">{rounded}<span className="text-white/30">/10</span></span>
      </div>
      <div className="h-2.5 rounded-full bg-white/10 overflow-hidden">
        <div
          className={`h-full rounded-full bg-gradient-to-r ${color} transition-all duration-700`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function SkillBreakdownCard({ breakdown }: { breakdown: FluencyBreakdown }) {
  const hasAny = breakdown.pace != null || breakdown.sentenceLength != null || breakdown.vocabulary != null;
  if (!hasAny) return null;

  return (
    <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-4">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold text-white">Skills Breakdown</h2>
        <span className="ml-auto text-xs text-white/30">from last session</span>
      </div>
      <div className="space-y-3.5">
        <SkillBar label="Speaking Pace" score={breakdown.pace} color="from-sky-500 to-cyan-400" />
        <SkillBar label="Sentence Length" score={breakdown.sentenceLength} color="from-violet-500 to-purple-400" />
        <SkillBar label="Vocabulary Range" score={breakdown.vocabulary} color="from-emerald-500 to-teal-400" />
      </div>
    </div>
  );
}
      </div>
    </div>
  );
}

function MistakeBar({ label, count, max }: { label: string; count: number; max: number }) {
  const pct = max > 0 ? Math.round((count / max) * 100) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-white/80 truncate capitalize">{label}</span>
        <span className="text-xs font-semibold text-indigo-300 shrink-0 tabular-nums">{count}×</span>
      </div>
      <div className="h-2.5 rounded-full bg-white/10 overflow-hidden">
        <div
          className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-all duration-700"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export default function Dashboard({ token, onBack }: { token: string; onBack: () => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "sessions" | "mistakes">("overview");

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

  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 relative overflow-x-hidden">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-violet-600/10 rounded-full blur-3xl" />
      </div>

      <div className="relative z-10 flex flex-col flex-1 max-w-3xl mx-auto w-full px-4 py-6 gap-6">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="w-10 h-10 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-white/60 hover:text-white transition-all"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <div>
            <h1 className="text-xl font-bold text-white">My Progress</h1>
            <p className="text-indigo-300/70 text-xs">Your Coach Aria training history</p>
          </div>
        </div>

        {loading && (
          <div className="flex-1 flex items-center justify-center gap-3 text-indigo-300/60">
            <div className="w-5 h-5 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin" />
            <span className="text-sm">Loading your progress...</span>
          </div>
        )}

        {error && (
          <div className="bg-red-500/10 border border-red-500/25 rounded-2xl px-5 py-4 text-red-300 text-sm">
            Could not load dashboard: {error}
          </div>
        )}

        {data && !loading && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <StatCard
                label="Sessions Completed"
                value={data.totalSessions}
                icon={
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25" />
                  </svg>
                }
              />
              <StatCard
                label="Grammar Corrections"
                value={data.totalCorrections}
                icon={
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10" />
                  </svg>
                }
              />
              <StatCard
                label="Words Learned"
                value={data.wordsLearned}
                icon={
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4.26 10.147a60.438 60.438 0 00-.491 6.347A48.63 48.63 0 0112 20.904a48.63 48.63 0 018.232-4.41 60.46 60.46 0 00-.491-6.347m-15.482 0a50.636 50.636 0 00-2.658-.813A59.906 59.906 0 0112 3.493a59.903 59.903 0 0110.399 5.84c-.896.248-1.783.52-2.658.814m-15.482 0A50.717 50.717 0 0112 13.489a50.702 50.702 0 017.74-3.342M6.75 15a.75.75 0 100-1.5.75.75 0 000 1.5zm0 0v-3.675A55.378 55.378 0 0112 8.443m-7.007 11.55A5.981 5.981 0 006.75 15.75v-1.5" />
                  </svg>
                }
              />
            </div>

            <div className="flex rounded-xl bg-black/20 p-1 gap-1">
              {(["overview", "sessions", "mistakes"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-all duration-200 capitalize ${
                    activeTab === tab
                      ? "bg-indigo-600 text-white shadow-md"
                      : "text-white/50 hover:text-white/80"
                  }`}
                >
                  {tab === "overview" ? "Overview" : tab === "sessions" ? "Sessions" : "Mistakes"}
                </button>
              ))}
            </div>

            {activeTab === "overview" && (
              <div className="space-y-4">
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
                  <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-3">
                    <div className="flex items-center gap-2">
                      <div className="w-2 h-2 rounded-full bg-emerald-400" />
                      <h2 className="text-sm font-semibold text-white">Most Recent Session</h2>
                      {data.sessions[0] && (
                        <span className="ml-auto text-xs text-indigo-300/60">{formatDate(data.sessions[0].created_at)}</span>
                      )}
                    </div>
                    <p className="text-sm text-white/70 leading-relaxed">{data.recentSummary}</p>
                  </div>
                ) : (
                  <div className="bg-white/5 border border-white/10 rounded-2xl p-5 text-center text-white/40 text-sm">
                    No sessions yet — start a session to see your progress here!
                  </div>
                )}

                {data.topMistakes.length > 0 && (
                  <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-4">
                    <h2 className="text-sm font-semibold text-white">Grammar Mistake Breakdown</h2>
                    <div className="space-y-3">
                      {data.topMistakes.slice(0, 5).map((m) => (
                        <MistakeBar
                          key={m.mistakeType}
                          label={m.mistakeType}
                          count={m.count}
                          max={maxMistakeCount}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {data.recentErrors.length > 0 && (
                  <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-3">
                    <h2 className="text-sm font-semibold text-white">Recent Corrections</h2>
                    <div className="space-y-3">
                      {data.recentErrors.slice(0, 5).map((e, i) => (
                        <div key={i} className="rounded-xl bg-white/5 border border-white/10 p-3.5 space-y-2">
                          <div className="flex items-start gap-2">
                            <span className="text-red-400 text-sm font-bold shrink-0">✗</span>
                            <p className="text-red-300/90 text-sm leading-snug">{e.original_text}</p>
                          </div>
                          <div className="flex items-start gap-2">
                            <span className="text-emerald-400 text-sm font-bold shrink-0">✓</span>
                            <p className="text-emerald-300 text-sm leading-snug">{e.corrected_text}</p>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-block px-2 py-0.5 rounded-full text-xs bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-medium capitalize">
                              {e.mistake_type}
                            </span>
                            <span className="text-xs text-white/30">{formatDate(e.created_at)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === "sessions" && (
              <div className="space-y-3">
                {data.sessions.length === 0 ? (
                  <div className="bg-white/5 border border-white/10 rounded-2xl p-8 text-center text-white/40 text-sm">
                    No sessions recorded yet.
                  </div>
                ) : (
                  data.sessions.map((s) => (
                    <div key={s.id} className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 rounded-full bg-indigo-400 shrink-0" />
                          <span className="text-xs font-semibold text-indigo-300">Session #{s.id}</span>
                        </div>
                        <span className="text-xs text-white/40">{formatDate(s.created_at)}</span>
                      </div>
                      <p className="text-sm text-white/70 leading-relaxed">{s.summary}</p>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === "mistakes" && (
              <div className="space-y-4">
                {data.topMistakes.length === 0 ? (
                  <div className="bg-white/5 border border-white/10 rounded-2xl p-8 text-center text-white/40 text-sm">
                    No grammar corrections recorded yet.
                  </div>
                ) : (
                  <>
                    <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-4">
                      <h2 className="text-sm font-semibold text-white">Mistakes by Category</h2>
                      <div className="space-y-3.5">
                        {data.topMistakes.map((m) => (
                          <MistakeBar
                            key={m.mistakeType}
                            label={m.mistakeType}
                            count={m.count}
                            max={maxMistakeCount}
                          />
                        ))}
                      </div>
                    </div>

                    <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-3">
                      <h2 className="text-sm font-semibold text-white">All Corrections</h2>
                      <div className="space-y-3">
                        {data.recentErrors.map((e, i) => (
                          <div key={i} className="rounded-xl bg-white/5 border border-white/10 p-3.5 space-y-2">
                            <div className="flex items-start gap-2">
                              <span className="text-red-400 text-sm font-bold shrink-0">✗</span>
                              <p className="text-red-300/90 text-sm leading-snug">{e.original_text}</p>
                            </div>
                            <div className="flex items-start gap-2">
                              <span className="text-emerald-400 text-sm font-bold shrink-0">✓</span>
                              <p className="text-emerald-300 text-sm leading-snug">{e.corrected_text}</p>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-block px-2 py-0.5 rounded-full text-xs bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-medium capitalize">
                                {e.mistake_type}
                              </span>
                              <span className="text-xs text-white/30">{formatDate(e.created_at)}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

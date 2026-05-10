import { useCallback, useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Card } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { getApiBase } from "../lib/api";
import { formatDate } from "../lib/format";

// ─────────────────────────────────────────────────────────────────────────────
// MemoryScreen — what Aira remembers, plus session summaries and the
// vocabulary the user has been taught. Rendered as the "memory" tab inside
// DashboardScreen. Data flow + restyling unchanged from the previous
// in-Dashboard MemoryTab.
// ─────────────────────────────────────────────────────────────────────────────

type MemoryEntry = { key: string; value: string; updated_at?: string | null };
type SummaryEntry = { id: number; summary: string; created_at: string };
type VocabEntry = {
  word: string;
  definition: string | null;
  example_sentence: string | null;
  category: string | null;
  difficulty: string | null;
  taught_at: string;
};

export function MemoryScreen({ token }: { token: string }) {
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
    // authHeaders is stable per render; refresh's identity is gated by token + apiBase
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
              No words yet — Aira will introduce one each session as you practice.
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
            <h3 className="font-display text-coffee text-base">What Aira remembers</h3>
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
                      <>
                        <p className="font-voice text-coffee text-base leading-snug">{m.value}</p>
                        {m.updated_at && (
                          <p className="font-mono text-[10px] uppercase tracking-wider text-stone">
                            Saved {formatDate(m.updated_at)}
                          </p>
                        )}
                      </>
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

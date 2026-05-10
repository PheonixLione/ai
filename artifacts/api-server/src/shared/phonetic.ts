// Phonetic similarity helpers for cross-checking model-claimed grammar
// mistakes against Gemini's inputTranscription ASR. Pure functions, no deps.
//
// Why phonetic and not just token overlap: when the user says "how yours
// going", the model often "upgrades" it to "how's yours going" and triggers a
// drill on a non-mistake. The ASR may also misspell the same utterance as
// "how your is going". A token-overlap check fails in both directions; a
// phonetic-code check passes both as the same sound.

// ── Metaphone (Lawrence Philips, 1990) ─────────────────────────────────────
// English phonetic encoding. Strips vowels (except leading), collapses
// equivalent consonant clusters (PH→F, GH silent, TH→0, etc). Two words that
// "sound alike" map to the same code. Caps output at 6 chars — enough for
// sentence-level token comparison without false collisions.
export function metaphone(word: string): string {
  if (!word) return "";
  let w = word.toUpperCase().replace(/[^A-Z]/g, "");
  if (!w) return "";

  // Drop duplicate adjacent letters except 'C' (which has its own rules).
  w = w.replace(/([^C])\1+/g, "$1");

  // Initial silent-letter transformations.
  if (/^(AE|GN|KN|PN|WR)/.test(w)) w = w.slice(1);
  if (w[0] === "X") w = "S" + w.slice(1);
  if (/^WH/.test(w)) w = "W" + w.slice(2);

  const isVowel = (c: string): boolean => "AEIOU".includes(c);
  const len = w.length;
  let out = "";
  let i = 0;

  while (i < len && out.length < 6) {
    const c = w[i];
    const next = i + 1 < len ? w[i + 1] : "";
    const prev = i > 0 ? w[i - 1] : "";
    const next2 = i + 2 < len ? w[i + 2] : "";

    switch (c) {
      case "A":
      case "E":
      case "I":
      case "O":
      case "U":
        if (i === 0) out += c;
        break;
      case "B":
        if (!(i === len - 1 && prev === "M")) out += "B";
        break;
      case "C":
        if (next === "I" && next2 === "A") {
          out += "X";
        } else if (next === "H") {
          out += prev === "S" ? "K" : "X";
          i++;
        } else if ("IEY".includes(next)) {
          out += "S";
        } else {
          out += "K";
        }
        break;
      case "D":
        if (next === "G" && "IEY".includes(next2)) {
          out += "J";
          i++;
        } else {
          out += "T";
        }
        break;
      case "F":
      case "J":
      case "L":
      case "M":
      case "N":
      case "R":
        out += c;
        break;
      case "G":
        if (next === "H") {
          if (i + 2 < len && isVowel(next2)) out += "F";
          // else silent
          i++;
        } else if (next === "N") {
          // silent if at end OR followed by "ED" at end
          const isEdEnd = next2 === "E" && w[i + 3] === "D" && i + 4 === len;
          const atEnd = i + 2 >= len;
          if (!atEnd && !isEdEnd) out += "K";
        } else if ("IEY".includes(next) && prev !== "G") {
          out += "J";
        } else {
          out += "K";
        }
        break;
      case "H":
        if (isVowel(next) && !"CSPTG".includes(prev)) out += "H";
        break;
      case "K":
        if (prev !== "C") out += "K";
        break;
      case "P":
        if (next === "H") {
          out += "F";
          i++;
        } else {
          out += "P";
        }
        break;
      case "Q":
        out += "K";
        break;
      case "S":
        if (next === "H") {
          out += "X";
          i++;
        } else if (next === "I" && (next2 === "O" || next2 === "A")) {
          out += "X";
        } else {
          out += "S";
        }
        break;
      case "T":
        if (next === "H") {
          out += "0";
          i++;
        } else if (next === "I" && (next2 === "O" || next2 === "A")) {
          out += "X";
        } else {
          out += "T";
        }
        break;
      case "V":
        out += "F";
        break;
      case "W":
      case "Y":
        if (isVowel(next)) out += c;
        break;
      case "X":
        out += "KS";
        break;
      case "Z":
        out += "S";
        break;
    }
    i++;
  }
  return out;
}

// ── Levenshtein distance ──────────────────────────────────────────────────
// Classic edit-distance for the fuzzy fallback when Metaphone codes diverge
// but the surface forms are still close (handles ASR character-level noise
// like "going" vs "goin").
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return b.length;
  if (!b) return a.length;
  const dp: number[] = Array(b.length + 1)
    .fill(0)
    .map((_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] =
        a[i - 1] === b[j - 1]
          ? prev
          : 1 + Math.min(dp[j - 1], dp[j], prev);
      prev = tmp;
    }
  }
  return dp[b.length];
}

// ── Tokenization shared with gate-side normalization ──────────────────────
function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

// ── Phonetic overlap (0..1) ───────────────────────────────────────────────
// For each token in `a`, score the best match in `b`:
//   exact match            → 1.00
//   metaphone code matches  → 0.85
//   levenshtein-similar     → 0.70 (1 - d/longer ≥ 0.75)
//   else                   → 0.00
// Returns mean score across `a` tokens.
//
// Rationale:
//   - "how yours going" vs "hows yours going": HHRS,YRS,KNK ≈ HHRS,YRS,KNK → ~1.0
//   - "the meeting" vs "yellow squirrel": no overlap → ~0.0
//   - Asymmetric: we score how much of `a` is "explained" by `b`. Natural
//     when `a` is the model's claimed original_text and `b` is the ASR pool —
//     extra ASR tokens (other speech in the buffer) shouldn't penalise.
export function phoneticOverlap(a: string, b: string): number {
  const aTokens = tokenize(a);
  const bTokens = tokenize(b);
  if (aTokens.length === 0) return 0;
  if (bTokens.length === 0) return 0;

  const bSet = new Set(bTokens);
  const bMetaSet = new Set(bTokens.map(metaphone).filter(Boolean));

  let total = 0;
  for (const t of aTokens) {
    if (bSet.has(t)) {
      total += 1;
      continue;
    }
    const m = metaphone(t);
    if (m && bMetaSet.has(m)) {
      total += 0.85;
      continue;
    }
    let bestRatio = 0;
    for (const bt of bTokens) {
      const longer = Math.max(t.length, bt.length);
      if (longer < 3) continue;
      const d = levenshtein(t, bt);
      const ratio = 1 - d / longer;
      if (ratio > bestRatio) bestRatio = ratio;
    }
    if (bestRatio >= 0.75) total += 0.7;
  }
  return total / aTokens.length;
}

// ── Weak-area matcher ─────────────────────────────────────────────────────
// V2 summary stores grammar.weak_areas as free-text strings — usually but not
// always matching the log_grammar_error.mistake_type enum verbatim. Match by
// case-insensitive token-overlap so "subject-verb agreement" matches
// "Subject Verb Agreement" or "subject verb".
export function mistakeTypeIsWeakArea(
  mistakeType: string,
  weakAreas: string[]
): boolean {
  if (!mistakeType || weakAreas.length === 0) return false;
  const mtTokens = new Set(tokenize(mistakeType));
  if (mtTokens.size === 0) return false;
  for (const wa of weakAreas) {
    const waTokens = tokenize(wa);
    if (waTokens.length === 0) continue;
    let hits = 0;
    for (const w of waTokens) if (mtTokens.has(w)) hits++;
    // At least half the weak-area's tokens overlap with mistake_type tokens.
    if (hits / waTokens.length >= 0.5) return true;
  }
  return false;
}

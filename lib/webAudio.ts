/** Helpers théoriques pour l’audio (MIDI / grille) — pas de synthèse ici. */

const NOTE_NAMES = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
] as const;

const FLAT_MAP: Record<string, string> = {
  Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#", Cb: "B", Fb: "E",
};

export type ChordQualityForAudio =
  | "maj7"
  | "min7"
  | "min6"
  | "dom7"
  | "min7b5"
  | "maj"
  | "min"
  | "dim"
  | "aug"
  | "sus4"
  | "other";

export type ChordForAudio = {
  root: number;
  quality: ChordQualityForAudio;
  bass?: number;
};

function normalizeNoteName(name: string): number | null {
  const cleaned = name.trim();
  if (!cleaned) return null;
  const normalized = FLAT_MAP[cleaned] ?? cleaned;
  const idx = NOTE_NAMES.indexOf(normalized as (typeof NOTE_NAMES)[number]);
  return idx >= 0 ? idx : null;
}

function intervalsForQuality(q: ChordQualityForAudio): number[] {
  switch (q) {
    case "maj7":
      return [0, 4, 7, 11];
    case "maj":
      return [0, 4, 7];
    case "dom7":
      return [0, 4, 7, 10];
    case "min7":
      return [0, 3, 7, 10];
    case "min":
      return [0, 3, 7];
    case "min6":
      return [0, 3, 7, 9];
    case "min7b5":
      return [0, 3, 6, 10];
    case "dim":
      return [0, 3, 6, 9];
    case "aug":
      return [0, 4, 8];
    case "sus4":
      return [0, 5, 7, 10];
    default:
      return [0, 4, 7, 10];
  }
}

/**
 * Classes de hauteur (0–11) des tons de l’accord : fondamentale + intervalles de la figure
 * (sans note de basse slash — seule la pile tertienne compte pour le voice leading).
 */
export function chordTonesPc(ch: ChordForAudio): number[] {
  const r = ((ch.root % 12) + 12) % 12;
  const seen = new Set<number>();
  const out: number[] = [];
  for (const iv of intervalsForQuality(ch.quality)) {
    const pc = (r + iv) % 12;
    const n = ((pc % 12) + 12) % 12;
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

/** Distance circulaire entre deux classes de hauteur (plus court chemin sur le chroma), 0…6. */
export function pcDistance(a: number, b: number): number {
  const x = ((a % 12) + 12) % 12;
  const y = ((b % 12) + 12) % 12;
  const d = Math.abs(x - y);
  return Math.min(d, 12 - d);
}

/**
 * Tierce de départ (ou 7e si pas de tierce tertienne, ex. sus4) pour amorcer la DP.
 * Utilise les intervalles de la figure, pas la paire « guide manouche » affichée ailleurs.
 */
function defaultFirstGuidePc(ch: ChordForAudio): number {
  const tones = chordTonesPc(ch);
  if (tones.length === 0) return 0;
  const r = ((ch.root % 12) + 12) % 12;
  const ivs = intervalsForQuality(ch.quality);

  if (ch.quality === "sus4") {
    const lastIv = ivs[ivs.length - 1] ?? 10;
    const seventhPc = (r + lastIv) % 12;
    const n = ((seventhPc % 12) + 12) % 12;
    return tones.includes(n) ? n : tones[0]!;
  }

  if (ivs.length >= 2) {
    const thirdPc = (r + ivs[1]) % 12;
    const t = ((thirdPc % 12) + 12) % 12;
    if (tones.includes(t)) return t;
  }

  if (ivs.length >= 4) {
    const seventhPc = (r + ivs[3]) % 12;
    const s = ((seventhPc % 12) + 12) % 12;
    if (tones.includes(s)) return s;
  }

  return tones[1] ?? tones[0]!;
}

/**
 * Ligne guide : une classe de hauteur par accord, chemin global minimisant la somme des
 * distances circulaires entre accords consécutifs (programmation dynamique + backtracking).
 * Premier accord : tierce tertienne par défaut (ou 7e / dernier degré pour sus4).
 */
export function computeSmoothGuideLine(chords: ChordForAudio[]): number[] {
  const n = chords.length;
  if (n === 0) return [];

  const cands = chords.map(chordTonesPc);
  const tones0 = cands[0]!;
  const desired = defaultFirstGuidePc(chords[0]!);
  let startPc = ((desired % 12) + 12) % 12;
  if (tones0.length > 0 && !tones0.includes(startPc)) {
    startPc = tones0.reduce((best, pc) => (pcDistance(desired, pc) < pcDistance(desired, best) ? pc : best));
  }

  if (n === 1) return [startPc];

  const INF = Number.POSITIVE_INFINITY;
  const dp: number[][] = [];
  const back: number[][] = [];

  for (let i = 0; i < n; i++) {
    dp[i] = new Array(cands[i]!.length).fill(INF);
    back[i] = new Array(cands[i]!.length).fill(-1);
  }

  for (let j = 0; j < cands[0]!.length; j++) {
    if (cands[0]![j] === startPc) dp[0]![j] = 0;
  }
  if (dp[0]!.every((x) => !Number.isFinite(x))) {
    for (let j = 0; j < cands[0]!.length; j++) dp[0]![j] = 0;
  }

  for (let i = 1; i < n; i++) {
    for (let j = 0; j < cands[i]!.length; j++) {
      const pcj = cands[i]![j]!;
      for (let k = 0; k < cands[i - 1]!.length; k++) {
        if (!Number.isFinite(dp[i - 1]![k])) continue;
        const prevPc = cands[i - 1]![k]!;
        const cost = dp[i - 1]![k]! + pcDistance(prevPc, pcj);
        const prevBestK = back[i]![j]!;
        const prevBestPc = prevBestK >= 0 ? cands[i - 1]![prevBestK]! : 999;
        if (
          cost < dp[i]![j]! ||
          (cost === dp[i]![j] &&
            (prevPc < prevBestPc || (prevPc === prevBestPc && k < prevBestK)))
        ) {
          dp[i]![j] = cost;
          back[i]![j] = k;
        }
      }
    }
  }

  let bestJ = 0;
  for (let j = 1; j < cands[n - 1]!.length; j++) {
    const dj = dp[n - 1]![j]!;
    const db = dp[n - 1]![bestJ]!;
    if (dj < db || (dj === db && cands[n - 1]![j]! < cands[n - 1]![bestJ]!)) bestJ = j;
  }

  const out: number[] = new Array(n);
  let j = bestJ;
  for (let i = n - 1; i >= 0; i--) {
    out[i] = cands[i]![j]!;
    if (i === 0) break;
    j = back[i]![j]!;
  }
  return out;
}

/** Voix compacte dans les graves/medium (MIDI ~36–55, soit C2–G3). */
export function chordToMidiNotesOct3(ch: ChordForAudio): number[] {
  const intervals = intervalsForQuality(ch.quality);
  const rootMidi = 36 + (ch.root % 12);
  const out: number[] = [];
  for (const iv of intervals) {
    let m = rootMidi + iv;
    while (out.length > 0 && m <= out[out.length - 1]) m += 12;
    while (m < 36) m += 12;
    while (m > 55) m -= 12;
    out.push(m);
  }
  if (ch.bass !== undefined && ch.bass !== ch.root) {
    const bPc = ch.bass % 12;
    let bMidi = 31 + bPc;
    while (bMidi >= (out[0] ?? 38)) bMidi -= 12;
    if (bMidi >= 21) return [bMidi, ...out];
  }
  return out;
}

/** @deprecated utiliser chordToMidiNotesOct3 pour le piano grille */
export function chordToMidiNotes(ch: ChordForAudio): number[] {
  return chordToMidiNotesOct3(ch);
}

/** Ligne guide : enchaînements doux en oct. 4–5 (pour prévisualisation hors octave fixe). */
export function voiceGuideMelody45(pitchClasses: number[]): number[] {
  if (pitchClasses.length === 0) return [];
  let m = 60 + (pitchClasses[0] % 12);
  if (m < 60) m += 12;
  const out: number[] = [m];
  for (let i = 1; i < pitchClasses.length; i++) {
    const pc = pitchClasses[i] % 12;
    let best = m;
    let bestD = 999;
    for (let k = -3; k <= 3; k++) {
      const cand = 60 + pc + 12 * k;
      const d = Math.abs(cand - m);
      if (d < bestD) {
        bestD = d;
        best = cand;
      }
    }
    m = best;
    while (m < 60) m += 12;
    while (m > 84) m -= 12;
    out.push(m);
  }
  return out;
}

export function voiceMelodyLine(pitchClasses: number[]): number[] {
  return voiceGuideMelody45(pitchClasses);
}

/** Note unique en octave 5 (C5 = 72 … B5 = 83) à partir d’une classe de hauteur 0–11. */
export function guidePcToMidiOct5(pitchClass: number): number {
  const pc = ((pitchClass % 12) + 12) % 12;
  return 72 + pc;
}

export function noteNamesToPitchClasses(names: string[]): number[] {
  const out: number[] = [];
  for (const raw of names) {
    const pc = normalizeNoteName(raw);
    if (pc !== null) out.push(pc);
  }
  return out;
}

export function beatsFromTimeSignature(ts: string): number {
  const m = ts.match(/^(\d+)\/\d+$/);
  return m ? Math.max(1, parseInt(m[1], 10)) : 4;
}

export type PlaybackStep = { barIdx: number; slotIdx: number; durSec: number };

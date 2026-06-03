"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  beatsFromTimeSignature,
  chordToMidiNotesOct3,
  computeSmoothGuideLine,
  guidePcToMidiOct5,
  noteNamesToPitchClasses,
  type ChordForAudio,
  type PlaybackStep,
} from "@/lib/webAudio";
import {
  ensureToneAudioReady,
  initSalamanderPianoFromUserGesture,
  isSalamanderPianoLoaded,
  playToneChordOct3,
  playToneChordWithGuide,
  playToneGuideLineOct5,
  primeAudioFromUserGesture,
  releaseSalamanderPianoNow,
} from "@/lib/tonePiano";

// ─── Types ───────────────────────────────────────────────────────────────────

const NOTE_NAMES = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
] as const;

const FLAT_MAP: Record<string, string> = {
  Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#", Cb: "B", Fb: "E",
};

const TIME_SIGNATURES = ["3/4", "4/4", "5/4", "6/4"] as const;
type TimeSignature = (typeof TIME_SIGNATURES)[number];

const MAX_CHORDS_PER_MEASURE = 4;
const CELL_PX = 150;
const STORAGE_KEY = "jazz-harmony-grids";

type ChordQuality =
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

type ParsedChord = { raw: string; root: number; bass?: number; quality: ChordQuality };
type KeyMode = "major" | "minor";
type KeyAnalysis = { root: number; mode: KeyMode; label: string; score: number };
type DegreeInfo = { roman: string; label: string; function: string };

type Measure = { chords: string[] };
type GridState = { name: string; timeSignature: TimeSignature; measures: Measure[] };

type SavedGrid = GridState & { id: string; savedAt: number };

type ChordSlot = {
  bar: number;
  slotInBar: number;
  flatIndex: number;
  input: string;
};

type BlockType =
  | "ii-V-I majeur"
  | "ii-V-I mineur"
  | "Cadence mineure complète"
  | "Cadence mineure courte"
  | "Cadence de quarte"
  | "Turnaround mineur"
  | "Turnaround"
  | "Dominantes enchaînées"
  | "V-I"
  | "Accord isolé";

type Energy = "tension" | "repos" | "mouvement";

type DjangoVocabSection = { subtitle: string; lines: string[] };

type GuideToneStep = {
  label: string;
  third: string;
  seventh: string | null;
  thirdBold: boolean;
  seventhBold: boolean;
};

type CadenceMemoryCard = {
  headline: string;
  progression: string;
  romansLine: string;
  lineDetails: string;
  energyLine: string;
  hookLine?: string;
};

type MusicalBlock = {
  type: BlockType;
  typeLabel: string;
  startIndex: number;
  endIndex: number;
  chords: ParsedChord[];
  chordsDisplay: string;
  targetKeyFr: string;
  navigation: string;
  navigationLine2?: string;
  energy: Energy;
  /** Arc d’énergies (ex. cadence mineure swing) affiché à la place du label simple si présent. */
  energyArc?: string;
  whisper?: string;
  commonNote: string | null;
  melodicSegment: string[];
  simpleLines: string[];
  tenseLines: string[];
  guidesManoucheLine: string;
  djangoVocab: DjangoVocabSection[];
  djangoIndications: DjangoVocabSection;
  fullAnalysis: string;
  borderVariant: "tension" | "repos";
  /** Carte mémoire compacte (cadences, turnaround, ii–V–I majeur…). */
  memoryCard?: CadenceMemoryCard;
};

type CellPaletteRole = "skeleton" | "substitution" | "color" | "neutral";

type GridAnalysis = {
  key: KeyAnalysis;
  skeleton: string;
  approachLine: string;
  globalGuideLine: string[];
  pieceAnchoringNote: string | null;
  blocks: MusicalBlock[];
  slots: ChordSlot[];
  pieceName: string;
  measureCount: number;
  /** Séquence alignée sur les blocs (même ordre que `flattenGrid`). */
  parsedSequence: ParsedChord[];
  secondaryDoms: SecondaryDom[];
  cellPalette: CellPaletteRole[];
};

// ─── Parsing ─────────────────────────────────────────────────────────────────

function normalizeNote(name: string): number | null {
  const cleaned = name.trim();
  if (!cleaned) return null;
  const normalized = FLAT_MAP[cleaned] ?? cleaned;
  const idx = NOTE_NAMES.indexOf(normalized as (typeof NOTE_NAMES)[number]);
  return idx >= 0 ? idx : null;
}

function parseQuality(suffix: string): ChordQuality {
  const s = suffix.toLowerCase().replace(/\s/g, "");
  if (/^(maj7|ma7|Δ7?|M7)$/.test(s) || s === "△7") return "maj7";
  if (/^(m7|min7|mi7|-7)$/.test(s)) return "min7";
  if (/^(m6|min6|mi6|-6|−6)$/.test(s)) return "min6";
  if (/^(m7b5|min7b5|ø7?|halfdim)$/.test(s)) return "min7b5";
  if (/^(7|dom7)$/.test(s)) return "dom7";
  if (/^(maj|M|Δ)$/.test(s)) return "maj";
  if (/^(m|min|mi|-)$/.test(s)) return "min";
  if (/^(dim|°|o)$/.test(s)) return "dim";
  if (/^(aug|\+)$/.test(s)) return "aug";
  if (/^sus4?$/.test(s)) return "sus4";
  if (/maj/.test(s)) return "maj7";
  if (/m7b5|ø/.test(s)) return "min7b5";
  if (/^m/.test(s)) return "min7";
  if (/^7/.test(s)) return "dom7";
  return "other";
}

function parseChord(input: string): ParsedChord | null {
  const raw = input.trim();
  if (!raw) return null;
  const match = raw.match(/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/i);
  if (!match) return null;
  const root = normalizeNote(match[1]);
  if (root === null) return null;
  const suffix = match[2] ?? "";
  const bassNote = match[3] ? normalizeNote(match[3]) : undefined;
  if (!suffix) return { raw, root, quality: "maj7", bass: bassNote ?? undefined };
  const quality = parseQuality(suffix);
  if (/^7/.test(suffix) && !/^7(#|b)/.test(suffix))
    return { raw, root, quality: "dom7", bass: bassNote ?? undefined };
  return { raw, root, quality, bass: bassNote ?? undefined };
}

function noteName(pc: number): string {
  return NOTE_NAMES[((pc % 12) + 12) % 12];
}

const NOTE_FR: Record<string, string> = {
  C: "Do", "C#": "Do♯", D: "Ré", "D#": "Mi♭", E: "Mi", F: "Fa",
  "F#": "Sol♯", G: "Sol", "G#": "La♯", A: "La", "A#": "Si♭", B: "Si",
};

function noteFr(pc: number): string {
  return NOTE_FR[noteName(pc)] ?? noteName(pc);
}

function keyFr(key: KeyAnalysis): string {
  return key.mode === "major" ? `${noteFr(key.root)} majeur` : `${noteFr(key.root)} mineur`;
}

// ─── Grid helpers ──────────────────────────────────────────────────────────────

function emptyMeasure(): Measure {
  return { chords: [""] };
}

function createDefaultGrid(): GridState {
  return {
    name: "Sans titre",
    timeSignature: "4/4",
    measures: [
      { chords: ["Dm7"] },
      { chords: ["G7"] },
      { chords: ["Cmaj7"] },
      { chords: ["A7"] },
      { chords: ["D7"] },
      { chords: ["G7"] },
      { chords: ["Cmaj7"] },
    ],
  };
}

function flattenGrid(grid: GridState): ChordSlot[] {
  const slots: ChordSlot[] = [];
  let flatIndex = 0;
  grid.measures.forEach((measure, barIdx) => {
    measure.chords.forEach((_, slotInBar) => {
      const resolved = resolveChordAt(grid, barIdx, slotInBar);
      if (resolved.trim()) {
        slots.push({ bar: barIdx + 1, slotInBar, flatIndex, input: resolved });
        flatIndex++;
      }
    });
  });
  return slots;
}

/** Index dans `parsedSequence` / `blocks` pour une cellule grille (null si vide). */
function flatIndexForChordCell(grid: GridState, barIdx: number, slotIdx: number): number | null {
  const resolved = resolveChordAt(grid, barIdx, slotIdx);
  if (!resolved.trim()) return null;
  let idx = 0;
  for (let b = 0; b < grid.measures.length; b++) {
    const m = grid.measures[b];
    for (let s = 0; s < m.chords.length; s++) {
      const r = resolveChordAt(grid, b, s);
      if (!r.trim()) continue;
      if (b === barIdx && s === slotIdx) return idx;
      idx++;
    }
  }
  return null;
}

function gridFromChordList(name: string, chords: string[], timeSignature: TimeSignature = "4/4"): GridState {
  return {
    name,
    timeSignature,
    measures: chords.map((c) => ({ chords: [c] })),
  };
}

/**
 * Texte libre : chaque mot = un accord ; "|" ou saut de ligne = nouvelle mesure.
 * Au plus MAX_CHORDS_PER_MEASURE accords par mesure ; le surplus enchaîne sur les mesures suivantes.
 */
function parseImportedGridText(raw: string): Measure[] | null {
  const text = raw.trim();
  if (!text) return null;

  const barStrings = text
    .split(/(?:\||\r?\n)+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (barStrings.length === 0) return null;

  const measures: Measure[] = [];
  for (const bar of barStrings) {
    const tokens = bar.split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 0);
    for (let i = 0; i < tokens.length; i += MAX_CHORDS_PER_MEASURE) {
      const slice = tokens.slice(i, i + MAX_CHORDS_PER_MEASURE);
      if (slice.length > 0) measures.push({ chords: slice });
    }
  }

  return measures.length > 0 ? measures : null;
}

/** Résout % → accord de la mesure précédente (dernier slot) ou slot précédent. */
function resolveChordAt(grid: GridState, barIdx: number, slotIdx: number, depth = 0): string {
  if (depth > 64) return "";
  const measure = grid.measures[barIdx];
  if (!measure || slotIdx < 0 || slotIdx >= measure.chords.length) return "";
  const raw = measure.chords[slotIdx]?.trim() ?? "";
  if (!raw) return "";
  if (raw === "%") {
    if (slotIdx > 0) return resolveChordAt(grid, barIdx, slotIdx - 1, depth + 1);
    if (barIdx <= 0) return "";
    const prevChords = grid.measures[barIdx - 1]?.chords ?? [];
    if (prevChords.length === 0) return "";
    return resolveChordAt(grid, barIdx - 1, prevChords.length - 1, depth + 1);
  }
  return raw;
}

function getResolvedPreviousChord(grid: GridState, barIdx: number, slotIdx: number): string | null {
  if (slotIdx > 0) {
    const r = resolveChordAt(grid, barIdx, slotIdx - 1);
    return r || null;
  }
  if (barIdx > 0) {
    const prev = grid.measures[barIdx - 1]?.chords ?? [];
    if (prev.length === 0) return null;
    return resolveChordAt(grid, barIdx - 1, prev.length - 1) || null;
  }
  return null;
}

function buildPlaybackSteps(grid: GridState, bpm: number): PlaybackStep[] {
  const beats = beatsFromTimeSignature(grid.timeSignature);
  const secPerMeasure = beats * (60 / bpm);
  const steps: PlaybackStep[] = [];
  for (let barIdx = 0; barIdx < grid.measures.length; barIdx++) {
    const measure = grid.measures[barIdx];
    const indices: number[] = [];
    for (let slotIdx = 0; slotIdx < measure.chords.length; slotIdx++) {
      const r = resolveChordAt(grid, barIdx, slotIdx);
      if (!r.trim()) continue;
      if (!parseChord(r)) continue;
      indices.push(slotIdx);
    }
    if (indices.length === 0) continue;
    const durSec = secPerMeasure / indices.length;
    for (const slotIdx of indices) steps.push({ barIdx, slotIdx, durSec });
  }
  return steps;
}

// ─── localStorage ──────────────────────────────────────────────────────────────

function loadAllGrids(): SavedGrid[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as SavedGrid[];
  } catch {
    return [];
  }
}

function persistGrids(grids: SavedGrid[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(grids));
}

// ─── Key detection & analysis (unchanged core) ─────────────────────────────────

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];

const MAJOR_DIATONIC = [
  { degree: 0, quality: ["maj7", "maj"] as ChordQuality[] },
  { degree: 2, quality: ["min7", "min"] },
  { degree: 4, quality: ["min7", "min"] },
  { degree: 5, quality: ["maj7", "maj"] },
  { degree: 7, quality: ["dom7"] },
  { degree: 9, quality: ["min7", "min"] },
  { degree: 11, quality: ["min7b5", "dim"] },
];

const MINOR_DIATONIC = [
  { degree: 0, quality: ["min7", "min", "min6"] },
  { degree: 2, quality: ["min7b5", "dim"] },
  { degree: 3, quality: ["maj7", "maj"] },
  { degree: 5, quality: ["min7", "min", "min6"] },
  { degree: 7, quality: ["dom7", "min7"] },
  { degree: 8, quality: ["maj7", "maj"] },
  { degree: 10, quality: ["dom7"] },
];

function chordMatchesDiatonic(chord: ParsedChord, keyRoot: number, diatonic: typeof MAJOR_DIATONIC): number {
  const interval = (((chord.root - keyRoot) % 12) + 12) % 12;
  const entry = diatonic.find((d) => d.degree === interval);
  if (!entry) return 0;
  if (entry.quality.includes(chord.quality)) return 3;
  if (chord.quality === "dom7" && entry.quality.includes("dom7")) return 3;
  if ((chord.quality === "maj7" || chord.quality === "maj") && entry.quality.some((q) => q === "maj7" || q === "maj")) return 2;
  if (
    (chord.quality === "min7" || chord.quality === "min" || chord.quality === "min6") &&
    entry.quality.some((q) => q === "min7" || q === "min" || q === "min6")
  )
    return 2;
  return 1;
}

function detectKey(chords: ParsedChord[]): KeyAnalysis {
  const rootCounts = new Map<number, number>();
  for (const ch of chords) {
    const r = ((ch.root % 12) + 12) % 12;
    rootCounts.set(r, (rootCounts.get(r) ?? 0) + 1);
  }
  let maxRootCount = 0;
  for (const n of rootCounts.values()) maxRootCount = Math.max(maxRootCount, n);
  const mostFrequentRoots =
    maxRootCount > 0
      ? [...rootCounts.entries()].filter(([, n]) => n === maxRootCount).map(([r]) => r)
      : [];

  let best: KeyAnalysis = { root: 0, mode: "major", label: "C majeur", score: 0 };
  for (let keyRoot = 0; keyRoot < 12; keyRoot++) {
    for (const mode of ["major", "minor"] as KeyMode[]) {
      const diatonic = mode === "major" ? MAJOR_DIATONIC : MINOR_DIATONIC;
      let score = 0;
      for (const chord of chords) score += chordMatchesDiatonic(chord, keyRoot, diatonic);

      const first = chords[0];
      if (
        first &&
        (first.quality === "maj7" || first.quality === "maj") &&
        (((first.root - keyRoot) % 12) + 12) % 12 === 0
      ) {
        score += 4;
      }

      for (let i = 0; i + 1 < chords.length; i++) {
        const vi = chords[i]!;
        const vj = chords[i + 1]!;
        if (vi.quality !== "dom7") continue;
        const resRoot = ((vi.root + 5) % 12 + 12) % 12;
        const nextRoot = ((vj.root % 12) + 12) % 12;
        if (resRoot !== nextRoot) continue;
        if (resRoot !== keyRoot) continue;
        score += 3;
      }

      if (mostFrequentRoots.includes(keyRoot)) score += 2;

      const last = chords[chords.length - 1];
      if (last) {
        const lastInterval = (((last.root - keyRoot) % 12) + 12) % 12;
        if (
          lastInterval === 0 &&
          (last.quality === "maj7" ||
            last.quality === "maj" ||
            (mode === "minor" && (last.quality === "min7" || last.quality === "min" || last.quality === "min6")))
        )
          score += 2;
      }
      const label = mode === "major" ? `${noteName(keyRoot)} majeur` : `${noteName(keyRoot)} mineur`;
      if (score > best.score) best = { root: keyRoot, mode, label, score };
    }
  }
  return best;
}

const MAJOR_ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];
const MINOR_ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii"];

function getDegree(chord: ParsedChord, key: KeyAnalysis): DegreeInfo | null {
  const interval = (((chord.root - key.root) % 12) + 12) % 12;
  const scale = key.mode === "major" ? MAJOR_SCALE : MINOR_SCALE;
  const degreeIndex = scale.indexOf(interval);
  if (degreeIndex < 0)
    return { roman: `(${noteName(chord.root)})`, label: noteName(chord.root), function: "chromatique" };

  const romans = key.mode === "major" ? MAJOR_ROMAN : MINOR_ROMAN;
  let roman = romans[degreeIndex];
  const qualitySuffix: Record<ChordQuality, string> = {
    maj7: "Δ7",
    maj: "",
    min7: "−7",
    min6: "−6",
    min: "−",
    dom7: "7",
    min7b5: "ø7",
    dim: "°",
    aug: "+",
    sus4: "sus4",
    other: "",
  };
  roman += qualitySuffix[chord.quality] ?? "";

  const functions: Record<number, string> =
    key.mode === "major"
      ? { 0: "Tonique", 1: "Pré-dominante", 2: "Tonique / médiante", 3: "Sous-dominante", 4: "Dominante", 5: "Relative mineure", 6: "Demi-diminuée" }
      : { 0: "Tonique", 1: "Demi-diminuée", 2: "Médiante majeure", 3: "Sous-dominante", 4: "Dominante", 5: "Médiante", 6: "Sous-tonique" };

  return { roman, label: `${roman} (${noteName(chord.root)})`, function: functions[degreeIndex] ?? "—" };
}

type SecondaryDom = { index: number; chord: string; label: string; resolvesTo: string };

function detectSecondaryDominants(chords: ParsedChord[], key: KeyAnalysis): SecondaryDom[] {
  const results: SecondaryDom[] = [];
  const tonic = key.root;
  const diatonicV = (tonic + 7) % 12;

  for (let i = 0; i < chords.length; i++) {
    const chord = chords[i];
    if (chord.quality !== "dom7") continue;
    const targetRoot = (chord.root + 5) % 12;
    if (chord.root === diatonicV && targetRoot === tonic) continue;
    if (!chords.some((c) => c.root === targetRoot)) continue;
    const targetChord = chords.find((c, j) => j > i && c.root === targetRoot);
    const targetDegree = getDegree({ raw: "", root: targetRoot, quality: "min7" }, key);
    const degreeRoman = targetDegree?.roman.replace(/[Δ7−ø°+sus4]/g, "") ?? noteName(targetRoot);
    results.push({
      index: i,
      chord: chord.raw,
      label: `V7/${degreeRoman}`,
      resolvesTo: targetChord?.raw ?? `${noteName(targetRoot)}…`,
    });
  }
  return results;
}

/**
 * Notes guides (réf. jazz manouche) : paire [3e, sixte] ou [3e, 7e bémol].
 * Majeur / maj7 → 3 + 6 (pas la 7e) ; mineur / min7 / min6 → b3 + 6 ; dominante → 3 + b7.
 */
function getGuideTonePcs(chord: ParsedChord): { third: number; seventh: number | null } {
  const r = chord.root;
  switch (chord.quality) {
    case "maj7":
    case "maj":
      return { third: (r + 4) % 12, seventh: (r + 9) % 12 };
    case "min7":
    case "min":
    case "min6":
      return { third: (r + 3) % 12, seventh: (r + 9) % 12 };
    case "dom7":
      return { third: (r + 4) % 12, seventh: (r + 10) % 12 };
    case "min7b5":
      return { third: (r + 3) % 12, seventh: (r + 10) % 12 };
    case "dim":
      return { third: (r + 3) % 12, seventh: (r + 9) % 12 };
    case "aug":
      return { third: (r + 4) % 12, seventh: (r + 10) % 12 };
    case "sus4":
      return { third: (r + 5) % 12, seventh: (r + 10) % 12 };
    default:
      return { third: (r + 4) % 12, seventh: (r + 10) % 12 };
  }
}

/** Tonalités de référence manouche (6te majeure pour maj/min, 7e pour dominante, etc.). */
function getChordTonePcs(chord: ParsedChord): number[] {
  const r = chord.root;
  const fifth = (r + 7) % 12;
  switch (chord.quality) {
    case "maj7":
    case "maj":
      return [r, (r + 4) % 12, fifth, (r + 9) % 12];
    case "min7":
    case "min":
    case "min6":
      return [r, (r + 3) % 12, fifth, (r + 9) % 12];
    case "dom7":
      return [r, (r + 4) % 12, fifth, (r + 10) % 12];
    case "min7b5":
      return [r, (r + 3) % 12, (r + 6) % 12, (r + 10) % 12];
    case "dim":
      return [r, (r + 3) % 12, (r + 6) % 12, (r + 9) % 12];
    case "aug":
      return [r, (r + 4) % 12, (r + 8) % 12];
    case "sus4":
      return [r, (r + 5) % 12, fifth, (r + 10) % 12];
    default:
      return [r, (r + 4) % 12, fifth, (r + 10) % 12];
  }
}

function circularDist(a: number, b: number): number {
  const d = Math.abs(a - b);
  return Math.min(d, 12 - d);
}

/**
 * Une note par accord : voice leading global (DP sur les tons de l’accord, voir `computeSmoothGuideLine`).
 */
function traceStrictGuideLine(chords: ParsedChord[]): number[] {
  if (chords.length === 0) return [];
  const as: ChordForAudio[] = chords.map((c) => ({ root: c.root, quality: c.quality }));
  return computeSmoothGuideLine(as);
}

function findPieceAnchoringNote(chords: ParsedChord[]): string | null {
  const counts = new Map<number, number>();
  for (const c of chords) {
    for (const pc of getChordTonePcs(c)) {
      counts.set(pc, (counts.get(pc) ?? 0) + 1);
    }
  }
  let best: { pc: number; n: number } | null = null;
  for (const [pc, n] of counts) {
    if (!best || n > best.n) best = { pc, n };
  }
  return best ? noteName(best.pc) : null;
}

function findBlockCommonNoteStrict(segmentPcs: number[], slice: ParsedChord[]): string | null {
  const names = segmentPcs.map(noteName);
  return findBlockCommonNote({ line3rd: names, line7th: [] }, slice);
}

function findBlockCommonNote(lines: { line3rd: string[]; line7th: string[] }, chords: ParsedChord[]): string | null {
  for (const line of [lines.line3rd, lines.line7th]) {
    for (let j = 0; j < line.length - 1; j++) {
      if (line[j] === line[j + 1]) return line[j];
    }
  }
  const counts = new Map<number, number>();
  for (const c of chords) {
    for (const pc of getChordTonePcs(c)) {
      counts.set(pc, (counts.get(pc) ?? 0) + 1);
    }
  }
  let best: { pc: number; n: number } | null = null;
  for (const [pc, n] of counts) {
    if (n >= 2 && (!best || n > best.n)) best = { pc, n };
  }
  return best ? noteName(best.pc) : null;
}

function arpMin6(ch: ParsedChord): string {
  const r = noteName(ch.root);
  const n = [0, 3, 7, 9].map((i) => noteName((ch.root + i) % 12));
  return `${r}m6 : ${n.join(" ")}`;
}

function arpDim7AboveDom(ch: ParsedChord): string {
  const above = noteName((ch.root + 1) % 12);
  const n = [0, 3, 6, 9].map((i) => noteName((ch.root + 1 + i) % 12));
  return `${ch.raw} → ${above} dim7 : ${n.join(" ")}`;
}

function arpMaj6(ch: ParsedChord): string {
  const r = noteName(ch.root);
  const n = [0, 4, 7, 9].map((i) => noteName((ch.root + i) % 12));
  return `${r}6 : ${n.join(" ")}`;
}

function enclosureTo(ch: ParsedChord, major: boolean): string {
  const t = getGuideTonePcs(ch);
  const target = noteName(t.third);
  if (major) {
    const below = noteName((t.third + 10) % 12);
    const above = noteName((t.third + 2) % 12);
    return `vers ${target} : ${below} ${above} → ${target}`;
  }
  const below = noteName((t.third + 10) % 12);
  const above = noteName((t.third + 1) % 12);
  return `vers ${target} : ${below} ${above} → ${target}`;
}

function arpMinOnDomB7(dom: ParsedChord): string {
  const b7 = noteName((dom.root + 10) % 12);
  const b7pc = (dom.root + 10) % 12;
  const n = [0, 3, 7].map((i) => noteName((b7pc + i) % 12));
  return `${dom.raw} → ${b7}m : ${n.join(" ")}`;
}

function blockEnergy(type: BlockType, chords: ParsedChord[]): Energy {
  const last = chords[chords.length - 1];
  if (type === "Cadence mineure complète") return "repos";
  if (type === "Cadence de quarte") return "mouvement";
  if (type === "Cadence mineure courte") return "tension";
  if (type === "Turnaround mineur") return "tension";
  if (type === "Accord isolé") {
    if (isDom7(last)) return "tension";
    if (isMaj7(last) || last.quality === "min" || last.quality === "min6") return "repos";
    return "mouvement";
  }
  if (type === "Dominantes enchaînées") return "tension";
  if (isMaj7(last) || ((last.quality === "min7" || last.quality === "min6") && type === "ii-V-I mineur")) return "repos";
  if (isDom7(chords[0]) && chords.length === 2) return "tension";
  return "mouvement";
}

function blockWhisper(energy: Energy, commonNote: string | null, type: BlockType): string | undefined {
  if (commonNote) return "tiens la note";
  if (energy === "repos") return "laisse respirer";
  if (type === "Dominantes enchaînées") return "ne remplis pas";
  return undefined;
}

function buildSimpleLines(chords: ParsedChord[], commonNote: string | null): string[] {
  const lines: string[] = [];
  for (const ch of chords) {
    if (isMin7(ch) || isHalfDim(ch)) lines.push(arpMin6(ch));
    else if (isDom7(ch)) lines.push(arpDim7AboveDom(ch));
    else if (isMaj7(ch)) lines.push(arpMaj6(ch));
  }
  if (commonNote) lines.push(`note commune : ${commonNote}`);
  return lines.slice(0, 3);
}

function buildTenseLines(chords: ParsedChord[]): string[] {
  const lines: string[] = [];
  for (let i = 0; i < chords.length; i++) {
    const ch = chords[i];
    if (isDom7(ch)) {
      if (i < chords.length - 1) {
        const next = chords[i + 1];
        lines.push(enclosureTo(next, isMaj7(next) || next.quality === "maj"));
      }
      lines.push(arpMinOnDomB7(ch));
    }
  }
  return lines.slice(0, 3);
}

/** Ordre d’affichage des rubriques « par qualité d’accord » (hors cadence II–V–I dédiée). */
function djangoQualitySectionOrder(blockType?: BlockType): Array<"maj" | "min" | "dom" | "halfdim" | "dim"> {
  if (!blockType) return ["maj", "min", "dom", "halfdim", "dim"];
  if (
    blockType === "ii-V-I majeur" ||
    blockType === "ii-V-I mineur" ||
    blockType === "Cadence mineure complète" ||
    blockType === "Cadence mineure courte" ||
    blockType === "Turnaround mineur"
  ) {
    return ["min", "dom", "maj", "halfdim", "dim"];
  }
  if (blockType === "Dominantes enchaînées") return ["dom", "maj", "min", "halfdim", "dim"];
  if (blockType === "Cadence de quarte" || blockType === "V-I") return ["dom", "maj", "min", "halfdim", "dim"];
  return ["maj", "min", "dom", "halfdim", "dim"];
}

/**
 * Vocabulaire Django : techniques par qualité d’accord + cadence II–V–I si applicable.
 * Les `indications` sont trois lignes fixes (tous accords).
 */
function buildDjangoVocabulary(
  chords: ParsedChord[],
  blockType?: BlockType,
): {
  core: DjangoVocabSection[];
  indications: DjangoVocabSection;
} {
  const by: Partial<Record<"maj" | "min" | "dom" | "halfdim" | "dim", DjangoVocabSection>> = {};
  const core: DjangoVocabSection[] = [];

  const hasMaj = chords.some((c) => c.quality === "maj" || c.quality === "maj7");
  const hasMinor = chords.some((c) => c.quality === "min" || c.quality === "min7" || c.quality === "min6");
  const hasDom = chords.some((c) => c.quality === "dom7");
  const hasHalf = chords.some((c) => c.quality === "min7b5");
  const hasDim = chords.some((c) => c.quality === "dim");

  if (hasMaj) {
    const m0 = chords.find((c) => c.quality === "maj" || c.quality === "maj7");
    if (m0) {
      const r = m0.root % 12;
      const tones69 = [0, 4, 7, 9, 2].map((iv) => noteName((r + iv) % 12));
      by.maj = {
        subtitle: "Sur accord majeur",
        lines: [
          `Arpège 6/9 (1–3–5–6–9) sur ${m0.raw} : ${tones69.join(" ")} · 3e et 6te en notes longues avec vibrato.`,
          "Mouvement par tierces montant · triades comme base.",
          "① Secret Django : Call & Response — 2 temps d'arpège / 2 temps d'accords en riff.",
          "② Secret Django : Répète le motif 2×, décale le départ d'une croche au 2e passage.",
        ],
      };
    }
  }

  if (hasMinor) {
    const mi0 = chords.find((c) => c.quality === "min" || c.quality === "min7" || c.quality === "min6");
    const minors = chords.filter((c) => c.quality === "min" || c.quality === "min7" || c.quality === "min6").slice(0, 2);
    const subExamples =
      minors.length > 0
        ? minors
            .map((ch) => {
              const t = (ch.root + 3) % 12;
              return `${ch.raw} → ${noteName(t)} majeur`;
            })
            .join(" · ")
        : null;
    const r = mi0?.root ?? minors[0]?.root ?? 0;
    const min6Tones = [0, 3, 7, 9].map((iv) => noteName((r + iv) % 12));
    by.min = {
      subtitle: "Sur accord mineur",
      lines: [
        mi0
          ? `Arpège mineur 6 (1–♭3–5–6) sur ${mi0.raw} : ${min6Tones.join(" ")} · gamme harmonique mineure.`
          : `Arpège mineur 6 (1–♭3–5–6) : ${min6Tones.join(" ")} · gamme harmonique mineure.`,
        subExamples
          ? `Substitution : arpège de la tierce majeure relative — ${subExamples}.`
          : "Substitution : arpège de la tierce majeure relative (tonique majeure sur la tierce mineure de l'accord).",
        "① Secret Django : Répétition avec variation — même cellule, départ décalé d'une croche.",
        "② Secret Django : Octaves comme marqueur de section · vibrato sur la 6te.",
      ],
    };
  }

  if (hasDom) {
    const domIndex = chords.findIndex((c) => c.quality === "dom7");
    const d0 = domIndex >= 0 ? chords[domIndex] : undefined;
    if (d0) {
      const dimAbove = noteName((d0.root + 1) % 12);
      const resRoot = domIndex + 1 < chords.length ? chords[domIndex + 1]!.root % 12 : null;
      const resName = resRoot !== null ? noteName(resRoot) : null;
      const b5 = noteName((d0.root + 6) % 12);
      const optB =
        resName !== null
          ? `Option B : gamme harmonique mineure de la tonique de résolution — ${resName} mineure harmonique (après ${d0.raw}).`
          : "Option B : gamme harmonique mineure de la tonique de résolution (viser la tonique de l'accord suivant ou de I).";
      by.dom = {
        subtitle: "Sur accord dominant 7",
        lines: [
          `Option A : arpège dim7 un demi-ton au-dessus (son ♭9) — ex. sur ${d0.raw} → ${dimAbove}dim7.`,
          optB,
          `Option C : quinte diminuée (♭5) comme couleur directe — ${b5} comme tension mélodique sur ${d0.raw}.`,
          "① Secret Django : double-temps chromatique descendant vers la résolution.",
          "② Secret Django : répète la phrase, puis transpose-la un demi-ton plus bas.",
        ],
      };
    }
  }

  if (hasHalf) {
    const h0 = chords.find((c) => c.quality === "min7b5");
    if (h0) {
      const r = h0.root % 12;
      const ivPc = (r + 5) % 12;
      by.halfdim = {
        subtitle: "Sur accord demi-diminué (mi7♭5)",
        lines: [
          "Arpège dim7 par rotation depuis la fondamentale (chaque note peut être racine).",
          "♭5 comme note de départ de phrase.",
          "① Secret Django : séquence — transpose le même motif une tierce mineure plus haut.",
          `Gamme locrienne sur ${noteName(r)} — ou mineure harmonique de ${noteName(ivPc)} (IV par rapport à la fondamentale).`,
        ],
      };
    }
  }

  if (hasDim) {
    const d0 = chords.find((c) => c.quality === "dim");
    if (d0) {
      by.dim = {
        subtitle: "Sur accord diminué",
        lines: [
          `Symétrie du dim7 sur ${d0.raw} : transpose le motif par tierce mineure (ou demi-ton selon le contexte).`,
          "① Secret Django : double-temps + run chromatique tourbillonnant sur 1–2 octaves.",
          "② Secret Django : Rhythmic displacement — décale la phrase d'une croche.",
        ],
      };
    }
  }

  if ((blockType === "ii-V-I majeur" || blockType === "ii-V-I mineur") && chords.length >= 3) {
    const ii = chords[0]!;
    const v = chords[1]!;
    const iChord = chords[2]!;
    const dimAboveV = noteName((v.root + 1) % 12);
    core.push({
      subtitle: "Cadence II–V–I (ce bloc)",
      lines: [
        `Sur le II (${ii.raw}) : phrase calme — arpège 6/9, « derrière le temps ».`,
        `Sur le V (${v.raw}) : double-temps + arpège dim7 un demi-ton au-dessus (${dimAboveV}dim7).`,
        `Sur le I (${iChord.raw}) : résolution sur la 3e · vibrato · laisser sonner.`,
        "① Secret Django : reprends la même phrase sur II et V, mais transpose d'un demi-ton vers le bas sur le V.",
      ],
    });
  }

  const order = djangoQualitySectionOrder(blockType);
  for (const k of order) {
    const s = by[k];
    if (s) core.push(s);
  }

  const indications: DjangoVocabSection = {
    subtitle: "Indications musicales (tous accords)",
    lines: [
      "① Répète le motif 2× · décale le départ d'une croche au 2e passage",
      "② Insère 2 mesures d'ostinato (même note répétée) pour préparer la prochaine idée",
      "③ Geste en octaves pour ponctuer le début de chaque section",
    ],
  };

  return { core, indications };
}

function buildGuideStepsStrict(chords: ParsedChord[], segmentPcs: number[]): GuideToneStep[] {
  return chords.map((ch, i) => {
    const { third: tPc, seventh: hPc } = getGuideTonePcs(ch);
    const chosen = segmentPcs[i]!;
    const nHigh = hPc !== null ? noteName(hPc) : null;
    return {
      label: ch.raw,
      third: noteName(tPc),
      seventh: nHigh,
      thirdBold: chosen === tPc,
      seventhBold: hPc !== null && chosen === hPc,
    };
  });
}

function formatGuidesManoucheOneLine(steps: GuideToneStep[]): string {
  return steps
    .map((s) => {
      const pair = s.seventh ? `${s.third}·${s.seventh}` : s.third;
      return `${s.label} : ${pair}`;
    })
    .join(" → ");
}

function splitChordSymbolsInCell(value: string): string[] {
  return value
    .trim()
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildFullAnalysis(
  type: BlockType,
  chords: ParsedChord[],
  key: KeyAnalysis,
  secondaryDoms: SecondaryDom[],
  melodicSegment: string[],
  startIndex: number,
): string {
  const parts: string[] = [];
  parts.push(`${type} · ${keyFr(key)}`);
  chords.forEach((ch, i) => {
    const deg = getDegree(ch, key);
    const sec = secondaryDoms.find((s) => s.index === startIndex + i);
    const fn = deg ? `${deg.roman} (${deg.function})` : "chromatique";
    parts.push(`${ch.raw} : ${fn}${sec ? ` · ${sec.label}` : ""}`);
  });
  parts.push(`Ligne guide (voice leading lisse, DP) : ${melodicSegment.join(" → ")}`);
  return parts.join(" · ");
}

// ─── Palette grille & suggestions d’impro ─────────────────────────────────────

function buildCellPalette(
  parsed: ParsedChord[],
  key: KeyAnalysis,
  blocks: MusicalBlock[],
  secondaryDoms: SecondaryDom[],
): CellPaletteRole[] {
  const n = parsed.length;
  const out: CellPaletteRole[] = Array.from({ length: n }, () => "neutral");
  const secIdx = new Set(secondaryDoms.map((s) => s.index));

  for (let i = 0; i < n; i++) {
    if (secIdx.has(i)) {
      out[i] = "substitution";
      continue;
    }
    const bl = blocks.find((b) => i >= b.startIndex && i <= b.endIndex);
    if (!bl) continue;
    if (bl.type === "Dominantes enchaînées") {
      out[i] = "substitution";
      continue;
    }
    const deg = getDegree(parsed[i], key);
    const chromatic = deg ? deg.roman.startsWith("(") : true;
    out[i] = chromatic ? "color" : "skeleton";
  }
  return out;
}

function harmonicContextForChordIndex(i: number, parsed: ParsedChord[], secondaryDoms: SecondaryDom[], key: KeyAnalysis): string | null {
  const sec = secondaryDoms.find((s) => s.index === i);
  if (sec) return `${sec.chord} prépare ${sec.resolvesTo}`;

  const ch = parsed[i];
  const nextChord = i < parsed.length - 1 ? parsed[i + 1] : null;
  if (ch.quality === "dom7" && nextChord?.quality === "dom7" && (ch.root + 6) % 12 === nextChord.root) {
    return `${ch.raw} substitue ${nextChord.raw}`;
  }

  const prev = i > 0 ? parsed[i - 1] : null;
  if (prev && nextChord) {
    const chBetweenDistinctNeighbors =
      prev.root !== ch.root && ch.root !== nextChord.root;
    const smallSteps =
      circularDist(prev.root, ch.root) <= 2 && circularDist(ch.root, nextChord.root) <= 2;
    if (chBetweenDistinctNeighbors && smallSteps) {
      return `${ch.raw} relie chromatiquement ${prev.raw} et ${nextChord.raw}`;
    }
  }

  const d = getDegree(ch, key);
  if (d?.roman.startsWith("(")) {
    return `Emprunt modal : couleur hors ${key.mode === "minor" ? "mineur naturel" : "majeur"} (${key.label})`;
  }
  return null;
}

type ImprovTabId = "simple" | "couleur" | "tension";

function clipImprovLines(lines: string[]): string[] {
  return lines.slice(0, 3);
}

function getBlockImprovTabs(block: MusicalBlock, key: KeyAnalysis): Record<ImprovTabId, string[]> {
  const a = block.chords[0]?.raw ?? "…";
  const b = block.chords[1]?.raw ?? "…";
  const c = block.chords[2]?.raw ?? "…";
  const d = block.chords[3]?.raw ?? "…";
  const line = block.melodicSegment.join(" → ");
  const tk = block.targetKeyFr;

  switch (block.type) {
    case "ii-V-I majeur":
      return {
        simple: clipImprovLines([
          `→ Arpège ${a.replace(/7$/, "")}6 → Ab dim7 → ${c.replace(/maj7?$/i, "")}6`,
          "→ Suis la note guide (3e du ii → 3e du V)",
          `→ Gamme ${tk} sur tout le bloc`,
        ]),
        couleur: clipImprovLines([
          "→ Enclosure vers 3e de I : demi-tons encadrants",
          `→ Arpège Fm sur ${b} (couleur ♭9)`,
          "→ Substitution diatonique : Em sur I majeur",
        ]),
        tension: clipImprovLines([
          `→ Db7 substitue ${b} (tritonique)`,
          `→ Gamme altérée sur ${b}`,
          "→ Superposition Bm7 sur V = son 13",
        ]),
      };
    case "ii-V-I mineur":
      return {
        simple: clipImprovLines([
          `→ Gamme ${tk} harmonique sur tout le bloc`,
          `→ Suis la ligne guides : ${line}`,
          `→ Arpège ${c} en résolution`,
        ]),
        couleur: clipImprovLines([
          `→ F dim7 sur ${b} (= ${b}♭9)`,
          `→ Bb7 substitue ${b} (tritonique)`,
          `→ Enclosure vers ${noteName(block.chords[2]?.root ?? 0)}`,
        ]),
        tension: clipImprovLines([
          `→ Gamme altérée sur ${b}`,
          "→ Chromatisme descendant vers i",
          "→ Double substitution tritonique",
        ]),
      };
    case "Cadence mineure complète": {
      const tonicPc = block.chords[0]?.root ?? 0;
      const lead = noteName((tonicPc + 11) % 12);
      const tonicN = noteName(tonicPc);
      return {
        simple: clipImprovLines([
          `→ Gamme ${tk} harmonique sur tout le bloc`,
          `→ ${a}6 → ${b}6 → F dim7 → ${d}6`,
          `→ Ligne : ${line} · À retenir : ${lead} tombe sur ${tonicN}`,
        ]),
        couleur: clipImprovLines([
          `→ Penser Do majeur sur ${b} (substitution)`,
          `→ F dim7 sur ${c} (même couleur)`,
          "→ Appoggiature sensible → tonique au retour",
        ]),
        tension: clipImprovLines([
          `→ Bb7 substitue ${c} (version moderne)`,
          `→ Chromatisme ${c} : G G# → A (ex. La min)`,
          "→ Arpège diminué avant résolution",
        ]),
      };
    }
    case "Dominantes enchaînées":
      return {
        simple: clipImprovLines([
          "→ Arpège dominant 7 sur chaque accord",
          "→ La note guide descend chromatiquement",
          "→ Anticipe chaque résolution d'une croche",
        ]),
        couleur: clipImprovLines([
          "→ Dim7 un demi-ton au-dessus de chaque dom7",
          "→ Jouer l'arpège de résolution en anticipation",
          "→ Enclosure sur chaque résolution",
        ]),
        tension: clipImprovLines([
          "→ Substitutions tritoniques alternées",
          "→ Chromatisme continu sur les fondamentales",
          "→ Altéré sur le dernier V avant résolution",
        ]),
      };
    case "Turnaround":
      return {
        simple: clipImprovLines([
          "→ Arpège de chaque accord",
          `→ Ligne guides : ${line}`,
          "→ Phrase tournante (deux mesures)",
        ]),
        couleur: clipImprovLines([
          "→ Eb7 substitue A7 (VI7)",
          "→ Db7 substitue G7 (V7)",
          "→ Enclosure sur chaque résolution",
        ]),
        tension: clipImprovLines([
          "→ Version tout substitué : C → Eb → D → Db → C",
          "→ Chromatisme total descendant",
          "→ Altéré sur les deux dominantes",
        ]),
      };
    case "Turnaround mineur":
      return {
        simple: clipImprovLines([
          `→ Rester en ${tk} sur i et iv`,
          `→ ${b} comme V/iv vers ${c}`,
          `→ ${d} rouvre la boucle vers i`,
        ]),
        couleur: clipImprovLines([
          "→ Couleur ♭9 sur V/iv et sur V",
          "→ Tritonique sur les deux dominantes",
          "→ Médiante majeure relative sur iv",
        ]),
        tension: clipImprovLines([
          "→ Gamme altérée sur chaque dom7",
          "→ Chromatisme sur fondamentales i–V",
          "→ Double tritonique",
        ]),
      };
    case "Cadence mineure courte":
      return {
        simple: clipImprovLines([
          `→ Gamme ${tk} harmonique`,
          `→ Arpège ${a} puis tension sur ${b}`,
          "→ Sensible → tonique",
        ]),
        couleur: clipImprovLines([
          `→ F dim7 sur ${b}`,
          `→ Tritonique sur ${b}`,
          "→ Enclosure vers tonique",
        ]),
        tension: clipImprovLines([
          `→ Gamme altérée sur ${b}`,
          "→ Chromatisme entrant sur i",
          "→ Approche diminuée",
        ]),
      };
    case "Cadence de quarte":
      return {
        simple: clipImprovLines([
          `→ Gamme ${tk} sur tout le bloc`,
          `→ Arpège ${a} puis ${b}`,
          "→ Repos → mouvement vers iv",
        ]),
        couleur: clipImprovLines([
          "→ Penser la relative majeure sur iv",
          "→ Sixte napolitaine si tu prolonges",
          "→ Mouvement par quartes ascendant",
        ]),
        tension: clipImprovLines([
          "→ Phrygien bref sur iv",
          "→ Chromatisme entre les fondamentales",
          "→ Préparer V ou emprunt modal",
        ]),
      };
    case "V-I":
      return {
        simple: clipImprovLines([
          `→ Arpège ${a} puis repos sur ${b}`,
          "→ 3e et ♭7 du V vers 3e de I",
          `→ Gamme diatonique (${tk})`,
        ]),
        couleur: clipImprovLines([
          "→ Tritonique sur V",
          "→ Enclosure sur la 3e de I",
          "→ SubV si turnaround après",
        ]),
        tension: clipImprovLines([
          "→ Altéré sur V",
          "→ Chromatisme sur la quinte de I",
          "→ Dim7 de passage",
        ]),
      };
    case "Accord isolé":
      return getChordAloneTabs(block.chords[0], key);
    default:
      return {
        simple: clipImprovLines(["→ Écouter le rubato du thème", "→ Répéter une cellule rythmique", "→ Laisser de l’air"]),
        couleur: clipImprovLines(["→ Chromatisme de voisinage", "→ Quartes", "→ Plans par intervalles"]),
        tension: clipImprovLines(["→ Altéré si contexte V", "→ Diminution", "→ Superpositions"]),
      };
  }
}

function isChordMinorFamily(ch: ParsedChord): boolean {
  return ch.quality === "min" || ch.quality === "min7" || ch.quality === "min6";
}

function isChordDomFamily(ch: ParsedChord): boolean {
  return ch.quality === "dom7";
}

function isChordMajFamily(ch: ParsedChord): boolean {
  return ch.quality === "maj" || ch.quality === "maj7";
}

function getChordAloneTabs(ch: ParsedChord, key: KeyAnalysis): Record<ImprovTabId, string[]> {
  const relMaj = noteName((ch.root + 3) % 12);
  const harmTonic = isChordDomFamily(ch) ? noteFr((ch.root + 5) % 12) : noteFr(key.root);

  if (isChordMinorFamily(ch)) {
    return {
      simple: clipImprovLines([
        "→ Arpège mineur (1 ♭3 5)",
        "→ Arpège mineur 6 (1 ♭3 5 6)",
        "→ Gamme mineure naturelle",
      ]),
      couleur: clipImprovLines([
        ...(ch.quality === "min6" ? ["→ Gamme dorienne (6 majeure)"] : ["→ Couleur phrygienne brève"]),
        `→ Substitution : arpège ${relMaj} majeur (ex. ${ch.raw} → ${relMaj})`,
        "→ Arpège mineur 9 (1 ♭3 5 ♭7 9)",
      ]),
      tension: clipImprovLines([
        "→ Gamme mineure harmonique",
        "→ Dim7 un demi-ton en dessous comme approche",
        "→ Chromatisme de liaison",
      ]),
    };
  }
  if (isChordDomFamily(ch)) {
    return {
      simple: clipImprovLines([
        "→ Arpège dominant 7 (1 3 5 ♭7)",
        `→ Gamme min. harmonique de la tonique visée (${harmTonic})`,
        "→ Mixolydien avec passing tones",
      ]),
      couleur: clipImprovLines([
        `→ Dim7 un demi-ton au-dessus (${noteName((ch.root + 1) % 12)} dim7)`,
        `→ Arpège mineur sur ♭7 (${noteName((ch.root + 10) % 12)}m)`,
        "→ Pentatonique mineure de la tonique visée",
      ]),
      tension: clipImprovLines([
        `→ Substitution tritonique (${noteName((ch.root + 6) % 12)}7)`,
        "→ Gamme altérée (♭9 ♯9 ♯11 ♭13)",
        "→ Gamme diminuée ton / demi-ton",
      ]),
    };
  }
  if (isChordMajFamily(ch)) {
    return {
      simple: clipImprovLines([
        "→ Arpège majeur (1 3 5)",
        "→ Arpège majeur 6 (1 3 5 6)",
        "→ Gamme majeure",
      ]),
      couleur: clipImprovLines([
        "→ Arpège majeur 6/9 (1 3 5 6 9)",
        "→ Pentatonique majeure",
        "→ Substitution : arpège du III (ex. Cmaj → Em)",
      ]),
      tension: clipImprovLines([
        "→ Superposition V7 (ex. sur Cmaj → G7)",
        "→ Chromatisme vers 3e ou 7e",
        "→ Lydien b7 sur emprunt suivant",
      ]),
    };
  }
  return {
    simple: clipImprovLines(["→ Arpège des notes fortes", "→ Voix limitées", "→ Chanter puis jouer"]),
    couleur: clipImprovLines(["→ Chromatisme de voisinage", "→ Quartes / quintes", "→ Plans par intervalles"]),
    tension: clipImprovLines(["→ Altéré si dominante implicite", "→ Diminution", "→ Superpositions libres"]),
  };
}

function blocksInDisplayOrder(blocks: MusicalBlock[]): MusicalBlock[] {
  const minStartByRaw = new Map<string, number>();
  for (const bl of blocks) {
    if (bl.type !== "Accord isolé" || bl.chords.length !== 1) continue;
    const raw = bl.chords[0].raw;
    const m = minStartByRaw.get(raw);
    if (m === undefined || bl.startIndex < m) minStartByRaw.set(raw, bl.startIndex);
  }
  return blocks.filter((bl) => {
    if (bl.type !== "Accord isolé" || bl.chords.length !== 1) return true;
    const raw = bl.chords[0].raw;
    return bl.startIndex === minStartByRaw.get(raw);
  });
}

function gatherIsolateMeasureBars(raw: string, blocks: MusicalBlock[], slots: ChordSlot[]): number[] {
  const bars = new Set<number>();
  for (const bl of blocks) {
    if (bl.type !== "Accord isolé" || bl.chords.length !== 1 || bl.chords[0].raw !== raw) continue;
    const bar = slots.find((s) => s.flatIndex === bl.startIndex)?.bar ?? bl.startIndex + 1;
    bars.add(bar);
  }
  return [...bars].sort((x, y) => x - y);
}

function typeLabel(type: BlockType, targetKeyFr: string): string {
  if (type === "Cadence mineure complète") return `Cadence mineure · ${targetKeyFr}`;
  if (type === "Cadence mineure courte") return `Résolution mineure · ${targetKeyFr}`;
  if (type === "Cadence de quarte") return `Mouvement vers la sous-dominante · ${targetKeyFr}`;
  if (type === "Turnaround mineur") return `Turnaround mineur · ${targetKeyFr}`;
  const short = type.replace(" majeur", "").replace(" mineur", "");
  return `${short} · ${targetKeyFr}`;
}

// ─── Block matchers ────────────────────────────────────────────────────────────

/** Mineur (triade, 7e ou 6te) : même fonction harmonique pour les cadences mineures. */
function isMin7(ch: ParsedChord) {
  return ch.quality === "min7" || ch.quality === "min" || ch.quality === "min6";
}
function isDom7(ch: ParsedChord) {
  return ch.quality === "dom7";
}
function isMaj7(ch: ParsedChord) {
  return ch.quality === "maj7" || ch.quality === "maj";
}
function isHalfDim(ch: ParsedChord) {
  return ch.quality === "min7b5" || ch.quality === "dim";
}

function matchesIiVImajeur(a: ParsedChord, b: ParsedChord, c: ParsedChord, tonic: number) {
  return a.root === (tonic + 2) % 12 && isMin7(a) && b.root === (tonic + 7) % 12 && isDom7(b) && c.root === tonic && isMaj7(c);
}

function matchesIiVImineur(a: ParsedChord, b: ParsedChord, c: ParsedChord, tonic: number) {
  return a.root === (tonic + 2) % 12 && isHalfDim(a) && b.root === (tonic + 7) % 12 && isDom7(b) && c.root === tonic && isMin7(c);
}

function matchesVI(a: ParsedChord, tonic: number) {
  return a.root === (tonic + 9) % 12 && isDom7(a);
}

function matchesTurnaround(c0: ParsedChord, c1: ParsedChord, c2: ParsedChord, c3: ParsedChord, tonic: number) {
  return (
    c0.root === tonic && isMaj7(c0) &&
    matchesVI(c1, tonic) &&
    c2.root === (tonic + 2) % 12 && isMin7(c2) &&
    c3.root === (tonic + 7) % 12 && isDom7(c3)
  );
}

function matchesVIpair(a: ParsedChord, b: ParsedChord, tonic: number, major: boolean) {
  if (!isDom7(a)) return false;
  if (major) return a.root === (tonic + 7) % 12 && b.root === tonic && isMaj7(b);
  return a.root === (tonic + 7) % 12 && b.root === tonic && isMin7(b);
}

/** i–iv en tonalité mineure (ex. Am – Dm). */
function matchesMinorImIv(a: ParsedChord, b: ParsedChord, tonic: number) {
  return a.root === tonic && isMin7(a) && b.root === (tonic + 5) % 12 && isMin7(b);
}

/** Cadence mineure swing : i – iv – V7 – i (ex. Am Dm E7 Am). */
function matchesMinorSwingCadence(
  c0: ParsedChord,
  c1: ParsedChord,
  c2: ParsedChord,
  c3: ParsedChord,
  tonic: number,
) {
  return (
    c0.root === tonic &&
    isMin7(c0) &&
    c1.root === (tonic + 5) % 12 &&
    isMin7(c1) &&
    c2.root === (tonic + 7) % 12 &&
    isDom7(c2) &&
    c3.root === tonic &&
    isMin7(c3)
  );
}

/** Turnaround mineur : i – V7/iv – iv – V7 (ex. Am A7 Dm E7). */
function matchesMinorTurnaround(
  c0: ParsedChord,
  c1: ParsedChord,
  c2: ParsedChord,
  c3: ParsedChord,
  tonic: number,
) {
  return (
    c0.root === tonic &&
    isMin7(c0) &&
    c1.root === tonic &&
    isDom7(c1) &&
    c2.root === (tonic + 5) % 12 &&
    isMin7(c2) &&
    c3.root === (tonic + 7) % 12 &&
    isDom7(c3)
  );
}

/** i – V7 (ex. Am E7). */
function matchesMinorCadenceShort(a: ParsedChord, b: ParsedChord, tonic: number) {
  return a.root === tonic && isMin7(a) && b.root === (tonic + 7) % 12 && isDom7(b);
}

function secondaryDomChainLength(chords: ParsedChord[], start: number): number {
  if (!isDom7(chords[start])) return 0;
  let len = 1;
  while (start + len < chords.length) {
    const curr = chords[start + len - 1];
    const next = chords[start + len];
    if (!isDom7(next) || next.root !== (curr.root + 5) % 12) break;
    len++;
  }
  return len >= 2 ? len : 0;
}

function buildCadenceMemoryCard(
  type: BlockType,
  slice: ParsedChord[],
  targetKeyFr: string,
  melodicSegment: string[],
): CadenceMemoryCard | undefined {
  const progression = slice.map((c) => c.raw).join(" → ");
  const lineDetails = `Ligne : ${melodicSegment.join(" → ")}`;

  if (type === "Cadence mineure complète") {
    const tonicPc = slice[0].root;
    const lead = noteName((tonicPc + 11) % 12);
    const tonicN = noteName(tonicPc);
    return {
      headline: `CADENCE MINEURE · ${targetKeyFr}`,
      progression,
      romansLine: "i → iv → V7 → i",
      lineDetails,
      energyLine: "repos → mouvement → tension → retour",
      hookLine: `À retenir : ${lead} tombe sur ${tonicN}`,
    };
  }
  if (type === "Cadence mineure courte") {
    const tonicPc = slice[0].root;
    const lead = noteName((tonicPc + 11) % 12);
    const tonicN = noteName(tonicPc);
    return {
      headline: `RÉSOLUTION MINEURE · ${targetKeyFr}`,
      progression,
      romansLine: "i → V7",
      lineDetails,
      energyLine: "repos → tension",
      hookLine: `À retenir : ${lead} tombe sur ${tonicN}`,
    };
  }
  if (type === "Cadence de quarte") {
    return {
      headline: `MOUVEMENT VERS LA SOUS-DOMINANTE · ${targetKeyFr}`,
      progression,
      romansLine: "i → iv",
      lineDetails,
      energyLine: "repos → mouvement",
    };
  }
  if (type === "Turnaround mineur") {
    return {
      headline: `TURNAROUND MINEUR · ${targetKeyFr}`,
      progression,
      romansLine: "i → V7/iv → iv → V7",
      lineDetails,
      energyLine: "repos → tension → mouvement → tension",
    };
  }
  if (type === "ii-V-I majeur") {
    return {
      headline: `CADENCE MAJEURE · ${targetKeyFr}`,
      progression,
      romansLine: "ii → V7 → I",
      lineDetails,
      energyLine: "mouvement → tension → repos",
      hookLine: "À retenir : la 7e du V résout sur la 3e de I",
    };
  }
  if (type === "ii-V-I mineur") {
    return {
      headline: `CADENCE MINEURE (iiø–V–i) · ${targetKeyFr}`,
      progression,
      romansLine: "iiø → V7 → i",
      lineDetails,
      energyLine: "tension → tension → repos",
    };
  }
  if (type === "Turnaround") {
    return {
      headline: `TURNAROUND MAJEUR · ${targetKeyFr}`,
      progression,
      romansLine: "Imaj7 → VI7 → ii → V7",
      lineDetails,
      energyLine: "repos → tension → mouvement → tension",
    };
  }
  return undefined;
}

function buildMusicalBlock(
  type: BlockType,
  start: number,
  slice: ParsedChord[],
  targetKeyFr: string,
  key: KeyAnalysis,
  secondaryDoms: SecondaryDom[],
  globalLinePcs: number[],
): MusicalBlock {
  const segmentPcs = globalLinePcs.slice(start, start + slice.length);
  const melodicSegment = segmentPcs.map(noteName);
  const commonNote = findBlockCommonNoteStrict(segmentPcs, slice);
  const energy = blockEnergy(type, slice);
  const whisper = blockWhisper(energy, commonNote, type);
  const borderVariant = energy === "repos" ? "repos" : "tension";

  const navMain =
    melodicSegment.length > 5
      ? `${melodicSegment[0]} → … → ${melodicSegment[melodicSegment.length - 1]}`
      : melodicSegment.join(" → ");
  const navLine2 = melodicSegment.length > 5 ? melodicSegment.join(" → ") : undefined;

  const django = buildDjangoVocabulary(slice, type);

  let energyArc: string | undefined;
  if (type === "Cadence mineure complète") {
    energyArc = "repos → mouvement → tension → retour";
  } else if (type === "Cadence de quarte") {
    energyArc = "repos → mouvement";
  } else if (type === "Cadence mineure courte") {
    energyArc = "repos → tension";
  } else if (type === "Turnaround mineur") {
    energyArc = "repos → tension → mouvement → tension";
  } else if (type === "ii-V-I majeur") {
    energyArc = "mouvement → tension → repos";
  } else if (type === "ii-V-I mineur") {
    energyArc = "tension → tension → repos";
  } else if (type === "Turnaround") {
    energyArc = "repos → tension → mouvement → tension";
  }

  const memoryCard = buildCadenceMemoryCard(type, slice, targetKeyFr, melodicSegment);

  return {
    type,
    typeLabel: typeLabel(type, targetKeyFr),
    startIndex: start,
    endIndex: start + slice.length - 1,
    chords: slice,
    chordsDisplay: slice.map((c) => c.raw).join(" → "),
    targetKeyFr,
    navigation: navMain,
    navigationLine2: navLine2,
    energy,
    energyArc,
    whisper,
    commonNote,
    melodicSegment,
    simpleLines: buildSimpleLines(slice, commonNote),
    tenseLines: buildTenseLines(slice),
    guidesManoucheLine: formatGuidesManoucheOneLine(buildGuideStepsStrict(slice, segmentPcs)),
    djangoVocab: django.core,
    djangoIndications: django.indications,
    fullAnalysis: buildFullAnalysis(type, slice, key, secondaryDoms, melodicSegment, start),
    borderVariant,
    memoryCard,
  };
}

function detectMusicalBlocks(
  chords: ParsedChord[],
  key: KeyAnalysis,
  secondaryDoms: SecondaryDom[],
  globalLinePcs: number[],
): MusicalBlock[] {
  const blocks: MusicalBlock[] = [];
  const used = new Set<number>();
  const n = chords.length;

  const isFree = (i: number, len: number) => {
    if (i + len > n) return false;
    for (let k = 0; k < len; k++) if (used.has(i + k)) return false;
    return true;
  };
  const mark = (i: number, len: number) => {
    for (let k = 0; k < len; k++) used.add(i + k);
  };

  // 4 accords : cadence mineure complète → turnaround mineur → turnaround majeur
  for (let i = 0; i <= n - 4; i++) {
    if (!isFree(i, 4)) continue;
    const [c0, c1, c2, c3] = chords.slice(i, i + 4);
    let placed = false;
    for (let tonic = 0; tonic < 12 && !placed; tonic++) {
      if (matchesMinorSwingCadence(c0, c1, c2, c3, tonic)) {
        blocks.push(
          buildMusicalBlock(
            "Cadence mineure complète",
            i,
            [c0, c1, c2, c3],
            `${noteFr(tonic)} mineur`,
            key,
            secondaryDoms,
            globalLinePcs,
          ),
        );
        mark(i, 4);
        placed = true;
      }
    }
    if (placed) continue;
    for (let tonic = 0; tonic < 12 && !placed; tonic++) {
      if (matchesMinorTurnaround(c0, c1, c2, c3, tonic)) {
        blocks.push(
          buildMusicalBlock(
            "Turnaround mineur",
            i,
            [c0, c1, c2, c3],
            `${noteFr(tonic)} mineur`,
            key,
            secondaryDoms,
            globalLinePcs,
          ),
        );
        mark(i, 4);
        placed = true;
      }
    }
    if (placed) continue;
    for (let tonic = 0; tonic < 12 && !placed; tonic++) {
      if (matchesTurnaround(c0, c1, c2, c3, tonic)) {
        const tk = `${noteFr(tonic)} majeur`;
        blocks.push(buildMusicalBlock("Turnaround", i, [c0, c1, c2, c3], tk, key, secondaryDoms, globalLinePcs));
        mark(i, 4);
        placed = true;
      }
    }
  }

  for (let i = 0; i <= n - 3; i++) {
    if (!isFree(i, 3)) continue;
    const [a, b, c] = chords.slice(i, i + 3);
    let matched = false;
    for (let tonic = 0; tonic < 12; tonic++) {
      if (matchesIiVImajeur(a, b, c, tonic)) {
        blocks.push(
          buildMusicalBlock("ii-V-I majeur", i, [a, b, c], `${noteFr(tonic)} majeur`, key, secondaryDoms, globalLinePcs),
        );
        mark(i, 3);
        matched = true;
        break;
      }
    }
    if (matched) continue;
    for (let tonic = 0; tonic < 12; tonic++) {
      if (matchesIiVImineur(a, b, c, tonic)) {
        blocks.push(
          buildMusicalBlock("ii-V-I mineur", i, [a, b, c], `${noteFr(tonic)} mineur`, key, secondaryDoms, globalLinePcs),
        );
        mark(i, 3);
        matched = true;
        break;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    if (used.has(i)) continue;
    const len = secondaryDomChainLength(chords, i);
    if (len >= 2 && isFree(i, len)) {
      const slice = chords.slice(i, i + len);
      const tk = noteFr((slice[len - 1].root + 5) % 12);
      blocks.push(buildMusicalBlock("Dominantes enchaînées", i, slice, tk, key, secondaryDoms, globalLinePcs));
      mark(i, len);
    }
  }

  for (let i = 0; i <= n - 2; i++) {
    if (!isFree(i, 2)) continue;
    const [a, b] = chords.slice(i, i + 2);
    let matched = false;
    for (let tonic = 0; tonic < 12 && !matched; tonic++) {
      if (matchesMinorCadenceShort(a, b, tonic)) {
        blocks.push(
          buildMusicalBlock(
            "Cadence mineure courte",
            i,
            [a, b],
            `${noteFr(tonic)} mineur`,
            key,
            secondaryDoms,
            globalLinePcs,
          ),
        );
        mark(i, 2);
        matched = true;
      }
    }
    if (matched) continue;
    for (let tonic = 0; tonic < 12 && !matched; tonic++) {
      if (matchesVIpair(a, b, tonic, true)) {
        blocks.push(buildMusicalBlock("V-I", i, [a, b], `${noteFr(tonic)} majeur`, key, secondaryDoms, globalLinePcs));
        mark(i, 2);
        matched = true;
        break;
      }
      if (matchesVIpair(a, b, tonic, false)) {
        blocks.push(buildMusicalBlock("V-I", i, [a, b], `${noteFr(tonic)} mineur`, key, secondaryDoms, globalLinePcs));
        mark(i, 2);
        matched = true;
        break;
      }
    }
    if (matched) continue;
    for (let tonic = 0; tonic < 12 && !matched; tonic++) {
      if (matchesMinorImIv(a, b, tonic)) {
        blocks.push(
          buildMusicalBlock(
            "Cadence de quarte",
            i,
            [a, b],
            `${noteFr(tonic)} mineur`,
            key,
            secondaryDoms,
            globalLinePcs,
          ),
        );
        mark(i, 2);
        matched = true;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    if (used.has(i)) continue;
    const ch = chords[i];
    const tk = keyFr(key);
    blocks.push(buildMusicalBlock("Accord isolé", i, [ch], tk, key, secondaryDoms, globalLinePcs));
    used.add(i);
  }

  return blocks.sort((a, b) => a.startIndex - b.startIndex);
}

function buildSkeleton(blocks: MusicalBlock[], secondaryDoms: SecondaryDom[]): string {
  if (blocks.length === 0) return "Squelette : —";
  const main =
    blocks.find((b) => b.type.startsWith("ii-V-I")) ??
    blocks.find((b) => b.type === "Cadence mineure complète") ??
    blocks.find((b) => b.type === "Turnaround mineur") ??
    blocks[0];
  let line = `Squelette : ${main.type.replace(" majeur", "").replace(" mineur", "").replace(" complète", "")} vers ${main.targetKeyFr}`;
  const secOutside = secondaryDoms.filter(
    (s) => !blocks.some((b) => s.index >= b.startIndex && s.index <= b.endIndex),
  );
  const secInOther = secondaryDoms.filter((s) => {
    const b = blocks.find((bl) => s.index >= bl.startIndex && s.index <= bl.endIndex);
    return b && b.type !== "Dominantes enchaînées";
  });
  const extras = [...secOutside, ...secInOther];
  if (extras.length > 0) {
    const names = [...new Set(extras.map((s) => s.chord))].join(", ");
    line += ` · dominante secondaire ${names}`;
  }
  return line;
}

function analyzeGrid(grid: GridState): GridAnalysis | null {
  const slots = flattenGrid(grid);
  if (slots.length === 0) return null;

  const parsed = slots
    .map((s) => parseChord(s.input))
    .filter((c): c is ParsedChord => c !== null);

  if (parsed.length === 0) return null;

  const key = detectKey(parsed);
  const secondaryDoms = detectSecondaryDominants(parsed, key);
  const globalLinePcs = traceStrictGuideLine(parsed);
  const globalGuideLine = globalLinePcs.map(noteName);
  const pieceAnchoringNote = findPieceAnchoringNote(parsed);
  const blocks = detectMusicalBlocks(parsed, key, secondaryDoms, globalLinePcs);
  const skeleton = buildSkeleton(blocks, secondaryDoms);
  const approachLine = `${key.label} · ${skeleton.replace(/^Squelette : /, "")}`;
  const cellPalette = buildCellPalette(parsed, key, blocks, secondaryDoms);

  return {
    key,
    skeleton,
    approachLine,
    globalGuideLine,
    pieceAnchoringNote,
    blocks,
    slots,
    pieceName: grid.name,
    measureCount: grid.measures.length,
    parsedSequence: parsed,
    secondaryDoms,
    cellPalette,
  };
}

// ─── Presets ───────────────────────────────────────────────────────────────────

const PRESETS: { name: string; grid: GridState }[] = [
  {
    name: "Minor Swing",
    grid: {
      name: "Minor Swing",
      timeSignature: "4/4",
      measures: [
        { chords: ["Am6"] },
        { chords: ["%"] },
        { chords: ["Dm"] },
        { chords: ["%"] },
        { chords: ["E7"] },
        { chords: ["%"] },
        { chords: ["Am6"] },
        { chords: ["%"] },
        { chords: ["Dm"] },
        { chords: ["%"] },
        { chords: ["Am6"] },
        { chords: ["%"] },
        { chords: ["E7"] },
        { chords: ["Bb7"] },
        { chords: ["Am6"] },
        { chords: ["E7"] },
      ],
    },
  },
  {
    name: "Autumn Leaves",
    grid: {
      name: "Autumn Leaves",
      timeSignature: "4/4",
      measures: [
        { chords: ["Cm7"] }, { chords: ["F7"] }, { chords: ["Bbmaj7"] }, { chords: ["Ebmaj7"] },
        { chords: ["Am7b5"] }, { chords: ["D7"] }, { chords: ["Gm7"] }, { chords: ["C7"] },
        { chords: ["Fm7"] }, { chords: ["Bb7"] }, { chords: ["Ebmaj7"] }, { chords: ["Abmaj7"] },
        { chords: ["Dm7"] }, { chords: ["G7"] }, { chords: ["Cm7"] }, { chords: ["C7"] },
      ],
    },
  },
  {
    name: "Rhythm changes",
    grid: gridFromChordList("Rhythm changes", ["Bbmaj7", "G7", "Cm7", "F7", "Bbmaj7"]),
  },
  {
    name: "All The Things",
    grid: gridFromChordList("All The Things", ["Fmaj7", "Em7b5", "A7", "Dm7", "Db7", "Cmaj7"]),
  },
];

// ─── Cartes bloc / accord (impro) ─────────────────────────────────────────────

function chordRowPaletteClass(role: CellPaletteRole): string {
  const base = "mx-0.5 box-border rounded-sm border";
  switch (role) {
    case "skeleton":
      return `${base} bg-[#0d2b1a] border-[#2d7a4f]`;
    case "substitution":
      return `${base} bg-[#0d1929] border-[#2d5a8a]`;
    case "color":
      return `${base} bg-[#2b1a00] border-[#8a5a00]`;
    default:
      return `${base} bg-[#12121a] border-[#2a2a3a]`;
  }
}

function chordTextToneClass(role: CellPaletteRole, display: string, isPct: boolean): string {
  if (display === "") return "text-[#3a3a46]";
  if (role !== "neutral") return "text-white hover:text-white";
  if (isPct) return "text-[#c9a86c] hover:text-[#e8dcc8]";
  return "text-[#e4e4dc] hover:text-white";
}

function GridPaletteLegend() {
  const item = (dotColor: string, label: string) => (
    <div className="flex max-w-[15rem] flex-col items-center gap-1.5 text-center sm:max-w-[17rem]">
      <span
        className="shrink-0 rounded-full"
        style={{ width: 20, height: 20, backgroundColor: dotColor }}
        aria-hidden
      />
      <span className="font-mono text-[13px] leading-snug tracking-tight text-[#7a7a86]">{label}</span>
    </div>
  );
  return (
    <div className="mb-3 flex flex-wrap items-end justify-center gap-x-14 gap-y-4 sm:justify-start sm:gap-x-20">
      {item("#2d7a4f", "Squelette — accords principaux de la tonalité")}
      {item("#2d5a8a", "Dominante / Substitution — tension harmonique")}
      {item("#8a5a00", "Couleur / Emprunt — accord hors tonalité")}
    </div>
  );
}

function ChordAlonePanel({ chord, k }: { chord: ParsedChord; k: KeyAnalysis }) {
  const [subTab, setSubTab] = useState<ImprovTabId>("simple");
  const tabs = getChordAloneTabs(chord, k);
  const heads: { id: ImprovTabId; label: string }[] = [
    { id: "simple", label: "SIMPLE" },
    { id: "couleur", label: "COULEUR" },
    { id: "tension", label: "TENSION" },
  ];
  return (
    <div className="rounded border border-[#2a2a34] bg-[#14141c] px-2.5 py-2">
      <p className="font-mono text-[11px] text-[#9a9a92]">{chord.raw}</p>
      <div className="mt-1.5 flex flex-wrap gap-x-0.5 gap-y-0.5 font-mono text-[9px]">
        {heads.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`rounded px-1 py-0.5 tracking-wide transition ${
              subTab === id ? "bg-[#22222c] text-[#b8b8ae]" : "text-[#555] hover:text-[#777]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mt-1.5 space-y-0.5 font-mono text-[10px] leading-relaxed text-[#8f8f86]">
        {tabs[subTab].map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </div>
    </div>
  );
}

function BlockImprovCard({ block, analysis }: { block: MusicalBlock; analysis: GridAnalysis }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ImprovTabId>("simple");
  const [chordAloneOpen, setChordAloneOpen] = useState(false);
  const [djangoOpen, setDjangoOpen] = useState(false);
  const [fullOpen, setFullOpen] = useState(false);
  const border =
    block.borderVariant === "repos" ? "border-[#1e3a2a]" : "border-[#2a3a5c]";

  const improvTabs = getBlockImprovTabs(block, analysis.key);
  const parsed = analysis.parsedSequence;
  const ctxLines: string[] = [];
  for (let i = block.startIndex; i <= block.endIndex && ctxLines.length < 3; i++) {
    const h = harmonicContextForChordIndex(i, parsed, analysis.secondaryDoms, analysis.key);
    if (h) ctxLines.push(h);
  }

  const uniqueChords: ParsedChord[] = [];
  const seenRaw = new Set<string>();
  for (const ch of block.chords) {
    if (seenRaw.has(ch.raw)) continue;
    seenRaw.add(ch.raw);
    uniqueChords.push(ch);
  }

  const isolateBars =
    block.type === "Accord isolé" && block.chords.length === 1
      ? gatherIsolateMeasureBars(block.chords[0].raw, analysis.blocks, analysis.slots)
      : [];

  const tabHeads: { id: ImprovTabId; label: string }[] = [
    { id: "simple", label: "SIMPLE" },
    { id: "couleur", label: "COULEUR" },
    { id: "tension", label: "TENSION" },
  ];

  return (
    <article className={`relative w-full rounded-lg border ${border} bg-[#12121a] px-4 py-5 sm:px-5`}>
      <button
        type="button"
        onClick={() => {
          setOpen((o) => {
            if (o) {
              setChordAloneOpen(false);
              setDjangoOpen(false);
            }
            return !o;
          });
        }}
        className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-md text-[#666] transition hover:bg-[#1a1a24] hover:text-[#aaa]"
        aria-expanded={open}
        aria-label={open ? "Réduire" : "Détails"}
      >
        <span className="text-xl leading-none">{open ? "−" : "+"}</span>
      </button>

      <p className="pr-12 font-mono text-[20px] leading-snug tracking-tight text-[#e8e8e0]">
        {block.chords.map((c, i) => (
          <span key={i}>
            {i > 0 && <span className="mx-1.5 font-light text-[#444]">→</span>}
            {c.raw}
          </span>
        ))}
      </p>

      <p className="mt-1.5 text-[13px] text-[#666]">{block.typeLabel}</p>

      {isolateBars.length > 1 && (
        <p className="mt-2 font-mono text-[10px] leading-snug text-[#5a5a66]">
          Même symbole aux mesures {isolateBars.join(", ")} — une fiche ; répétitions en « % » dans la grille.
        </p>
      )}

      {block.commonNote && (
        <p className="mt-3 font-mono text-[15px] font-medium text-white/90">
          Note du bloc : <span className="text-white">{block.commonNote}</span>
        </p>
      )}

      {ctxLines.length > 0 && (
        <div className="mt-3 space-y-0.5 border-t border-[#1a1a22] pt-2">
          {ctxLines.map((ln, i) => (
            <p key={i} className="font-mono text-[10px] leading-snug text-[#5c5c68]">
              {ln}
            </p>
          ))}
        </div>
      )}

      <div className="mt-4 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold leading-snug text-white/85 sm:text-[16px]">
            {block.navigation}
          </p>
          {block.navigationLine2 && (
            <p className="mt-1.5 font-mono text-[13px] leading-relaxed text-[#888]">
              {block.navigationLine2}
            </p>
          )}
          {block.whisper && (
            <p className="mt-2 text-[13px] italic text-[#666]">{block.whisper}</p>
          )}
        </div>
        <span className="max-w-[min(220px,42%)] shrink-0 pt-1 text-right text-[10px] leading-snug text-[#777]">
          {block.energyArc ?? (
            <span className="uppercase tracking-wider text-[#666]">{block.energy}</span>
          )}
        </span>
      </div>

      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <div className="overflow-hidden">
          <div className="mt-5 space-y-3 border-t border-[#1e1e28] pt-3">
            <p className="font-mono text-[9px] uppercase tracking-[0.22em] text-[#555]">Impro · bloc (priorité)</p>
            <div className="flex flex-wrap gap-x-0.5 gap-y-0.5 font-mono text-[10px]">
              {tabHeads.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`rounded px-1.5 py-0.5 tracking-wide transition ${
                    tab === id ? "bg-[#1e1e28] text-[#c4c4bc]" : "text-[#555] hover:text-[#888]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="space-y-0.5 font-mono text-[11px] leading-relaxed text-[#a0a096]">
              {improvTabs[tab].map((line, li) => (
                <p key={li}>{line}</p>
              ))}
            </div>
            <p className="font-mono text-[10px] leading-snug text-[#5a5a66]">Notes guides · {block.guidesManoucheLine}</p>

            <button
              type="button"
              onClick={() => setChordAloneOpen((v) => !v)}
              className="mt-2 text-left font-mono text-[10px] text-[#5c5c68] underline-offset-2 hover:text-[#8a8a80] hover:underline"
            >
              {chordAloneOpen ? "masquer l’accord seul" : "voir l’accord seul"}
            </button>
            {chordAloneOpen && (
              <div className="mt-3 space-y-3 border-t border-[#25252e] pt-3">
                <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-[#555]">Secondaire · par accord</p>
                {uniqueChords.map((ch) => (
                  <ChordAlonePanel key={`${block.startIndex}-${ch.raw}`} chord={ch} k={analysis.key} />
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => setDjangoOpen((v) => !v)}
              className="mt-2 text-left font-mono text-[10px] text-[#5c5c68] underline-offset-2 hover:text-[#8a8a80] hover:underline"
            >
              {djangoOpen ? "masquer secrets django" : "secrets django ↓"}
            </button>
            {djangoOpen && (
              <div className="mt-3 space-y-3 border-t border-[#25252e] pt-3">
                <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-[#5a8060]">
                  Secrets Django · par accord
                </p>
                {block.djangoVocab.map((section, si) => (
                  <div key={si} className="space-y-1">
                    <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-[#4a7055]">
                      {section.subtitle}
                    </p>
                    {section.lines.map((line, li) => (
                      <p key={li} className="font-mono text-[11px] leading-relaxed text-[#a0a096]">
                        {line}
                      </p>
                    ))}
                  </div>
                ))}
                <div className="space-y-1 border-t border-[#1e1e28] pt-2">
                  <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-[#4a7055]">
                    {block.djangoIndications.subtitle}
                  </p>
                  {block.djangoIndications.lines.map((line, li) => (
                    <p key={li} className="font-mono text-[11px] leading-relaxed text-[#a0a096]">
                      {line}
                    </p>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setFullOpen((o) => !o)}
        className="mt-4 text-[12px] text-[#555] underline-offset-2 hover:text-[#888] hover:underline"
      >
        {fullOpen ? "masquer l'analyse" : "analyse complète"}
      </button>
      {fullOpen && (
        <p className="mt-2 text-[12px] leading-relaxed text-[#666]">{block.fullAnalysis}</p>
      )}
    </article>
  );
}

function formatEnergyArc(blocks: MusicalBlock[]): string {
  if (blocks.length === 0) return "—";
  const e = blocks.map((b) => b.energy);
  const out: string[] = [e[0]];
  for (let i = 1; i < e.length; i++) {
    if (e[i] !== e[i - 1]) out.push(e[i]);
  }
  return out.join(" → ");
}

function CadenceMemoryCardView({ card }: { card: CadenceMemoryCard }) {
  const body = [
    card.progression,
    card.romansLine,
    "",
    card.lineDetails,
    `Énergie : ${card.energyLine}`,
    ...(card.hookLine ? [card.hookLine] : []),
  ].join("\n");

  return (
    <div className="border border-[#3a3a44] bg-[#101018] px-3 py-2.5">
      <p className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-[#7a7a85]">{card.headline}</p>
      <pre className="mt-2 font-mono text-[11px] leading-relaxed text-[#b5b5aa] whitespace-pre-wrap">{body}</pre>
    </div>
  );
}

function MemoryCard({ analysis }: { analysis: GridAnalysis }) {
  const title = analysis.pieceName.trim() || "Sans titre";
  const structureBody = analysis.skeleton.replace(/^Squelette : /, "");
  const structure = `${structureBody} · ${analysis.measureCount} mesure${analysis.measureCount > 1 ? "s" : ""}`;
  const rule = "─────────────────────────────";

  return (
    <div className="mb-8 border border-[#2c2c36] bg-[#0e0e15] px-4 py-3.5 sm:px-5">
      <p className="font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-[#6f6f7a]">
        CARTE MÉMOIRE · {title}
      </p>
      <p className="mt-2 font-mono text-[10px] leading-none tracking-tight text-[#3f3f4a]">{rule}</p>
      <pre className="mt-2.5 font-mono text-[12px] leading-[1.55] text-[#a5a59c] whitespace-pre-wrap">
{`Tonalité     : ${analysis.key.label}
Structure    : ${structure}
Note ancrage : ${analysis.pieceAnchoringNote ?? "—"}
Ligne guide  : ${analysis.globalGuideLine.join(" → ")}
Énergie      : ${formatEnergyArc(analysis.blocks)}`}
      </pre>
      <p className="mt-2.5 font-mono text-[10px] leading-none tracking-tight text-[#3f3f4a]">{rule}</p>
    </div>
  );
}

function AnalysisSection({
  analysis,
  onPlayGuideLine,
  onPlayChordsAndGuide,
}: {
  analysis: GridAnalysis;
  onPlayGuideLine?: () => void;
  /** Grille + ligne guide globale, même début, durée ligne calée sur la durée totale des accords. */
  onPlayChordsAndGuide?: () => void;
}) {
  return (
    <section className="mt-10">
      <p className="mb-8 text-[13px] tracking-wide text-[#666]">{analysis.skeleton}</p>

      <div className="mb-10 space-y-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <p className="text-[11px] uppercase tracking-[0.18em] text-[#555]">Ligne guide</p>
          {onPlayGuideLine && (
            <button
              type="button"
              onClick={onPlayGuideLine}
              title="Écouter la ligne (1 note / s)"
              aria-label="Jouer la ligne guide mélodique"
              className="rounded border border-[#2e2e38] bg-[#14141c] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[#7a7a88] transition hover:border-[#45454f] hover:text-[#c8c8d0]"
            >
              ▶
            </button>
          )}
        </div>
        <p className="whitespace-normal break-words font-mono text-[clamp(1.35rem,6.5vw,1.95rem)] font-semibold leading-relaxed tracking-tight text-white">
          {analysis.globalGuideLine.join(" → ")}
        </p>
        {onPlayChordsAndGuide && (
          <div className="mt-2">
            <button
              type="button"
              onClick={onPlayChordsAndGuide}
              title="Joue la grille (accords) et la ligne guide en même temps, sur la même durée totale"
              aria-label="Jouer accords et ligne guide ensemble"
              className="rounded-md border border-[#35353e] bg-[#14141c] px-2.5 py-1.5 text-left font-mono text-[10px] leading-snug text-[#9a9aa4] transition hover:border-amber-600/40 hover:text-amber-300/95"
            >
              <span className="mr-1.5 text-[#7a7a88]">▶</span>
              Accord + ligne guide
            </button>
          </div>
        )}
        <p className="text-[12px] text-[#555]">
          Réf. manouche : maj. / min. → 3e + 6te · dominante → 3e + 7e bémol · ≤ 1 ton entre accords
        </p>
      </div>

      <div className="mb-10">
        <p className="text-[11px] uppercase tracking-[0.18em] text-[#555]">Note d&apos;ancrage</p>
        <p className="mt-1 font-mono text-[clamp(1.2rem,5.5vw,1.65rem)] font-semibold text-white">
          {analysis.pieceAnchoringNote ?? "—"}
        </p>
      </div>

      <p className="mb-10 text-[13px] leading-relaxed text-[#666]">
        <span className="text-[#555]">Approche du morceau · </span>
        {analysis.approachLine}
      </p>

      <MemoryCard analysis={analysis} />

      {analysis.blocks.some((b) => b.memoryCard) && (
        <div className="mb-10">
          <p className="mb-3 text-[11px] uppercase tracking-[0.18em] text-[#555]">Cadences · cartes mémoire</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(() => {
              const seen = new Set<string>();
              return analysis.blocks.filter((b): b is MusicalBlock & { memoryCard: CadenceMemoryCard } => {
                if (!b.memoryCard) return false;
                const k = `${b.type}\t${b.targetKeyFr}`;
                if (seen.has(k)) return false;
                seen.add(k);
                return true;
              });
            })().map((block, i) => (
              <CadenceMemoryCardView key={`cadence-card-${block.type}-${block.targetKeyFr}-${i}`} card={block.memoryCard} />
            ))}
          </div>
        </div>
      )}

      <div className="space-y-4">
        {blocksInDisplayOrder(analysis.blocks).map((block, i) => (
          <BlockImprovCard key={`${block.startIndex}-${i}`} block={block} analysis={analysis} />
        ))}
      </div>
    </section>
  );
}

// ─── UI ────────────────────────────────────────────────────────────────────────

export default function Home() {
  const [grid, setGrid] = useState<GridState>(createDefaultGrid);
  const [showLibrary, setShowLibrary] = useState(false);
  const [savedGrids, setSavedGrids] = useState<SavedGrid[]>([]);
  const [saveToast, setSaveToast] = useState<string | null>(null);
  const [editFocus, setEditFocus] = useState<{ bar: number; slot: number } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [playbackHighlight, setPlaybackHighlight] = useState<{ barIdx: number; slotIdx: number } | null>(null);
  const [playbackBpm, setPlaybackBpm] = useState(120);
  const [audioStatus, setAudioStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");

  const gridRef = useRef(grid);
  gridRef.current = grid;

  const playbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playbackRunningRef = useRef(false);
  const playbackIndexRef = useRef(0);
  const playbackStepsRef = useRef<PlaybackStep[]>([]);
  const guidePcsRef = useRef<number[]>([]);

  const analysis = useMemo(() => analyzeGrid(grid), [grid]);

  const guidePcsPlayback = useMemo(() => {
    if (!analysis) return [];
    return noteNamesToPitchClasses(analysis.globalGuideLine);
  }, [analysis]);
  guidePcsRef.current = guidePcsPlayback;

  const stopPlayback = useCallback(() => {
    playbackRunningRef.current = false;
    if (playbackTimeoutRef.current !== null) {
      clearTimeout(playbackTimeoutRef.current);
      playbackTimeoutRef.current = null;
    }
    playbackStepsRef.current = [];
    playbackIndexRef.current = 0;
    setPlaybackHighlight(null);
    releaseSalamanderPianoNow();
  }, []);

  const startPlayback = useCallback(() => {
    void (async () => {
      try {
        await ensureToneAudioReady();
        if (!isSalamanderPianoLoaded()) {
          setAudioStatus("loading");
          await initSalamanderPianoFromUserGesture();
        }
        setAudioStatus("ready");

        stopPlayback();
        const steps = buildPlaybackSteps(grid, playbackBpm);
        if (steps.length === 0) return;
        playbackRunningRef.current = true;
        playbackStepsRef.current = steps;
        playbackIndexRef.current = 0;

        const runStep = () => {
          void (async () => {
            if (!playbackRunningRef.current) return;
            const seq = playbackStepsRef.current;
            const i = playbackIndexRef.current;
            if (seq.length === 0 || i >= seq.length) {
              stopPlayback();
              return;
            }
            const step = seq[i];
            setPlaybackHighlight({ barIdx: step.barIdx, slotIdx: step.slotIdx });
            const g = gridRef.current;
            const resolved = resolveChordAt(g, step.barIdx, step.slotIdx);
            const p = parseChord(resolved);
            if (p) {
              const chordDur = Math.min(2, Math.max(0.12, step.durSec * 0.95));
              const fi = flatIndexForChordCell(g, step.barIdx, step.slotIdx);
              const guideMidi =
                fi !== null && fi < guidePcsRef.current.length
                  ? guidePcToMidiOct5(guidePcsRef.current[fi]!)
                  : null;
              await playToneChordWithGuide(chordToMidiNotesOct3(p), guideMidi, chordDur, 60, 90);
            }
            playbackIndexRef.current = i + 1;
            playbackTimeoutRef.current = setTimeout(runStep, step.durSec * 1000);
          })();
        };

        runStep();
      } catch {
        setAudioStatus("error");
      }
    })();
  }, [grid, playbackBpm, stopPlayback]);

  const playChordsWithGlobalGuide = useCallback(() => {
    if (!analysis) return;
    primeAudioFromUserGesture();
    void (async () => {
      try {
        await ensureToneAudioReady();
        if (!isSalamanderPianoLoaded()) {
          setAudioStatus("loading");
          await initSalamanderPianoFromUserGesture();
        }
        setAudioStatus("ready");

        stopPlayback();
        const steps = buildPlaybackSteps(grid, playbackBpm);
        if (steps.length === 0) return;
        const pcs = noteNamesToPitchClasses(analysis.globalGuideLine);
        if (pcs.length === 0) return;

        const totalChordDur = steps.reduce((acc, s) => acc + s.durSec, 0);
        const n = pcs.length;
        const secPerNote = Math.max(0.1, totalChordDur / n);
        const noteDurationSec = Math.min(
          Math.max(secPerNote * 0.88, 0.12),
          Math.min(2.4, totalChordDur * 0.55),
        );

        await playToneGuideLineOct5(pcs, secPerNote, noteDurationSec, 78);

        playbackRunningRef.current = true;
        playbackStepsRef.current = steps;
        playbackIndexRef.current = 0;

        const runStep = () => {
          void (async () => {
            if (!playbackRunningRef.current) return;
            const seq = playbackStepsRef.current;
            const i = playbackIndexRef.current;
            if (seq.length === 0 || i >= seq.length) {
              stopPlayback();
              return;
            }
            const step = seq[i];
            setPlaybackHighlight({ barIdx: step.barIdx, slotIdx: step.slotIdx });
            const g = gridRef.current;
            const resolved = resolveChordAt(g, step.barIdx, step.slotIdx);
            const p = parseChord(resolved);
            if (p) {
              const chordDur = Math.min(2, Math.max(0.12, step.durSec * 0.95));
              await playToneChordOct3(chordToMidiNotesOct3(p), chordDur, 68);
            }
            playbackIndexRef.current = i + 1;
            playbackTimeoutRef.current = setTimeout(runStep, step.durSec * 1000);
          })();
        };

        runStep();
      } catch {
        setAudioStatus("error");
      }
    })();
  }, [analysis, grid, playbackBpm, stopPlayback]);

  useEffect(() => () => stopPlayback(), [stopPlayback]);

  const canPlayback = useMemo(
    () => buildPlaybackSteps(grid, playbackBpm).length > 0,
    [grid, playbackBpm],
  );

  const refreshLibrary = useCallback(() => {
    setSavedGrids(loadAllGrids());
  }, []);

  useEffect(() => {
    if (!saveToast) return;
    const t = setTimeout(() => setSaveToast(null), 2500);
    return () => clearTimeout(t);
  }, [saveToast]);

  const updateMeasureChord = useCallback((barIdx: number, slotIdx: number, value: string) => {
    setGrid((prev) => {
      const measures = prev.measures.map((m, i) => {
        if (i !== barIdx) return m;
        const chords = [...m.chords];
        chords[slotIdx] = value;
        return { chords };
      });
      return { ...prev, measures };
    });
  }, []);

  const addChordSlot = useCallback((barIdx: number) => {
    setGrid((prev) => {
      const measures = prev.measures.map((m, i) => {
        if (i !== barIdx || m.chords.length >= MAX_CHORDS_PER_MEASURE) return m;
        return { chords: [...m.chords, ""] };
      });
      return { ...prev, measures };
    });
  }, []);

  const removeChordSlot = useCallback((barIdx: number, slotIdx: number) => {
    setGrid((prev) => {
      const measures = prev.measures.map((m, i) => {
        if (i !== barIdx) return m;
        if (m.chords.length <= 1) return { chords: [""] };
        return { chords: m.chords.filter((_, j) => j !== slotIdx) };
      });
      return { ...prev, measures };
    });
  }, []);

  const addMeasure = useCallback(() => {
    setGrid((prev) => ({ ...prev, measures: [...prev.measures, emptyMeasure()] }));
  }, []);

  const loadGrid = useCallback((g: GridState) => {
    stopPlayback();
    setImportOpen(false);
    setImportText("");
    setGrid({
      ...g,
      measures: g.measures.map((m) => {
        const chords = m.chords.slice(0, MAX_CHORDS_PER_MEASURE);
        return { chords: chords.length ? chords : [""] };
      }),
    });
    setShowLibrary(false);
  }, [stopPlayback]);

  const saveGrid = useCallback(() => {
    const name = grid.name.trim() || "Sans titre";
    const grids = loadAllGrids();
    const existing = grids.findIndex((g) => g.name === name);
    const entry: SavedGrid = {
      ...grid,
      name,
      id: existing >= 0 ? grids[existing].id : crypto.randomUUID(),
      savedAt: Date.now(),
      measures: grid.measures.map((m) => ({ chords: [...m.chords] })),
    };
    if (existing >= 0) grids[existing] = entry;
    else grids.unshift(entry);
    persistGrids(grids);
    setGrid((prev) => ({ ...prev, name }));
    setSaveToast(`« ${name} » sauvegardée`);
    refreshLibrary();
  }, [grid, refreshLibrary]);

  const deleteGrid = useCallback((id: string) => {
    persistGrids(loadAllGrids().filter((g) => g.id !== id));
    refreshLibrary();
  }, [refreshLibrary]);

  const removeLastMeasure = useCallback(() => {
    setGrid((prev) => {
      if (prev.measures.length <= 1) return prev;
      return { ...prev, measures: prev.measures.slice(0, -1) };
    });
  }, []);

  const expandPercentOnFocus = useCallback((barIdx: number, slotIdx: number) => {
    setGrid((prev) => {
      const v = prev.measures[barIdx]?.chords[slotIdx]?.trim();
      if (v !== "%") return prev;
      const r = resolveChordAt(prev, barIdx, slotIdx);
      if (!r) return prev;
      const measures = prev.measures.map((m) => ({ chords: [...m.chords] }));
      measures[barIdx].chords[slotIdx] = r;
      return { ...prev, measures };
    });
  }, []);

  const playGlobalGuideLine = useCallback(() => {
    primeAudioFromUserGesture();
    void (async () => {
      if (!analysis) return;
      const pcs = noteNamesToPitchClasses(analysis.globalGuideLine);
      if (pcs.length === 0) return;
      try {
        await ensureToneAudioReady();
        if (!isSalamanderPianoLoaded()) {
          setAudioStatus("loading");
          await initSalamanderPianoFromUserGesture();
        }
        setAudioStatus("ready");
        await playToneGuideLineOct5(pcs, 1.5, 1.5, 82);
      } catch {
        setAudioStatus("error");
      }
    })();
  }, [analysis]);

  const guideLinePlayable = useMemo(
    () => (analysis ? noteNamesToPitchClasses(analysis.globalGuideLine).length > 0 : false),
    [analysis],
  );

  const chordsAndGuidePlayable = useMemo(
    () => canPlayback && guideLinePlayable,
    [canPlayback, guideLinePlayable],
  );

  const finalizeChordSlot = useCallback((barIdx: number, slotIdx: number) => {
    setGrid((prev) => {
      const measures = prev.measures.map((m) => ({ chords: [...m.chords] }));
      const row = measures[barIdx];
      if (!row) return prev;

      const v = row.chords[slotIdx]?.trim() ?? "";
      if (v && v !== "%") {
        const prevChord = getResolvedPreviousChord(prev, barIdx, slotIdx);
        if (prevChord && v.toLowerCase() === prevChord.toLowerCase()) {
          measures[barIdx].chords[slotIdx] = "%";
        }
      }

      const v2 = measures[barIdx].chords[slotIdx]?.trim() ?? "";
      if (v2 && v2 !== "%") {
        const parts = splitChordSymbolsInCell(v2);
        if (parts.length > 1 && parts.every((p) => parseChord(p) !== null)) {
          const before = measures[barIdx].chords.slice(0, slotIdx);
          const after = measures[barIdx].chords.slice(slotIdx + 1);
          let merged = [...before, ...parts, ...after]
            .map((x) => x.trim())
            .filter((x) => x);
          if (merged.length === 0) merged = [""];
          merged = merged.slice(0, MAX_CHORDS_PER_MEASURE);
          measures[barIdx].chords = merged;
        }
      }

      return { ...prev, measures };
    });
    setEditFocus((cur) =>
      cur?.bar === barIdx && cur?.slot === slotIdx ? null : cur,
    );
  }, []);

  return (
    <div className="min-h-full bg-[#080810] text-[#e8e8e0] font-sans">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-10">
        {audioStatus === "idle" && (
          <p className="mb-6 text-center text-[11px] leading-relaxed text-zinc-500">
            Premier clic sur <span className="font-mono text-zinc-400">▶ Play</span> ou sur un accord : chargement
            des samples (~5 Mo) puis activation du son.
          </p>
        )}
        {audioStatus === "loading" && (
          <p className="mb-6 text-center text-[11px] tracking-wide text-zinc-500">Chargement audio…</p>
        )}
        {audioStatus === "error" && (
          <p className="mb-6 text-center text-[11px] text-red-400/85">
            Impossible de charger les samples piano (réseau ou CORS).
          </p>
        )}
        <header className="mb-8">
          <h1 className="text-xl font-light tracking-tight text-[#e8e8e0] sm:text-2xl">
            {grid.name.trim() || "Sans titre"}
          </h1>
          <p className="mt-1 text-[13px] text-[#666]">
            {grid.timeSignature} · {grid.measures.length} mesures
          </p>
        </header>

        {/* Presets */}
        <section className="mb-8">
          <p className="mb-3 text-xs font-medium uppercase tracking-wider text-zinc-600">
            Progressions types
          </p>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => loadGrid(p.grid)}
                className="rounded-full border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs text-zinc-400 transition hover:border-amber-500/40 hover:text-amber-400"
              >
                {p.name}
              </button>
            ))}
          </div>
          <div className="mt-4">
            <button
              type="button"
              onClick={() => {
                setImportOpen(true);
                setImportText("");
              }}
              className="rounded-lg border border-zinc-700 bg-zinc-900/40 px-3 py-2 text-xs text-zinc-400 transition hover:border-zinc-600 hover:text-zinc-300"
            >
              Importer une grille
            </button>
          </div>
          {importOpen && (
            <div className="mt-4 rounded-lg border border-zinc-800 bg-[#0e0e14] p-4">
              <p className="mb-2 text-[11px] leading-relaxed text-zinc-500">
                Chaque mot = un accord · <span className="font-mono text-zinc-400">|</span> ou saut de ligne =
                nouvelle mesure · max {MAX_CHORDS_PER_MEASURE} accords par mesure
              </p>
              <textarea
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                rows={8}
                className="w-full resize-y rounded-lg border border-zinc-700 bg-zinc-900/80 p-3 font-mono text-sm leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/40 focus:outline-none focus:ring-1 focus:ring-amber-500/15"
                placeholder={"Am6 Am6 Dm Dm\nE7 E7 Am6 Am6"}
                spellCheck={false}
              />
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={parseImportedGridText(importText) === null}
                  onClick={() => {
                    const measures = parseImportedGridText(importText);
                    if (!measures?.length) return;
                    stopPlayback();
                    setGrid((prev) => ({ ...prev, measures }));
                    setImportOpen(false);
                    setImportText("");
                    setEditFocus(null);
                  }}
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2 text-xs font-medium text-amber-400 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  Importer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportOpen(false);
                    setImportText("");
                  }}
                  className="rounded-lg border border-zinc-700 bg-zinc-900/60 px-4 py-2 text-xs text-zinc-500 transition hover:border-zinc-600 hover:text-zinc-300"
                >
                  Annuler
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Grid editor */}
        <section className="mb-10 rounded-lg border border-[#1e1e28] bg-[#12121a] p-4 sm:p-5">
          <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end">
            <div className="flex-1 min-w-[200px]">
              <label className="mb-1.5 block text-xs uppercase tracking-wider text-zinc-600">
                Nom de la grille
              </label>
              <input
                type="text"
                value={grid.name}
                onChange={(e) => setGrid((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="Autumn Leaves"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900/80 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/50 focus:outline-none focus:ring-1 focus:ring-amber-500/20"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs uppercase tracking-wider text-zinc-600">
                Mesure
              </label>
              <select
                value={grid.timeSignature}
                onChange={(e) =>
                  setGrid((prev) => ({
                    ...prev,
                    timeSignature: e.target.value as TimeSignature,
                  }))
                }
                className="rounded-lg border border-zinc-700 bg-zinc-900/80 px-3 py-2 text-sm text-zinc-100 focus:border-amber-500/50 focus:outline-none"
              >
                {TIME_SIGNATURES.map((ts) => (
                  <option key={ts} value={ts}>
                    {ts}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={saveGrid}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs font-medium text-amber-400 transition hover:bg-amber-500/20"
              >
                Sauvegarder
              </button>
              <button
                type="button"
                onClick={() => {
                  refreshLibrary();
                  setShowLibrary(true);
                }}
                className="rounded-lg border border-zinc-700 px-4 py-2 text-xs text-zinc-400 transition hover:border-zinc-500 hover:text-zinc-200"
              >
                Mes grilles
              </button>
            </div>
          </div>

          {saveToast && (
            <p className="mb-4 text-xs text-emerald-400/90">{saveToast}</p>
          )}

          <div className="mb-4">
            <h2 className="text-sm font-medium text-zinc-300">
              Grille · {grid.measures.length} mesure{grid.measures.length > 1 ? "s" : ""} · {grid.timeSignature}
            </h2>
          </div>

          {analysis && <GridPaletteLegend />}

          <div className="overflow-x-auto pb-1 [-webkit-overflow-scrolling:touch]">
            <table
              className="border-collapse border border-[#3d3d48] bg-[#3d3d48]"
              style={{ tableLayout: "fixed" }}
            >
              <tbody>
                {Array.from({ length: Math.ceil(grid.measures.length / 4) }, (_, row) => (
                  <tr key={row}>
                    {[0, 1, 2, 3].map((colIdx) => {
                      const barIdx = row * 4 + colIdx;
                      if (barIdx >= grid.measures.length) {
                        return (
                          <td
                            key={`pad-${row}-${colIdx}`}
                            style={{ width: CELL_PX, height: CELL_PX }}
                            className="border border-[#3d3d48] bg-[#0a0a10] p-0 box-border"
                            aria-hidden
                          />
                        );
                      }
                      const measure = grid.measures[barIdx];
                      return (
                        <td
                          key={barIdx}
                          style={{ width: CELL_PX, height: CELL_PX, maxWidth: CELL_PX }}
                          className="group relative box-border overflow-hidden border border-[#3d3d48] bg-[#0f0f14] p-0 align-top"
                        >
                          <span className="pointer-events-none absolute left-2 top-2 z-[1] font-mono text-[8px] leading-none tracking-tight text-[#5a5a66]">
                            {barIdx + 1}
                          </span>
                          <div
                            className="flex h-full min-h-0 flex-col justify-center px-2 pb-7 pt-5"
                            onClick={(e) => {
                              if ((e.target as HTMLElement).closest("button")) return;
                              if ((e.target as HTMLElement).closest("input")) return;
                              setEditFocus({ bar: barIdx, slot: 0 });
                            }}
                          >
                            {measure.chords.map((chord, slotIdx) => {
                              const resolved = resolveChordAt(grid, barIdx, slotIdx);
                              const flatIdx = flatIndexForChordCell(grid, barIdx, slotIdx);
                              const paletteRole =
                                analysis && flatIdx !== null ? analysis.cellPalette[flatIdx] ?? "neutral" : "neutral";
                              const rowPaletteClass = analysis ? chordRowPaletteClass(paletteRole) : chordRowPaletteClass("neutral");
                              const parsed = parseChord(
                                chord.trim() === "%" ? resolved : chord,
                              );
                              const editing =
                                editFocus?.bar === barIdx && editFocus?.slot === slotIdx;
                              const display = chord.trim();
                              const isPct = display === "%";
                              const toneClass = chordTextToneClass(paletteRole, display, isPct);
                              const compact = measure.chords.length > 1;
                              const chordTextClass = compact
                                ? slotIdx === 0
                                  ? "text-[17px] sm:text-[19px]"
                                  : "text-[14px] sm:text-[16px]"
                                : "text-[22px] sm:text-[26px]";

                              const playbackGlow =
                                playbackHighlight?.barIdx === barIdx &&
                                playbackHighlight?.slotIdx === slotIdx
                                  ? " shadow-[0_0_16px_rgba(255,255,255,0.26)] ring-1 ring-white/25"
                                  : "";

                              if (editing) {
                                return (
                                  <div
                                    key={slotIdx}
                                    className={`relative flex min-h-[2.25rem] items-center justify-center py-0.5 ${rowPaletteClass}${playbackGlow}`}
                                  >
                                    <input
                                      autoFocus
                                      type="text"
                                      value={chord}
                                      onChange={(e) =>
                                        updateMeasureChord(barIdx, slotIdx, e.target.value)
                                      }
                                      onFocus={() => {
                                        expandPercentOnFocus(barIdx, slotIdx);
                                      }}
                                      onBlur={() => finalizeChordSlot(barIdx, slotIdx)}
                                      placeholder=""
                                    className={`w-full min-w-0 bg-transparent text-center font-mono ${chordTextClass} font-medium leading-none tracking-tight outline-none placeholder:text-zinc-600 focus:outline-none ${toneClass}`}
                                      spellCheck={false}
                                    />
                                    {parsed === null && resolved.trim() !== "" && (
                                      <span className="pointer-events-none absolute bottom-0 text-[9px] leading-none text-red-400/75">
                                        ?
                                      </span>
                                    )}
                                  </div>
                                );
                              }

                              return (
                                <div
                                  key={slotIdx}
                                  className={`relative flex min-h-[2.25rem] items-center justify-center py-0.5 ${rowPaletteClass}${playbackGlow}`}
                                >
                                  <button
                                    type="button"
                                    data-chord-hit
                                    aria-label={
                                      display === ""
                                        ? `Mesure ${barIdx + 1}, accord vide`
                                        : `Éditer ${display}`
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      primeAudioFromUserGesture();
                                      if (parsed) {
                                        void (async () => {
                                          try {
                                            await ensureToneAudioReady();
                                            if (!isSalamanderPianoLoaded()) {
                                              setAudioStatus("loading");
                                              await initSalamanderPianoFromUserGesture();
                                            }
                                            setAudioStatus("ready");
                                            await playToneChordOct3(chordToMidiNotesOct3(parsed), 2, 72);
                                          } catch {
                                            setAudioStatus("error");
                                          }
                                        })();
                                      }
                                      setEditFocus({ bar: barIdx, slot: slotIdx });
                                    }}
                                    className={`max-w-full truncate px-1 text-center font-mono ${chordTextClass} font-medium leading-none tracking-tight transition ${toneClass}`}
                                  >
                                    {display === "" ? "\u00a0" : display}
                                  </button>
                                  {parsed === null && resolved.trim() !== "" && (
                                    <span className="pointer-events-none absolute bottom-0 text-[8px] leading-none text-red-400/70">
                                      ?
                                    </span>
                                  )}
                                  {measure.chords.length > 1 && slotIdx === 1 && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        removeChordSlot(barIdx, slotIdx);
                                      }}
                                      className="absolute -right-0.5 top-1/2 -translate-y-1/2 px-1 font-mono text-[11px] leading-none text-[#45454f] opacity-0 transition hover:text-red-400/90 group-hover:opacity-100"
                                      aria-label="Retirer le 2e accord"
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          {measure.chords.length < MAX_CHORDS_PER_MEASURE && (
                            <button
                              type="button"
                              data-add-slot
                              onClick={(e) => {
                                e.stopPropagation();
                                addChordSlot(barIdx);
                                setEditFocus({ bar: barIdx, slot: 1 });
                              }}
                              className="absolute bottom-1.5 right-1.5 z-[1] rounded px-1 py-0.5 font-mono text-[11px] leading-none text-[#4a4a56] transition hover:text-[#9a9aa8]"
                              title="Ajouter un 2e accord dans la mesure"
                            >
                              +
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={addMeasure}
              className="rounded-md border border-[#3a3a44] bg-[#16161f] px-5 py-2 text-xs font-medium text-[#b0b0a8] transition hover:border-amber-600/45 hover:text-amber-400"
            >
              + Mesure
            </button>
            <button
              type="button"
              onClick={removeLastMeasure}
              disabled={grid.measures.length <= 1}
              className="rounded-md border border-[#3a3a44] bg-[#16161f] px-5 py-2 text-xs font-medium text-[#b0b0a8] transition hover:border-red-900/50 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-25"
            >
              − Mesure
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-3 text-[11px] text-[#6a6a74]">
            <button
              type="button"
              onClick={() => {
                primeAudioFromUserGesture();
                startPlayback();
              }}
              disabled={!canPlayback}
              className="rounded border border-[#35353e] bg-[#14141c] px-2 py-1 font-mono text-[10px] leading-none text-[#9a9aa4] transition hover:border-[#4a4a56] hover:text-[#d8d8e0] disabled:cursor-not-allowed disabled:opacity-35"
            >
              ▶ Play
            </button>
            <button
              type="button"
              onClick={stopPlayback}
              className="rounded border border-[#35353e] bg-[#14141c] px-2 py-1 font-mono text-[10px] leading-none text-[#9a9aa4] transition hover:border-[#4a4a56] hover:text-[#d8d8e0]"
            >
              ■ Stop
            </button>
            <label className="flex items-center gap-2">
              <span className="tabular-nums">{playbackBpm}</span>
              <span>BPM</span>
              <input
                type="range"
                min={60}
                max={200}
                value={playbackBpm}
                onChange={(e) => setPlaybackBpm(Number(e.target.value))}
                className="h-1 w-[120px] cursor-pointer appearance-none rounded-full bg-[#2a2a34] accent-[#7a7a88]"
              />
            </label>
          </div>
        </section>

        {/* Library modal */}
        {showLibrary && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onClick={() => setShowLibrary(false)}
          >
            <div
              className="max-h-[80vh] w-full max-w-md overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
                <h2 className="text-sm font-medium text-zinc-200">Mes grilles</h2>
                <button
                  type="button"
                  onClick={() => setShowLibrary(false)}
                  className="text-zinc-500 hover:text-zinc-300"
                >
                  ✕
                </button>
              </div>
              <div className="max-h-[60vh] overflow-y-auto p-2">
                {savedGrids.length === 0 ? (
                  <p className="px-3 py-8 text-center text-sm text-zinc-600">
                    Aucune grille sauvegardée. Créez une grille puis cliquez sur Sauvegarder.
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {savedGrids.map((g) => (
                      <li
                        key={g.id}
                        className="flex items-center gap-2 rounded-lg px-3 py-3 hover:bg-zinc-800/50"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-zinc-200">
                            {g.name}
                          </p>
                          <p className="text-xs text-zinc-600">
                            {g.timeSignature} · {g.measures.length} mesures ·{" "}
                            {new Date(g.savedAt).toLocaleDateString("fr-FR")}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => loadGrid(g)}
                          className="shrink-0 rounded-lg bg-amber-500/10 px-3 py-1.5 text-xs text-amber-400 hover:bg-amber-500/20"
                        >
                          Ouvrir
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteGrid(g.id)}
                          className="shrink-0 rounded-lg px-2 py-1.5 text-xs text-zinc-600 hover:text-red-400"
                        >
                          Suppr.
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}

        {analysis ? (
          <AnalysisSection
            analysis={analysis}
            onPlayGuideLine={guideLinePlayable ? playGlobalGuideLine : undefined}
            onPlayChordsAndGuide={chordsAndGuidePlayable ? playChordsWithGlobalGuide : undefined}
          />
        ) : (
          <p className="mt-8 text-[13px] text-[#666]">
            Saisissez au moins un accord valide.
          </p>
        )}
      </div>
    </div>
  );
}

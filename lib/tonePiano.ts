/**
 * Piano Salamander — Web Audio natif (fetch + decodeAudioData + BufferSource).
 * Même base d’URL que Tone.js ; pas de dépendance Tone pour éviter les silences
 * liés au contexte / au chargement.
 */

const SALAMANDER_BASE = "https://tonejs.github.io/audio/salamander/";

const SALAMANDER_KEYS = [
  "A0", "C1", "D#1", "F#1", "A1", "C2", "D#2", "F#2", "A2", "C3", "D#3", "F#3", "A3", "C4", "D#4", "F#4", "A4", "C5", "D#5", "F#5", "A5", "C6", "D#6", "F#6", "A6", "C7", "D#7", "F#7", "A7", "C8",
] as const;

function salamanderFileName(noteKey: string): string {
  return `${noteKey.replace(/#/g, "s")}.mp3`;
}

/** Ex. "C4", "D#1" → MIDI (C4 = 60, A0 = 21). */
export function noteKeyToMidi(noteKey: string): number {
  const m = noteKey.trim().match(/^([A-Ga-g])([#b]?)(\d+)$/);
  if (!m) throw new Error(`Note invalide: ${noteKey}`);
  const L = m[1].toUpperCase();
  const acc = (m[2] ?? "") as "" | "#" | "b";
  const oct = parseInt(m[3], 10);
  const key = `${L}${acc}`;
  const pcTable: Record<string, number> = {
    C: 0,
    "C#": 1,
    Db: 1,
    D: 2,
    "D#": 3,
    Eb: 3,
    E: 4,
    F: 5,
    "F#": 6,
    Gb: 6,
    G: 7,
    "G#": 8,
    Ab: 8,
    A: 9,
    "A#": 10,
    Bb: 10,
    B: 11,
  };
  const pc = pcTable[key];
  if (pc === undefined) throw new Error(`Note inconnue: ${noteKey}`);
  return (oct + 1) * 12 + pc;
}

let audioCtx: AudioContext | null = null;
/** Sortie unique : évite les chemins où la destination n’est pas reliée correctement. */
let masterGain: GainNode | null = null;

const buffersByRootMidi = new Map<number, AudioBuffer>();
let sampleRootMidis: number[] = [];
let initPromise: Promise<void> | null = null;

const activeSources: AudioBufferSourceNode[] = [];

function getAudioContextCtor(): typeof AudioContext {
  if (typeof window === "undefined") {
    return AudioContext;
  }
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? AudioContext;
}

function getMasterGain(ctx: AudioContext): GainNode {
  if (!masterGain || masterGain.context !== ctx) {
    masterGain = ctx.createGain();
    masterGain.gain.value = 1;
    masterGain.connect(ctx.destination);
  }
  return masterGain;
}

function getCtx(): AudioContext {
  if (typeof window === "undefined") {
    throw new Error("AudioContext nécessite le navigateur");
  }
  if (!audioCtx) {
    const AC = getAudioContextCtor();
    if (!AC) {
      throw new Error("Web Audio API indisponible (AudioContext)");
    }
    audioCtx = new AC({ latencyHint: "interactive" });
    getMasterGain(audioCtx);
  }
  return audioCtx;
}

export function isSalamanderPianoLoaded(): boolean {
  return buffersByRootMidi.size > 0;
}

export function primeAudioFromUserGesture(): void {
  if (typeof window === "undefined") return;
  try {
    const nav = navigator as Navigator & { audioSession?: { type?: string } };
    if (nav.audioSession && typeof nav.audioSession === "object") {
      nav.audioSession.type = "playback";
    }
  } catch {
    /* noop */
  }
  const c = getCtx();
  getMasterGain(c);
  if (c.state === "suspended") void c.resume();
}

export async function ensureToneAudioReady(): Promise<void> {
  const c = getCtx();
  if (c.state === "suspended") {
    await c.resume();
  }
}

function findClosestRootMidi(targetMidi: number): number {
  if (sampleRootMidis.length === 0) throw new Error("Piano non chargé");
  let best = sampleRootMidis[0]!;
  let bestD = Math.abs(targetMidi - best);
  for (const s of sampleRootMidis) {
    const d = Math.abs(targetMidi - s);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

async function ensureCtxRunning(ctx: AudioContext): Promise<void> {
  if (ctx.state !== "running") await ctx.resume();
}

/**
 * Ligne guide : timbre type vibraphone jazz — attaque courte, décroissance exponentielle,
 * fondamentale + 2e harmonique, filtre passe-bas ~3,5 kHz (sans LFO vibrato).
 */
function playSynthGuide(
  ctx: AudioContext,
  targetMidi: number,
  startTime: number,
  durationSec: number,
  peakGain: number,
): void {
  const freq = 440 * Math.pow(2, (targetMidi - 69) / 12);
  const dur = Math.max(durationSec, 0.18);
  const end = startTime + dur;
  const peak = Math.max(0.02, Math.min(0.65, peakGain));

  // Fondamentale sinus
  const o1 = ctx.createOscillator();
  o1.type = "sine";
  o1.frequency.value = freq;

  // 2e harmonique légère (couleur métal du vibraphone)
  const o2 = ctx.createOscillator();
  o2.type = "sine";
  o2.frequency.value = freq * 2;

  const g1 = ctx.createGain();
  g1.gain.value = 0.82;
  const g2 = ctx.createGain();
  g2.gain.value = 0.15;

  o1.connect(g1);
  o2.connect(g2);

  // Mix
  const mix = ctx.createGain();
  mix.gain.value = 1;
  g1.connect(mix);
  g2.connect(mix);

  // Filtre passe-bas (brillance vibraphone)
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 3500;
  filter.Q.value = 0.5;
  mix.connect(filter);

  // Enveloppe : attaque ultra-rapide + décroissance exponentielle (mailloche)
  const env = ctx.createGain();
  const attack = 0.012;
  env.gain.setValueAtTime(0.001, startTime);
  env.gain.linearRampToValueAtTime(peak, startTime + attack);
  // Décroissance exponentielle naturelle — comme une lame de vibraphone
  env.gain.exponentialRampToValueAtTime(0.001, end);
  filter.connect(env);
  env.connect(getMasterGain(ctx));

  const stopAt = end + 0.05;
  o1.start(startTime);
  o1.stop(stopAt);
  o2.start(startTime);
  o2.stop(stopAt);

  o1.onended = () => {
    try {
      o1.disconnect();
      o2.disconnect();
      g1.disconnect();
      g2.disconnect();
      mix.disconnect();
      filter.disconnect();
      env.disconnect();
    } catch {
      /* noop */
    }
  };
}

function playOneSample(
  ctx: AudioContext,
  targetMidi: number,
  startTime: number,
  durationSec: number,
  peakGain: number,
): void {
  const root = findClosestRootMidi(targetMidi);
  const buf = buffersByRootMidi.get(root);
  if (!buf) return;

  const rate = Math.pow(2, (targetMidi - root) / 12);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate;

  const g = ctx.createGain();
  const peak = Math.max(0.02, Math.min(0.55, peakGain));
  const atk = 0.012;
  const relEnd = startTime + Math.max(durationSec, 0.12);
  g.gain.setValueAtTime(0.02, startTime);
  g.gain.linearRampToValueAtTime(peak, startTime + atk);
  g.gain.linearRampToValueAtTime(0.02, relEnd);

  src.connect(g);
  g.connect(getMasterGain(ctx));

  const playLen = Math.min(buf.duration / rate, Math.max(durationSec, 0.08));
  src.start(startTime, 0, playLen);
  activeSources.push(src);
  src.onended = () => {
    const i = activeSources.indexOf(src);
    if (i >= 0) activeSources.splice(i, 1);
    try {
      src.disconnect();
      g.disconnect();
    } catch {
      /* noop */
    }
  };
}

export async function initSalamanderPianoFromUserGesture(): Promise<void> {
  if (typeof window === "undefined") return;

  await ensureToneAudioReady();

  if (buffersByRootMidi.size > 0) return;

  if (!initPromise) {
    const p = (async () => {
      const ctx = getCtx();
      getMasterGain(ctx);
      const loaded = new Map<number, AudioBuffer>();
      try {
        const tasks = SALAMANDER_KEYS.map(async (key) => {
          const url = SALAMANDER_BASE + salamanderFileName(key);
          const res = await fetch(url, { mode: "cors", cache: "force-cache" });
          if (!res.ok) throw new Error(`Salamander ${url}: HTTP ${res.status}`);
          const ab = await res.arrayBuffer();
          const copy = ab.slice(0);
          const audioBuf = await ctx.decodeAudioData(copy);
          const midi = noteKeyToMidi(key);
          return { midi, audioBuf };
        });

        const results = await Promise.all(tasks);
        for (const { midi, audioBuf } of results) {
          loaded.set(midi, audioBuf);
        }
        const roots = [...loaded.keys()].sort((a, b) => a - b);
        buffersByRootMidi.clear();
        for (const [midi, audioBuf] of loaded) {
          buffersByRootMidi.set(midi, audioBuf);
        }
        sampleRootMidis = roots;
      } catch (e) {
        if (buffersByRootMidi.size === 0) {
          sampleRootMidis = [];
        }
        throw e;
      }
    })();

    initPromise = p.finally(() => {
      initPromise = null;
    });
  }

  await initPromise;
}

export function releaseSalamanderPianoNow(): void {
  const t = audioCtx?.currentTime ?? 0;
  for (const src of [...activeSources]) {
    try {
      src.stop(t);
    } catch {
      /* noop */
    }
  }
  activeSources.length = 0;
}

export async function playToneChordOct3(
  midis: number[],
  durationSec: number,
  velocityMidi = 72,
): Promise<void> {
  if (!isSalamanderPianoLoaded() || midis.length === 0) return;
  const ctx = getCtx();
  await ensureCtxRunning(ctx);
  const t0 = ctx.currentTime + 0.02;
  const v = Math.max(0.05, Math.min(1, velocityMidi / 127));
  const per = (0.32 * v) / Math.sqrt(midis.length);
  for (const m of midis) {
    playOneSample(ctx, m, t0, durationSec, per);
  }
}

export async function playToneChordWithGuide(
  chordMidis: number[],
  guideMidi: number | null,
  durationSec: number,
  velChord = 60,
  velGuide = 90,
): Promise<void> {
  if (!isSalamanderPianoLoaded()) return;
  const ctx = getCtx();
  await ensureCtxRunning(ctx);
  const t0 = ctx.currentTime + 0.02;
  const vc = Math.max(0.05, Math.min(1, velChord / 127));
  const vg = Math.max(0.05, Math.min(1, velGuide / 127));
  const chordPer = (0.26 * vc) / Math.sqrt(Math.max(1, chordMidis.length));
  for (const m of chordMidis) {
    playOneSample(ctx, m, t0, durationSec, chordPer);
  }
  if (guideMidi !== null) {
    // Ligne guide jouée au synthé doux (sinus/triangle) pour se distinguer du piano
    playSynthGuide(ctx, guideMidi, t0, durationSec, 0.42 * vg);
  }
}

export async function playToneGuideLineOct5(
  pitchClasses: number[],
  secPerNote = 1.5,
  noteDurationSec = 1.5,
  velocityMidi = 82,
): Promise<void> {
  if (pitchClasses.length === 0) return;
  const ctx = getCtx();
  await ensureCtxRunning(ctx);
  const t0 = ctx.currentTime + 0.02;
  const v = Math.max(0.05, Math.min(1, velocityMidi / 127));
  const gain = 0.38 * v;
  for (let i = 0; i < pitchClasses.length; i++) {
    const pc = ((pitchClasses[i] % 12) + 12) % 12;
    const midi = 72 + pc;
    const when = t0 + i * secPerNote;
    // Synthé doux (sinus/triangle) au lieu du piano pour bien entendre la ligne
    playSynthGuide(ctx, midi, when, noteDurationSec, gain);
  }
}

// What the reply voice says now and said just before, synced to the audio clock: v3's call screen
// highlights the active sentence and word under its wave. The player (player.ts) updates it from
// AudioContext.currentTime; anything can read it without loading speech.

export type WordSpan = {
  /** Exact slice of the sentence including trailing whitespace so joining tokens reproduces it verbatim. */
  readonly token: string;
  /** Fraction [0, 1] of active speech duration where this word begins. */
  readonly start: number;
  /** Fraction [0, 1] of active speech duration where this word ends. */
  readonly end: number;
};

export type TimelineSpan = {
  readonly text: string;
  readonly startAt: number;
  readonly endAt: number;
  readonly speechStartS: number;
  readonly speechTrailS: number;
  readonly words: ReadonlyArray<WordSpan>;
};

export type OnAir = {
  readonly previous: string | null;
  readonly current: string | null;
  /** 0-based index into wordSpans(current) for the word playing now, or -1 when settled/idle. */
  readonly wordIndex: number;
  /** True while actively tracking live playback; false once settled or stopped. */
  readonly active: boolean;
};

const EVENT = "lalala:on-air";
const EMPTY: OnAir = { previous: null, current: null, wordIndex: -1, active: false };
let now: OnAir = EMPTY;

export const onAir = (): OnAir => now;

function emit() {
  if (typeof document !== "undefined") document.dispatchEvent(new Event(EVENT));
}

/** Splits a sentence into whitespace-preserving tokens with proportional spoken-time spans in [0, 1]. */
export function wordSpans(text: string): ReadonlyArray<WordSpan> {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  const raw = trimmed.match(/\S+\s*/g);
  if (raw === null || raw.length === 0) return [];
  const weights: number[] = [];
  let total = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const token = raw[i]!;
    const core = token.trimEnd();
    const letters = core.replace(/[^a-z0-9]/gi, "");
    const syllables = Math.max(letters.length > 0 ? 1 : 0, letters.match(/[aeiouy]+/gi)?.length ?? 0);
    let weight = Math.max(1.5, letters.length * 0.55 + syllables * 1.1);
    if (i < raw.length - 1) {
      if (/[.!?—–…]$/.test(core)) weight += 4.2;
      else if (/[,;:]$/.test(core)) weight += 2.8;
    }
    weights.push(weight);
    total += weight;
  }
  const spans: WordSpan[] = [];
  let acc = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const start = acc / total;
    acc += weights[i]!;
    const end = i === raw.length - 1 ? 1 : acc / total;
    spans.push({ token: raw[i]!, start, end });
  }
  return spans;
}

/** Finds the 0-based word index active at normalized playback progress `frac` in [0, 1]. */
export function wordIndexAt(spans: ReadonlyArray<WordSpan>, frac: number): number {
  if (spans.length === 0) return -1;
  if (frac <= 0) return 0;
  if (frac >= 1) return spans.length - 1;
  for (let i = 0; i < spans.length; i += 1) {
    if (frac < spans[i]!.end) return i;
  }
  return spans.length - 1;
}

/** Measures leading and trailing silence offsets (seconds) of a rendered sentence PCM buffer. */
export function measureSpeechBounds(
  samples: Float32Array,
  sampleRate: number,
  threshold = 0.012,
): { readonly speechStartS: number; readonly speechTrailS: number } {
  const n = samples.length;
  if (n === 0 || sampleRate <= 0) return { speechStartS: 0, speechTrailS: 0 };
  const durationS = n / sampleRate;
  let first = 0;
  while (first < n && Math.abs(samples[first]!) <= threshold) first += 1;
  if (first >= n) return { speechStartS: 0, speechTrailS: 0 };
  let last = n - 1;
  while (last > first && Math.abs(samples[last]!) <= threshold) last -= 1;
  const speechStartS = Math.min(durationS * 0.35, first / sampleRate);
  const rawTrail = (n - 1 - last) / sampleRate;
  const maxTrail = Math.max(0, durationS - speechStartS - 0.05);
  const speechTrailS = Math.min(maxTrail, rawTrail);
  return { speechStartS, speechTrailS };
}

/**
 * Resolves which sentence and word are playing at AudioContext clock `clockS` (seconds).
 * Returns null while waiting for the first scheduled sentence to begin (e.g. during a topic chime).
 */
export function activeCaptionAt(
  timeline: ReadonlyArray<TimelineSpan>,
  clockS: number,
): { readonly index: number; readonly state: OnAir } | null {
  if (timeline.length === 0) return null;
  if (clockS < timeline[0]!.startAt - 0.12) return null;
  let index = 0;
  for (let i = 0; i < timeline.length; i += 1) {
    if (clockS >= timeline[i]!.startAt - 0.02) index = i;
    else break;
  }
  const span = timeline[index]!;
  const activeStart = span.startAt + span.speechStartS;
  const activeEnd = Math.max(activeStart + 0.05, span.endAt - span.speechTrailS);
  const frac = Math.min(1, Math.max(0, (clockS - activeStart) / (activeEnd - activeStart)));
  return {
    index,
    state: {
      previous: index > 0 ? timeline[index - 1]!.text : null,
      current: span.text,
      wordIndex: wordIndexAt(span.words, frac),
      active: true,
    },
  };
}

/** Updates live playback caption state; no-op when unchanged. */
export function setOnAirState(next: OnAir) {
  if (
    now.previous === next.previous &&
    now.current === next.current &&
    now.wordIndex === next.wordIndex &&
    now.active === next.active
  ) {
    return;
  }
  now = next;
  emit();
}

/** Marks the current playback caption as settled (keeps the last spoken text readable, clears word highlight). */
export function finishOnAir() {
  if (!now.active && now.wordIndex === -1) return;
  now = { previous: now.previous, current: now.current, wordIndex: -1, active: false };
  emit();
}

/** A sentence started playing (fallback helper). */
export function setOnAir(text: string) {
  const sentence = text.trim();
  if (sentence === "" || sentence === now.current) return;
  now = { previous: now.current, current: sentence, wordIndex: 0, active: true };
  emit();
}

/** A new call starts with nothing said yet. */
export function clearOnAir() {
  if (now.previous === null && now.current === null && !now.active) return;
  now = EMPTY;
  emit();
}

export const subscribeOnAir = (listener: () => void) => {
  document.addEventListener(EVENT, listener);
  return () => document.removeEventListener(EVENT, listener);
};

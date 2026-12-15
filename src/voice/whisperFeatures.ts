/**
 * Whisper-style log-mel features for pipecat's smart-turn v3 (8 s, 80 mel bins, 800 frames), the
 * same numbers as `WhisperFeatureExtractor(chunk_length=8)(audio, do_normalize=True)` after
 * smart-turn's own `truncate_audio_to_last_n_seconds` (keep the last 8 s, zeros on the left).
 *
 * Pure and DOM-free: the worker (browserSpeech/smartTurn.worker.ts) runs it, and
 * scripts/turn-detector/features.test.mjs checks it against numbers from the Python extractor.
 */

export const SMART_TURN_SAMPLE_RATE = 16_000;
export const SMART_TURN_SECONDS = 8;
export const SMART_TURN_SAMPLES = SMART_TURN_SAMPLE_RATE * SMART_TURN_SECONDS;
export const SMART_TURN_MELS = 80;
export const SMART_TURN_FRAMES = 800;

const N_FFT = 400;
const HOP = 160;
const BINS = N_FFT / 2 + 1;

/** Slaney mel scale (librosa's default, Whisper's filters). */
function hzToMel(hz: number): number {
  const minLogHz = 1_000;
  const minLogMel = 15;
  const logStep = 27 / Math.log(6.4);
  return hz >= minLogHz ? minLogMel + Math.log(hz / minLogHz) * logStep : (3 * hz) / 200;
}
function melToHz(mel: number): number {
  const minLogHz = 1_000;
  const minLogMel = 15;
  const logStep = Math.log(6.4) / 27;
  return mel >= minLogMel ? minLogHz * Math.exp(logStep * (mel - minLogMel)) : (200 * mel) / 3;
}

let filters: Float64Array | null = null;
let filterSpan: Int32Array | null = null;
/** [mel][bin] slaney-normalised triangular filters, 0–8 kHz (transformers' mel_filter_bank). */
function melFilters(): Float64Array {
  if (filters !== null) return filters;
  const out = new Float64Array(SMART_TURN_MELS * BINS);
  const melMin = hzToMel(0);
  const melMax = hzToMel(SMART_TURN_SAMPLE_RATE / 2);
  const points = new Float64Array(SMART_TURN_MELS + 2);
  for (let i = 0; i < points.length; i += 1)
    points[i] = melToHz(melMin + ((melMax - melMin) * i) / (SMART_TURN_MELS + 1));
  for (let m = 0; m < SMART_TURN_MELS; m += 1) {
    const lo = points[m]!;
    const mid = points[m + 1]!;
    const hi = points[m + 2]!;
    const norm = 2 / (hi - lo);
    for (let b = 0; b < BINS; b += 1) {
      const f = (b * SMART_TURN_SAMPLE_RATE) / 2 / (BINS - 1);
      const down = (f - lo) / (mid - lo);
      const up = (hi - f) / (hi - mid);
      out[m * BINS + b] = Math.max(0, Math.min(down, up)) * norm;
    }
  }
  filters = out;
  // Each triangle is non-zero over a few bins only: [first, last) per mel row.
  filterSpan = new Int32Array(SMART_TURN_MELS * 2);
  for (let m = 0; m < SMART_TURN_MELS; m += 1) {
    let first = BINS;
    let last = 0;
    for (let b = 0; b < BINS; b += 1) {
      if (out[m * BINS + b]! > 0) {
        first = Math.min(first, b);
        last = b + 1;
      }
    }
    filterSpan[2 * m] = first;
    filterSpan[2 * m + 1] = Math.max(first, last);
  }
  return out;
}

let hann: Float64Array | null = null;
function window(): Float64Array {
  if (hann !== null) return hann;
  hann = new Float64Array(N_FFT);
  // Periodic Hann, as torch.hann_window and transformers' window_function("hann").
  for (let i = 0; i < N_FFT; i += 1) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT);
  return hann;
}

// The 400-point real DFT as 16 × 25 (Cooley-Tukey, n = 25·n1 + n2, k = k1 + 16·k2): 25 sixteen-point
// DFTs, twiddles, then a 25-point DFT for each of the 201 bins kept. Tables built once.
const N1 = 16;
const N2 = 25;
let tables: {
  c16: Float64Array;
  s16: Float64Array;
  c400: Float64Array;
  s400: Float64Array;
  c25: Float64Array;
  s25: Float64Array;
} | null = null;
function dftTables() {
  if (tables !== null) return tables;
  const make = (n: number, size: number) => {
    const c = new Float64Array(size);
    const s = new Float64Array(size);
    for (let i = 0; i < size; i += 1) {
      c[i] = Math.cos((2 * Math.PI * i) / n);
      s[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    return [c, s] as const;
  };
  const [c16, s16] = make(N1, N1);
  const [c400, s400] = make(N_FFT, N_FFT);
  const [c25, s25] = make(N2, N2);
  tables = { c16, s16, c400, s400, c25, s25 };
  return tables;
}
const stageRe = new Float64Array(N2 * N1);
const stageIm = new Float64Array(N2 * N1);

/** |DFT|² of 400 real samples, bins 0..200, into `power`. */
function powerSpectrum(frame: Float64Array, power: Float64Array): void {
  const { c16, s16, c400, s400, c25, s25 } = dftTables();
  for (let n2 = 0; n2 < N2; n2 += 1) {
    for (let k1 = 0; k1 < N1; k1 += 1) {
      let re = 0;
      let im = 0;
      for (let n1 = 0; n1 < N1; n1 += 1) {
        const x = frame[N2 * n1 + n2]!;
        const w = (n1 * k1) & (N1 - 1);
        re += x * c16[w]!;
        im += x * s16[w]!;
      }
      // Twiddle W_400^(n2·k1).
      const w = n2 * k1;
      const idx = n2 * N1 + k1;
      stageRe[idx] = re * c400[w]! - im * s400[w]!;
      stageIm[idx] = re * s400[w]! + im * c400[w]!;
    }
  }
  for (let k = 0; k < BINS; k += 1) {
    const k1 = k & (N1 - 1);
    const k2 = k >> 4;
    let re = 0;
    let im = 0;
    let w = 0;
    for (let n2 = 0; n2 < N2; n2 += 1) {
      const a = stageRe[n2 * N1 + k1]!;
      const b = stageIm[n2 * N1 + k1]!;
      re += a * c25[w]! - b * s25[w]!;
      im += a * s25[w]! + b * c25[w]!;
      w += k2;
      if (w >= N2) w -= N2;
    }
    power[k] = re * re + im * im;
  }
}

/** The last 8 s of `audio` (16 kHz, -1..1), zeros on the left when shorter, as smart-turn does. */
export function lastEightSeconds(audio: Float32Array): Float32Array {
  if (audio.length === SMART_TURN_SAMPLES) return audio;
  if (audio.length > SMART_TURN_SAMPLES) return audio.slice(audio.length - SMART_TURN_SAMPLES);
  const out = new Float32Array(SMART_TURN_SAMPLES);
  out.set(audio, SMART_TURN_SAMPLES - audio.length);
  return out;
}

/**
 * `input_features` for smart-turn v3: [80 × 800] row-major (mel-major), from a turn's 16 kHz audio.
 * Normalises the 8 s window to zero mean and unit variance over all of it (padding included, as the
 * Python pipeline does), then Whisper's log10 mel, clamped to 8 below its peak, scaled (x + 4) / 4.
 */
export function smartTurnFeatures(audio: Float32Array): Float32Array {
  const wav = lastEightSeconds(audio);
  const n = wav.length;
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += wav[i]!;
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i += 1) variance += (wav[i]! - mean) ** 2;
  variance /= n;
  const scale = 1 / Math.sqrt(variance + 1e-7);
  // Centered frames with reflect padding of N_FFT / 2 on both sides.
  const pad = N_FFT / 2;
  const padded = new Float64Array(n + 2 * pad);
  for (let i = 0; i < n; i += 1) padded[pad + i] = (wav[i]! - mean) * scale;
  for (let i = 1; i <= pad; i += 1) {
    padded[pad - i] = padded[pad + i]!;
    padded[pad + n - 1 + i] = padded[pad + n - 1 - i]!;
  }
  const mel = melFilters();
  const span = filterSpan!;
  const hannWin = window();
  const frame = new Float64Array(N_FFT);
  const power = new Float64Array(BINS);
  const out = new Float32Array(SMART_TURN_MELS * SMART_TURN_FRAMES);
  let peak = -Infinity;
  // Frames wholly inside the left zero padding are all the same: computed once.
  let constantFrame: Float64Array | null = null;
  const firstAudio = SMART_TURN_SAMPLES - Math.min(audio.length, SMART_TURN_SAMPLES);
  for (let t = 0; t < SMART_TURN_FRAMES; t += 1) {
    const start = t * HOP;
    // Frame t covers padded[start, start + N_FFT) = wav[start - pad, start - pad + N_FFT).
    const constant = start - pad >= 0 && start - pad + N_FFT <= firstAudio;
    let logMel: Float64Array;
    if (constant && constantFrame !== null) logMel = constantFrame;
    else {
      for (let i = 0; i < N_FFT; i += 1) frame[i] = padded[start + i]! * hannWin[i]!;
      powerSpectrum(frame, power);
      logMel = new Float64Array(SMART_TURN_MELS);
      for (let m = 0; m < SMART_TURN_MELS; m += 1) {
        let sum = 0;
        const row = m * BINS;
        const last = span[2 * m + 1]!;
        for (let b = span[2 * m]!; b < last; b += 1) sum += mel[row + b]! * power[b]!;
        logMel[m] = Math.log10(Math.max(sum, 1e-10));
      }
      if (constant) constantFrame = logMel;
    }
    for (let m = 0; m < SMART_TURN_MELS; m += 1) {
      const v = logMel[m]!;
      out[m * SMART_TURN_FRAMES + t] = v;
      if (v > peak) peak = v;
    }
  }
  const floor = peak - 8;
  for (let i = 0; i < out.length; i += 1) out[i] = (Math.max(out[i]!, floor) + 4) / 4;
  return out;
}

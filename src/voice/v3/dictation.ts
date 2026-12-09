/**
 * The composer's mic: words spoken into the field, not a call. A tap starts the recording, the next
 * tap ends it (never on silence) and the recording is transcribed the way a call's held words are
 * (the computer's speech service, or Parakeet in this browser). Loaded with the first tap.
 *
 * While it records, the words so far come as partials (`onPartial`), from the same RealtimeStt a call
 * uses: its load check stops them where transcribing is too slow for that (WASM Parakeet on a phone),
 * and then only the words at the end show. `level` is the mic's loudness now, for the waveform.
 */
import { refreshComputerSpeech, startEars } from "../browserSpeech/browser";
import { RealtimeStt, STT_SAMPLE_RATE } from "../realtimeStt";

export type Dictation = {
  /** Ends the recording and resolves with its words ("" when nothing was heard). */
  readonly stop: () => Promise<string>;
  /** Ends the recording and drops it. */
  readonly cancel: () => void;
  /** The mic's loudness right now (RMS, 0..1), read from an analyser on the recorded stream. */
  readonly level: () => number;
};

export async function startDictation(onPartial?: (words: string) => void): Promise<Dictation> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  // The ears load while the user speaks: the computer's service if it takes speech, else Parakeet here.
  // Until that is known the audio waits, so a partial never loads Parakeet here for nothing.
  let held: Int16Array[] | null = [];
  const asked = refreshComputerSpeech()
    .catch(() => {})
    .then(() => startEars());

  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0;
  const frame = new Float32Array(analyser.fftSize);
  source.connect(analyser);
  // A script processor is enough for a recording; its output stays silent.
  const processor = context.createScriptProcessor(4096, 1, 1);
  const rate = context.sampleRate;
  const stt = new RealtimeStt();
  if (onPartial) stt.onPartial = onPartial;
  const resample = resamplerTo16k(rate);
  processor.onaudioprocess = (event) => {
    const chunk = resample(event.inputBuffer.getChannelData(0));
    if (held === null) stt.push(chunk);
    else held.push(chunk);
  };
  void asked.then(() => {
    if (!dropped) for (const chunk of held ?? []) stt.push(chunk);
    held = null;
  });
  source.connect(processor);
  processor.connect(context.destination);
  const started = performance.now();

  let ended = false;
  let dropped = false;
  const end = () => {
    if (ended) return;
    ended = true;
    stt.onPartial = null;
    processor.onaudioprocess = null;
    source.disconnect();
    processor.disconnect();
    for (const track of stream.getTracks()) track.stop();
    void context.close().catch(() => {});
  };

  return {
    cancel: () => {
      dropped = true;
      end();
      stt.discard();
    },
    stop: async () => {
      end();
      if (performance.now() - started < 200) {
        dropped = true;
        stt.discard();
        return "";
      }
      await asked;
      return stt.commit(true);
    },
    level: () => {
      if (ended) return 0;
      analyser.getFloatTimeDomainData(frame);
      let sum = 0;
      for (const sample of frame) sum += sample * sample;
      return Math.sqrt(sum / frame.length);
    },
  };
}

/**
 * Chunks at the context's rate in, 16 kHz 16-bit out, continuous across chunks (linear resampling is
 * plenty for speech-to-text): the last sample of a chunk stays for the first output of the next.
 */
function resamplerTo16k(rate: number): (chunk: Float32Array) => Int16Array {
  const ratio = rate / STT_SAMPLE_RATE;
  let offset = 0; // the stream index of this chunk's first sample
  let next = 0; // the stream position of the next output sample
  let previous = 0;
  return (chunk) => {
    const last = offset + chunk.length - 1;
    const out = new Int16Array(Math.max(0, Math.floor((last - next) / ratio) + 1));
    for (let i = 0; i < out.length; i += 1) {
      const local = next - offset;
      const left = Math.floor(local);
      const a = left < 0 ? previous : chunk[left]!;
      const b = chunk[Math.min(left + 1, chunk.length - 1)]!;
      const sample = a + (b - a) * (local - left);
      out[i] = Math.max(-1, Math.min(1, sample)) * 0x7fff;
      next += ratio;
    }
    previous = chunk[chunk.length - 1] ?? previous;
    offset += chunk.length;
    return out;
  };
}

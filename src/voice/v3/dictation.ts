/**
 * The composer's mic: words spoken into the field, not a call. A tap starts the recording, the next
 * tap ends it (never on silence) and the recording is transcribed the way a call's held words are
 * (the computer's speech service, or Parakeet in this browser). Loaded with the first tap.
 */
import { refreshComputerSpeech, startEars } from "../browserSpeech/browser";
import { STT_SAMPLE_RATE, transcribeAudio } from "../realtimeStt";

export type Dictation = {
  /** Ends the recording and resolves with its words ("" when nothing was heard). */
  readonly stop: () => Promise<string>;
  /** Ends the recording and drops it. */
  readonly cancel: () => void;
};

export async function startDictation(): Promise<Dictation> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  // The ears load while the user speaks: the computer's service if it takes speech, else Parakeet here.
  void refreshComputerSpeech()
    .catch(() => {})
    .then(() => startEars());

  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  // A script processor is enough for a recording (no live partials); its output stays silent.
  const processor = context.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let length = 0;
  processor.onaudioprocess = (event) => {
    const samples = new Float32Array(event.inputBuffer.getChannelData(0));
    chunks.push(samples);
    length += samples.length;
  };
  source.connect(processor);
  processor.connect(context.destination);
  const rate = context.sampleRate;

  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    processor.onaudioprocess = null;
    source.disconnect();
    processor.disconnect();
    for (const track of stream.getTracks()) track.stop();
    void context.close().catch(() => {});
  };

  return {
    cancel: end,
    stop: async () => {
      end();
      if (length < rate * 0.2) return "";
      return transcribeAudio(toPcm16k(chunks, length, rate));
    },
  };
}

/** The recording at 16 kHz, 16-bit (linear resampling is plenty for speech-to-text). */
function toPcm16k(chunks: ReadonlyArray<Float32Array>, length: number, rate: number): Int16Array {
  const input = new Float32Array(length);
  let at = 0;
  for (const chunk of chunks) {
    input.set(chunk, at);
    at += chunk.length;
  }
  const ratio = rate / STT_SAMPLE_RATE;
  const out = new Int16Array(Math.floor(length / ratio));
  for (let i = 0; i < out.length; i += 1) {
    const pos = i * ratio;
    const left = Math.floor(pos);
    const right = Math.min(left + 1, length - 1);
    const sample = input[left]! + (input[right]! - input[left]!) * (pos - left);
    out[i] = Math.max(-1, Math.min(1, sample)) * 0x7fff;
  }
  return out;
}

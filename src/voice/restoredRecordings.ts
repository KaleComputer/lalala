// Restored recordings on show as their words (17 Dec: two utterances held as sound during the NetBird
// outage showed only "A recording" after the reload, until a tap on Send transcribed one).
// Loaded only when the outbox holds restored recordings: it brings the speech-to-text code with it.
import { heardLater } from "./speech";
import { releaseEars } from "./browserSpeech/browser";
import { transcribeAudio } from "./realtimeStt";
import { restoredRecordingsToShow, transcribeRestored } from "./voiceOutbox";

/**
 * Transcribes the restored recordings this page can show as words; they still wait for Send or Drop.
 * `inCall`: the call runs (or loads) and keeps this browser's speech-to-text; otherwise it is freed after.
 */
export async function showRestoredRecordings(inCall: () => boolean): Promise<void> {
  if (restoredRecordingsToShow().length === 0) return;
  await transcribeRestored(async (audio, info) => heardLater(await transcribeAudio(audio), info));
  if (!inCall()) releaseEars();
}

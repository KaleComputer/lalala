// No deaf gap after a reply (Tim, 4 Dec). Replays the shapes from that day's session log frame by frame
// the way speech.ts runs a probe through the reply's echo tail: Tim's one-word answer said in the tail
// becomes his turn; the reply's own settling sound never does; his word over a held reply stops it.
// Run: node --experimental-strip-types --test scripts/reply-tail/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  forceTranscript,
  heldVoiceIsTim,
  probeBecomesTurn,
  TAIL_SETTLE_MS,
  tailVoiceFrame,
} from "../../src/voice/replyTail.ts";
import { isHeldAnswer } from "../../src/voice/speechText.ts";

const heldWordStops = (text, spoken, heldVoiceMs) => heldVoiceIsTim(heldVoiceMs) && isHeldAnswer(text, spoken);

const FRAME_MS = 20;
const ECHO_TAIL_MS = 600;

/**
 * A probe from `startMs` (ms after the reply's last sample) with voice on `[from, to)`, run until the
 * tail is over: whether it became a turn (and when) or was thrown away.
 */
function runTail({ startMs, voice, closeAtEnd = false, speakingUntil = 0 }) {
  const audibleUntil = 0;
  let tailVoiceMs = 0;
  for (let now = startMs; now < ECHO_TAIL_MS + 2_000; now += FRAME_MS) {
    const speaking = now < speakingUntil;
    const talking = voice.some(([from, to]) => now >= from && now < to);
    const replyAudible = speaking || now < audibleUntil + ECHO_TAIL_MS;
    const close = talking || (closeAtEnd && now >= ECHO_TAIL_MS);
    if (tailVoiceFrame({ now, speaking, audibleUntil, vadVoice: talking, close, voiceLike: true }))
      tailVoiceMs += FRAME_MS;
    if (probeBecomesTurn({ replyAudible, close, voiceLike: true, tailVoiceMs })) {
      return { turn: true, at: now, tailVoiceMs };
    }
    if (!replyAudible) return { turn: false, at: now, tailVoiceMs };
  }
  return { turn: false, at: null, tailVoiceMs };
}

test("4 Dec 10:36:58: 'keep' said right as the reply ends, all inside the tail, is his turn", () => {
  // Probe began 300 ms after the last sample; the word lasted 280 ms and was over before the tail ended.
  const r = runTail({ startMs: 300, voice: [[300, 580]] });
  assert.equal(r.turn, true);
  assert.equal(r.at, ECHO_TAIL_MS);
});

test("4 Dec 10:33:48: 'keep' from 240 ms, still talking at the tail's end, is his turn", () => {
  const r = runTail({ startMs: 240, voice: [[240, 700]] });
  assert.equal(r.turn, true);
});

test("an answer that starts before the reply ends and runs into the tail is his turn", () => {
  const r = runTail({ startMs: -400, voice: [[-400, 450]], speakingUntil: 0 });
  assert.equal(r.turn, true);
});

test("the reply's own sound settling in the first 250 ms is never a turn", () => {
  const r = runTail({ startMs: 0, voice: [[0, TAIL_SETTLE_MS]] });
  assert.equal(r.turn, false);
  assert.equal(r.tailVoiceMs, 0);
});

test("a blip shorter than 100 ms in the tail is not a turn", () => {
  const r = runTail({ startMs: 300, voice: [[300, 360]] });
  assert.equal(r.turn, false);
});

test("while the reply still plays nothing in the probe counts as tail voice", () => {
  assert.equal(
    tailVoiceFrame({ now: 1_000, speaking: true, audibleUntil: 0, vadVoice: true, close: true, voiceLike: true }),
    false,
  );
});

test("talking at the tail's end is a turn, as before", () => {
  const r = runTail({ startMs: 100, voice: [], closeAtEnd: true });
  assert.equal(r.turn, true);
});

const asked = ["Kale should first ask if a grown-up is with them at the park.", "Keep or remove?"];

test("his 'remove' over the held 'Keep or remove?' stops it, though the reply said the word", () => {
  assert.equal(heldWordStops("Remove.", asked, 500), true);
  assert.equal(heldWordStops("Keep it.", asked, 400), true);
});

test("the hold's own echo (voice under 300 ms past the hold) never stops it", () => {
  assert.equal(heldWordStops("remove", asked, 200), false);
});

test("acknowledgements, noise phrases and our own sentence word for word never stop it", () => {
  assert.equal(heldWordStops("Okay.", asked, 800), false);
  assert.equal(heldWordStops("Yeah, yeah.", asked, 800), false);
  assert.equal(heldWordStops("Thank you.", asked, 800), false);
  assert.equal(heldWordStops("if a grown-up is with them at the park", asked, 800), false);
});

test("a turn the comb heard 200 ms of is transcribed without the voice detector", () => {
  // 4 Dec 10:34:21: "remove", comb voice 520 ms, transcript empty.
  assert.equal(forceTranscript(520), true);
  assert.equal(forceTranscript(240), true);
  assert.equal(forceTranscript(100), false);
});

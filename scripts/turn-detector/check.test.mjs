// The local turn detector (src/voice/turnDetector.ts): only a capable Mac runs it, anything else, or
// a failing model, keeps the old fixed wait exactly, and a "finished" verdict ends the turn sooner.
// Also: the Whisper features the worker feeds smart-turn match transformers' extractor.
// Run: node --experimental-strip-types --no-warnings --test scripts/turn-detector/*.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { test } from "node:test";

import { endpointWait, VAD_END } from "../../src/voice/endpointWait.ts";
import {
  SMART_TURN_ASK_MS,
  SMART_TURN_COMPLETE,
  SMART_TURN_GATED_MS,
  SMART_TURN_LAST_CHECK_BEFORE_MS,
  SMART_TURN_OPEN_MS,
  SMART_TURN_RECHECK_MS,
  addVerdict,
  checkDue,
  hostRunsTurnDetector,
  safeTurnDetectorWait,
  turnDetectorCapable,
  turnDetectorWait,
} from "../../src/voice/turnDetector.ts";
import {
  SMART_TURN_FRAMES,
  SMART_TURN_MELS,
  SMART_TURN_SAMPLES,
  lastEightSeconds,
  smartTurnFeatures,
} from "../../src/voice/whisperFeatures.ts";

const ROOT = NodePath.resolve(import.meta.dirname, "../..");

// What speech.ts hands the detector at a frame: endpointWait's answer for the partial so far.
const PARTIALS = {
  sentence: "Can you ship the new voice tomorrow?",
  open: "So what I want to do is",
  trailing: "and then, um…",
  "no-words-yet": "",
};

test("(a) capability: Apple silicon with 16 GB or more, nothing else", () => {
  assert.equal(turnDetectorCapable("Apple M1", 16), true);
  assert.equal(turnDetectorCapable("Apple M5 Max", 128), true);
  assert.equal(turnDetectorCapable("Apple M2 Pro", 32), true);
  assert.equal(turnDetectorCapable("Apple M3", 15.9), false);
  assert.equal(turnDetectorCapable("Apple M2", 8), false);
  assert.equal(turnDetectorCapable("Apple M1", 8), false);
  assert.equal(turnDetectorCapable("Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz", 64), false);
  assert.equal(turnDetectorCapable("AMD Ryzen 9 7950X", 128), false);
  assert.equal(turnDetectorCapable("Apple A17 Pro", 16), false);
  assert.equal(turnDetectorCapable("", 64), false);
  assert.equal(turnDetectorCapable(undefined, 64), false);
  assert.equal(turnDetectorCapable("Apple M4", Number.NaN), false);
  assert.equal(turnDetectorCapable("Apple M4", "32"), false);
});

test("(a) the page runs it only on that Mac: same machine, capable, well-formed", () => {
  const mac = { chip: "Apple M5 Max", ramGb: 128, sameMachine: true };
  assert.equal(hostRunsTurnDetector(mac), true);
  assert.equal(hostRunsTurnDetector({ ...mac, sameMachine: false }), false);
  assert.equal(hostRunsTurnDetector({ ...mac, ramGb: 8 }), false);
  assert.equal(hostRunsTurnDetector({ ...mac, chip: "Intel(R) Xeon(R)" }), false);
  // The site build (no server routes) or a failed fetch: no host, no detector.
  assert.equal(hostRunsTurnDetector(null), false);
  assert.equal(hostRunsTurnDetector(undefined), false);
  assert.equal(hostRunsTurnDetector("<!doctype html>"), false);
  assert.equal(hostRunsTurnDetector({}), false);
});

test("(b) the fallback is exactly the old fixed wait (VAD_END)", () => {
  assert.deepEqual(VAD_END, { sentence: 1_500, open: 2_600 });
  assert.deepEqual(endpointWait(PARTIALS.sentence, true), { ms: 1_500, rule: "sentence" });
  assert.deepEqual(endpointWait(PARTIALS.open, true), { ms: 2_600, rule: "open" });
  assert.deepEqual(endpointWait(PARTIALS.trailing, true), { ms: 2_600, rule: "trailing" });
  assert.deepEqual(endpointWait(PARTIALS["no-words-yet"], true), { ms: 2_600, rule: "no-words-yet" });
});

/** A spell's verdicts after these answers ([prob, check quiet ms]). */
const said = (spell, ...answers) =>
  answers.reduce((v, [prob, checkMs]) => addVerdict(v, { spell, prob, checkMs }, spell), null);

test("(b) capability false or the model failed (active false): the wait is endpointWait's, exactly", () => {
  for (const partial of Object.values(PARTIALS)) {
    const base = endpointWait(partial, true);
    for (const verdicts of [null, said(3, [0.99, 200]), said(3, [0.1, 200])]) {
      const wait = turnDetectorWait({ active: false, verdicts, spell: 3, baseWaitMs: base.ms, baseRule: base.rule });
      assert.deepEqual(wait, base, `${JSON.stringify(partial)} with ${JSON.stringify(verdicts)}`);
    }
  }
});

test("(b) a throw while deciding fails open to the old wait and reports it", () => {
  const base = endpointWait(PARTIALS.open, true);
  const errors = [];
  const verdicts = {
    spell: 1,
    get answered() {
      throw new Error("bad verdict");
    },
  };
  const wait = safeTurnDetectorWait(
    { active: true, verdicts, spell: 1, baseWaitMs: base.ms, baseRule: base.rule },
    (error) => errors.push(String(error)),
  );
  assert.deepEqual(wait, base);
  assert.equal(errors.length, 1);
});

test("(b) no answer yet in this quiet spell (loading, stalled, an old spell's): the old wait", () => {
  for (const partial of Object.values(PARTIALS)) {
    const base = endpointWait(partial, true);
    const input = { active: true, spell: 5, baseWaitMs: base.ms, baseRule: base.rule };
    assert.deepEqual(turnDetectorWait({ ...input, verdicts: null }), base);
    assert.deepEqual(turnDetectorWait({ ...input, verdicts: said(4, [0.99, 200]) }), base);
    // An answer for an earlier spell never lands in this one.
    assert.equal(addVerdict(null, { spell: 4, prob: 0.99, checkMs: 200 }, 5), null);
    assert.equal(addVerdict(null, { spell: 5, prob: Number.NaN, checkMs: 200 }, 5), null);
  }
});

test("(c) a sure check (p >= 0.95): the turn ends at that check, sooner than VAD_END", () => {
  assert.equal(SMART_TURN_COMPLETE, 0.95);
  const sentence = endpointWait(PARTIALS.sentence, true);
  const first = turnDetectorWait({
    active: true,
    verdicts: said(7, [0.97, 200]),
    spell: 7,
    baseWaitMs: sentence.ms,
    baseRule: sentence.rule,
  });
  assert.deepEqual(first, { ms: 200, rule: "smart-turn" });
  assert.ok(first.ms < VAD_END.sentence);
  const later = turnDetectorWait({
    active: true,
    verdicts: said(7, [0.4, 200], [0.8, 500], [0.96, 800]),
    spell: 7,
    baseWaitMs: sentence.ms,
    baseRule: sentence.rule,
  });
  assert.deepEqual(later, { ms: 800, rule: "smart-turn" });
  // Sure by ear with the words still open: the sentence wait, still sooner than the open one.
  for (const name of ["open", "trailing", "no-words-yet"]) {
    const base = endpointWait(PARTIALS[name], true);
    const wait = turnDetectorWait({ active: true, verdicts: said(7, [0.99, 200]), spell: 7, baseWaitMs: base.ms, baseRule: base.rule });
    assert.deepEqual(wait, { ms: VAD_END.sentence, rule: `${name}+smart-turn` });
    assert.ok(wait.ms < VAD_END.open && wait.ms < base.ms);
  }
  assert.equal(SMART_TURN_OPEN_MS, VAD_END.sentence);
});

test("gated: no check that sure, the open wait whatever the punctuation (the bench's winner)", () => {
  assert.equal(SMART_TURN_GATED_MS, VAD_END.open);
  for (const partial of Object.values(PARTIALS)) {
    const base = endpointWait(partial, true);
    const wait = turnDetectorWait({
      active: true,
      verdicts: said(2, [0.9, 200], [0.94, 500]),
      spell: 2,
      baseWaitMs: base.ms,
      baseRule: base.rule,
    });
    assert.deepEqual(wait, { ms: VAD_END.open, rule: "smart-turn-gated" });
  }
});

test("never sooner than the bench's policy: open words only ever wait longer", () => {
  for (const checkMs of [200, 500, 800, 1_100, 1_700, 2_300]) {
    for (const name of Object.keys(PARTIALS)) {
      const base = endpointWait(PARTIALS[name], true);
      const wait = turnDetectorWait({ active: true, verdicts: said(1, [0.99, checkMs]), spell: 1, baseWaitMs: base.ms, baseRule: base.rule });
      assert.ok(wait.ms >= checkMs, `${name} at ${checkMs}: ${wait.ms}`);
    }
  }
});

test("checks: 200 ms of quiet, then every 300 ms, before the open wait", () => {
  assert.equal(SMART_TURN_ASK_MS, 200);
  assert.equal(SMART_TURN_RECHECK_MS, 300);
  assert.equal(SMART_TURN_LAST_CHECK_BEFORE_MS, VAD_END.open);
  assert.equal(checkDue({ active: true, quietMs: 180, asked: 0 }), null);
  assert.equal(checkDue({ active: true, quietMs: 200, asked: 0 }), 200);
  assert.equal(checkDue({ active: true, quietMs: 400, asked: 1 }), null);
  assert.equal(checkDue({ active: true, quietMs: 500, asked: 1 }), 500);
  assert.equal(checkDue({ active: true, quietMs: 2_300, asked: 7 }), 2_300);
  assert.equal(checkDue({ active: true, quietMs: 2_700, asked: 8 }), null, "no check at or past 2.6 s");
  assert.equal(checkDue({ active: false, quietMs: 500, asked: 0 }), null);
  // The first sure check counts, later ones don't move it.
  const v = said(9, [0.5, 200], [0.97, 500], [0.99, 800]);
  assert.equal(v.finishedAtMs, 500);
  assert.equal(v.answered, 3);
});

test("speech.ts takes the fixed wait from endpointWait.ts and only shortens it with the detector", () => {
  const speech = NodeFS.readFileSync(NodePath.join(ROOT, "src/voice/speech.ts"), "utf8");
  assert.match(speech, /from "\.\/endpointWait"/);
  assert.doesNotMatch(speech, /const VAD_END\b/, "one VAD_END, in endpointWait.ts");
  assert.match(speech, /safeTurnDetectorWait\(/);
  assert.match(speech, /checkDue\(/);
  assert.match(speech, /failOpenTurnDetector/);
});

test("the shipped models are there, BSD-2, with their hashes", () => {
  const dir = NodePath.join(ROOT, "public/models/smart-turn-v3");
  const meta = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "meta.json"), "utf8"));
  const worker = NodeFS.readFileSync(NodePath.join(ROOT, "src/voice/browserSpeech/smartTurn.worker.ts"), "utf8");
  assert.equal(Object.keys(meta.files).length, 2);
  for (const [file, { sha256 }] of Object.entries(meta.files)) {
    const model = NodeFS.readFileSync(NodePath.join(dir, file));
    assert.equal(createHash("sha256").update(model).digest("hex"), sha256, file);
    assert.ok(worker.includes(`/models/smart-turn-v3/${file}`), file);
  }
  assert.match(NodeFS.readFileSync(NodePath.join(dir, "LICENSE"), "utf8"), /BSD 2-Clause/);
});

test("features: shape, padding and truncation as smart-turn's pipeline", () => {
  assert.equal(lastEightSeconds(new Float32Array(16_000)).length, SMART_TURN_SAMPLES);
  const long = new Float32Array(SMART_TURN_SAMPLES + 10).map((_, i) => i);
  assert.equal(lastEightSeconds(long)[0], 10);
  const short = lastEightSeconds(new Float32Array([0.5, 0.25]));
  assert.equal(short[SMART_TURN_SAMPLES - 1], 0.25);
  assert.equal(short[0], 0);
  assert.equal(smartTurnFeatures(new Float32Array(8_000)).length, SMART_TURN_MELS * SMART_TURN_FRAMES);
});

test("features match transformers' WhisperFeatureExtractor (golden, 1e-4)", () => {
  const golden = JSON.parse(NodeFS.readFileSync(new URL("features.golden.json", import.meta.url), "utf8"));
  for (const { seconds, quiet, values } of golden.cases) {
    const n = Math.round(seconds * 16_000);
    const audio = new Float32Array(n + Math.round(quiet * 16_000));
    for (let i = 0; i < n; i += 1) {
      const t = i / 16_000;
      audio[i] =
        0.3 * Math.sin(2 * Math.PI * 220 * t) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t)) +
        0.05 * Math.sin(2 * Math.PI * 1330 * t) +
        0.02 * Math.sin(2 * Math.PI * 3700 * t + 0.7);
    }
    const features = smartTurnFeatures(audio);
    let worst = 0;
    values.forEach((want, k) => {
      worst = Math.max(worst, Math.abs(features[k * golden.stride] - want));
    });
    assert.ok(worst < 1e-4, `${seconds} s: worst ${worst}`);
  }
});

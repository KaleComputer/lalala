// Words close together go as one message; a reply to words the user followed up never plays.
// Run: node --experimental-strip-types --test scripts/coalesce/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COALESCE_MAX_MS,
  COALESCE_QUIET_MS,
  coalescibleRun,
  joinedText,
  supersededReply,
  UNANSWERED_MAX,
  UNANSWERED_MAX_AGE_MS,
  unansweredLines,
  unansweredTag,
  waitForMore,
} from "../../src/voice/coalesce.ts";

const words = (id, text, at = 0, extra = {}) => ({
  id,
  text,
  at,
  recording: null,
  images: [],
  files: [],
  ...extra,
});

test("the run is the head's spoken, untried, plain words, and stops at the first that isn't", () => {
  const held = [words("a", "fix the bar"), words("b", "and the dock"), words("c", "typed"), words("d", "more")];
  assert.deepEqual(
    coalescibleRun(held, new Set(["a", "b", "d"])).map(({ id }) => id),
    ["a", "b"],
  );
  // A held recording, a picture or words already tried (not mergeable) at the head: nothing joins.
  assert.deepEqual(coalescibleRun([words("a", "x", 0, { recording: {} }), words("b", "y")], new Set(["a", "b"])), []);
  assert.deepEqual(coalescibleRun([words("a", "x", 0, { images: [{}] }), words("b", "y")], new Set(["a", "b"])), []);
  assert.deepEqual(coalescibleRun([words("a", "x"), words("b", "y")], new Set(["b"])), []);
  // A picture after spoken words ends the run there.
  assert.deepEqual(
    coalescibleRun([words("a", "x"), words("b", "y", 0, { files: [{}] })], new Set(["a", "b"])).map(({ id }) => id),
    ["a"],
  );
});

test("words wait while the user talks or just stopped, never past the cap", () => {
  const run = [words("a", "x", 1_000), words("b", "y", 2_000)];
  assert.equal(waitForMore(run, 2_000 + COALESCE_QUIET_MS - 1, false), true, "fresh words wait a moment");
  assert.equal(waitForMore(run, 2_000 + COALESCE_QUIET_MS, false), false, "quiet long enough: they go");
  assert.equal(waitForMore(run, 5_000, true), true, "still talking: they wait");
  assert.equal(waitForMore(run, 1_000 + COALESCE_MAX_MS, true), false, "the first words never wait past the cap");
  assert.equal(waitForMore([], 0, true), false);
});

test("joined words read in order as one message", () => {
  assert.equal(joinedText(["  Fix the bar. ", "", "And the dock too."]), "Fix the bar. And the dock too.");
});

test("a reply that started before the newest words is superseded; a [new topic] waits instead", () => {
  assert.equal(supersededReply(1_000, false, 2_000), true, "answer to the earlier words");
  assert.equal(supersededReply(2_500, false, 2_000), false, "answer after the newest words plays");
  assert.equal(supersededReply(2_000, false, 2_000), false);
  assert.equal(supersededReply(1_000, true, 2_000), false, "outside results go to topicHold");
  assert.equal(supersededReply(9_000, false, undefined), true, "newest words not on the thread yet");
});

test("unanswered lists earlier messages, not this one, newest last, short and fresh", () => {
  const now = 1_000_000;
  const pending = [
    { messageId: "old", text: "ancient", at: now - UNANSWERED_MAX_AGE_MS },
    ...Array.from({ length: UNANSWERED_MAX + 1 }, (_, i) => ({ messageId: `m${i}`, text: `msg ${i}`, at: now - 1_000 })),
    { messageId: "this", text: "this one", at: now },
    { messageId: "long", text: `${"word ".repeat(60)}`, at: now },
  ];
  const lines = unansweredLines(pending, "this", now);
  assert.equal(lines.length, UNANSWERED_MAX);
  assert.ok(!lines.includes("ancient") && !lines.includes("this one"));
  assert.ok(lines.at(-1).endsWith("…") && lines.at(-1).length <= 141);
  assert.equal(unansweredTag([]), "");
  assert.equal(unansweredTag(['fix "the" [bar]', "and the dock"]), '[unanswered: "fix the bar" · "and the dock"]\n');
});

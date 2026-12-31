// Labs "One thing at a time": a reply that lists several things plays only its first, and outside
// results come one by one, with time to answer a question, even when the brain leaves `[new topic]` off.
// Run: node --experimental-strip-types --test scripts/one-thing/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  asksForUpdates,
  NO_ITEMS,
  oneItem,
  outsideRuns,
  QUESTION_PAUSE_MS,
  RESULT_PAUSE_MS,
} from "../../src/voice/oneThing.ts";
import { TOPIC_GAP_MS, TopicHold } from "../../src/voice/topicHold.ts";

/** Which sentences of a reply play, in order. */
const played = (sentences) => {
  let state = NO_ITEMS;
  const out = [];
  for (const sentence of sentences) {
    const step = oneItem(state, sentence);
    state = step.state;
    if (step.speak) out.push(sentence);
  }
  return out;
};

test("four yes/no questions in one reply: only the first is asked (Tim, 1 Dec)", () => {
  const reply = [
    "I have four yes/no questions.",
    "Should the timer pause when the computer sleeps?",
    "Should parents see the history?",
    "Should we keep the old sound?",
    "Should it ship this week?",
  ];
  assert.deepEqual(played(reply), reply.slice(0, 2));
});

test("ordinal lists stop at the second item, whatever the wording", () => {
  assert.deepEqual(played(["First, the volume button is fixed.", "Second, the login loop is back.", "Third, docs."]), [
    "First, the volume button is fixed.",
  ]);
  assert.deepEqual(played(["Two things.", "Item one: the dock.", "Item two: the bar."]), ["Two things.", "Item one: the dock."]);
  assert.deepEqual(played(["Question one: merge it?", "Question two: ship it?"]), ["Question one: merge it?"]);
  assert.deepEqual(played(["1. The dock moved.", "2. The bar is taller."]), ["1. The dock moved."]);
  assert.deepEqual(played(["⁣Beta lead: three open decisions.", "First, pricing.", "Next, the trial length."]), [
    "⁣Beta lead: three open decisions.",
    "First, pricing.",
  ]);
  assert.deepEqual(played(["**First**, pricing.", "**Second**, trial."]), ["**First**, pricing."]);
});

test("plain replies play whole: no list, no cut", () => {
  const reply = [
    "Second thoughts on the dock: it works now.",
    "Also, the build passed.",
    "Should I merge it?",
    "Next, I'll tell the lead?",
  ];
  assert.deepEqual(played(reply), reply);
  assert.deepEqual(played(["Two workers finished.", "Both passed.", "Want details?"]), [
    "Two workers finished.",
    "Both passed.",
    "Want details?",
  ]);
  assert.deepEqual(played(["Done.", "One more thing would help: a screenshot."]), ["Done.", "One more thing would help: a screenshot."]);
});

test("once cut, nothing more of the reply plays", () => {
  const reply = ["Three fixes.", "First, the bar.", "Second, the dock.", "That's all, want me to merge?"];
  assert.deepEqual(played(reply), reply.slice(0, 2));
});

test("runs only something from outside woke are outside; a run with the user's words is theirs", () => {
  const rows = [
    { item: { type: "notification", runId: "r1", trigger: { kind: "delegated" } } },
    { item: { type: "assistant_message", runId: "r1" } },
    { item: { type: "user_message", runId: "r2", trigger: null } },
    { item: { type: "assistant_message", runId: "r2" } },
    { item: { type: "user_message", runId: "r3", trigger: { kind: "message" } } },
    { item: { type: "user_message", runId: "r3", trigger: null } },
    { item: { type: "user_message", runId: null, trigger: { kind: "scheduled" } } },
  ];
  assert.deepEqual([...outsideRuns(rows)], ["r1"]);
});

test("asking for updates is told apart from a walk-through's next", () => {
  for (const text of ["any updates?", "what's waiting", "what came in", "give me the results", "next topic please", "what else is there"])
    assert.equal(asksForUpdates(text), true, text);
  for (const text of ["next", "okay next one", "what's the next question", "update the card", "the results look fine"])
    assert.equal(asksForUpdates(text), false, text);
});

const sentence = (part, text = part) => ({ text, topic: undefined, switching: true, part });

test("lab off: a held topic follows the answer after the short gap", () => {
  const hold = new TopicHold();
  hold.awaitAnswer(0);
  assert.equal(hold.hold(sentence("a"), false, 100), true);
  hold.answered();
  hold.said("Which one?");
  hold.next(true, 100); // the answer still plays
  assert.deepEqual(hold.next(false, 100 + TOPIC_GAP_MS - 1), []);
  assert.equal(hold.next(false, 100 + TOPIC_GAP_MS).length, 1);
});

test("lab on: results follow the answer one at a time, with a pause between them and time to answer a question", () => {
  const hold = new TopicHold();
  hold.setPauses(QUESTION_PAUSE_MS, RESULT_PAUSE_MS);
  hold.awaitAnswer(0);
  for (const part of ["a", "b", "c"]) hold.hold(sentence(part), false, 100);
  hold.answered();
  hold.said("Done.");
  hold.next(true, 5_000); // the answer still plays
  assert.deepEqual(hold.next(false, 5_000 + TOPIC_GAP_MS).map(({ part }) => part), ["a"]);
  hold.said("It works.", true);
  hold.next(true, 10_000);
  assert.deepEqual(hold.next(false, 10_000 + RESULT_PAUSE_MS - 1), []);
  assert.deepEqual(hold.next(false, 10_000 + RESULT_PAUSE_MS).map(({ part }) => part), ["b"]);
  hold.said("Should it ship?", true);
  hold.next(true, 20_000);
  assert.deepEqual(hold.next(false, 20_000 + QUESTION_PAUSE_MS - 1), []);
  assert.deepEqual(hold.next(false, 20_000 + QUESTION_PAUSE_MS).map(({ part }) => part), ["c"]);
});

test("lab on: the user asking for updates lets one held topic follow at once", () => {
  const hold = new TopicHold();
  hold.setPauses(QUESTION_PAUSE_MS, RESULT_PAUSE_MS);
  hold.hold(sentence("a"), true, 0);
  hold.hold(sentence("b"), true, 0);
  hold.awaitAnswer(1_000, false, true);
  hold.answered();
  hold.said("Two came in, want them?");
  hold.next(true, 2_000);
  assert.deepEqual(hold.next(false, 2_000 + TOPIC_GAP_MS).map(({ part }) => part), ["a"]);
  hold.said("It works.", true);
  assert.deepEqual(hold.next(false, 2_000 + 3 * TOPIC_GAP_MS), []);
});

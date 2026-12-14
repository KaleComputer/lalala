// Labs "One thing at a time": a reply that lists several things plays only its first, and outside
// results wait for a quiet talk (or the user's ask), even when the brain leaves `[new topic]` off.
// Run: node --experimental-strip-types --test scripts/one-thing/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  asksForUpdates,
  heldTag,
  NO_ITEMS,
  oneItem,
  outsideRuns,
  QUIET_TALK_MS,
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

test("held tag only while something waits", () => {
  assert.equal(heldTag(0), "");
  assert.equal(heldTag(2), "[held: 2]\n");
});

const sentence = (part, text = part) => ({ text, topic: undefined, switching: true, part });

test("lab off: a held topic follows the answer after the short gap, as before", () => {
  const hold = new TopicHold();
  hold.awaitAnswer(0, false);
  assert.equal(hold.hold(sentence("a"), false, 100), true);
  hold.answered();
  hold.next(true, 100); // the answer still plays
  assert.deepEqual(hold.next(false, 100 + TOPIC_GAP_MS - 1), []);
  assert.equal(hold.next(false, 100 + TOPIC_GAP_MS).length, 1);
});

test("lab on: held topics wait for a quiet minute, one at a time", () => {
  const hold = new TopicHold();
  hold.setQuiet(QUIET_TALK_MS);
  hold.awaitAnswer(0, false);
  hold.hold(sentence("a"), false, 100);
  hold.hold(sentence("b"), false, 200);
  hold.answered();
  hold.next(true, 5_000); // the answer still plays
  assert.deepEqual(hold.next(false, 5_000 + TOPIC_GAP_MS), []);
  assert.deepEqual(hold.next(false, 5_000 + QUIET_TALK_MS - 1), []);
  assert.deepEqual(hold.next(false, 5_000 + QUIET_TALK_MS).map(({ part }) => part), ["a"]);
  const after = 5_000 + QUIET_TALK_MS;
  assert.deepEqual(hold.next(false, after + TOPIC_GAP_MS), []);
  assert.deepEqual(hold.next(false, after + QUIET_TALK_MS).map(({ part }) => part), ["b"]);
});

test("lab on: the user asking for updates lets one held topic follow the answer", () => {
  const hold = new TopicHold();
  hold.setQuiet(QUIET_TALK_MS);
  hold.hold(sentence("a"), true, 0);
  hold.hold(sentence("b"), true, 0);
  hold.awaitAnswer(1_000, false, true);
  hold.answered();
  hold.next(true, 2_000);
  assert.deepEqual(hold.next(false, 2_000 + TOPIC_GAP_MS).map(({ part }) => part), ["a"]);
  assert.deepEqual(hold.next(false, 2_000 + 2 * TOPIC_GAP_MS), []);
  // Talk in between that doesn't ask for updates keeps the rest waiting.
  hold.awaitAnswer(3_000, false, false);
  hold.answered();
  assert.deepEqual(hold.next(false, 3_000 + 2 * TOPIC_GAP_MS), []);
  hold.awaitAnswer(4_000, false, true);
  hold.answered();
  assert.deepEqual(hold.next(false, 4_000 + TOPIC_GAP_MS).map(({ part }) => part), ["b"]);
});

// Tim, 14 Dec: a held "Astra lead: … Hugging Face" update played 23 minutes and many replies later.
const update = (part, at, text = part, topic = undefined) => ({
  text,
  topic,
  switching: true,
  part,
  at,
});

test("a held update never plays once a newer brain reply is heard; it goes back for [unheard]", () => {
  const hold = new TopicHold();
  hold.hold(update("astra", 100, "Astra lead: the fake kid runs on Hugging Face.", "astra lead"), true, 0);
  hold.hold(update("later", 300), true, 0);
  assert.equal(hold.count, 2);
  // The brain's answer to Tim started at 200: the update from 100 is older, the one from 300 not.
  assert.deepEqual(hold.supersede(200, undefined), [["Astra lead: the fake kid runs on Hugging Face."]]);
  assert.equal(hold.count, 1);
  assert.deepEqual(hold.next(false, 10_000).map(({ part }) => part), ["later"]);
  // A part of a reply older than the newest heard one is never held again either.
  assert.equal(hold.outdated(update("astra-rest", 150)), true);
  assert.equal(hold.outdated(update("newer", 400)), false);
});

test("a newer update on the same topic replaces the held one, other topics stay", () => {
  const hold = new TopicHold();
  hold.hold(update("a1", 100, "Astra lead: on Hugging Face.", "astra lead"), true, 0);
  hold.hold(update("k", 150, "Kora runner: needs a key.", "kora runner"), true, 0);
  assert.deepEqual(hold.supersede(200, "astra lead", true), [["Astra lead: on Hugging Face."]]);
  hold.hold(update("a2", 200, "Astra lead: moving to AWS.", "astra lead"), true, 0);
  assert.equal(hold.count, 2);
  assert.deepEqual(hold.next(false, 10_000).map(({ part }) => part), ["k"]);
});

test("asking for what's waiting keeps held updates past the answer", () => {
  const hold = new TopicHold();
  hold.hold(update("a", 100), true, 0);
  hold.awaitAnswer(1_000, false, true);
  assert.deepEqual(hold.supersede(200, undefined), []);
  hold.answered();
  assert.deepEqual(hold.next(false, 1_000 + TOPIC_GAP_MS).map(({ part }) => part), ["a"]);
});

test("updates without a reply time (older bridges) keep the old behaviour", () => {
  const hold = new TopicHold();
  hold.hold(sentence("a"), true, 0);
  assert.deepEqual(hold.supersede(200, undefined), []);
  assert.equal(hold.outdated(sentence("b")), false);
  assert.equal(hold.count, 1);
});

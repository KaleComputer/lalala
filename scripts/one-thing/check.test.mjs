// Labs "One thing at a time": a reply that lists several things plays only its first, and a
// reply that something from outside woke counts as one, even when the brain leaves `[new topic]` off.
// Run: node --experimental-strip-types --test scripts/one-thing/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  asksForUpdates,
  onlyAsksForUpdates,
  NO_ITEMS,
  oneItem,
  outsideRuns,
} from "../../src/voice/oneThing.ts";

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

test("asking for updates is told apart from a walk-through's next, and from a question about something", () => {
  for (const text of ["Updates.", "Updates, please.", "updates please", "Okay, updates?", "any updates?", "what's new", "So what's new?", "what's waiting", "what came in", "next update", "Yes, give me the updates.", "play the next update", "what else is there", "Cool. Next update, please."])
    assert.equal(asksForUpdates(text), true, text);
  for (const text of ["next", "okay next one", "next topic", "what's the next question", "update the card", "the results look fine", "what's new in the harness?", "any news about the contract", "did the update go out", "I want an update to the card", "The updates are annoying me."])
    assert.equal(asksForUpdates(text), false, text);
  assert.equal(onlyAsksForUpdates("Yeah, next update please."), true);
  assert.equal(onlyAsksForUpdates("The card looks good. Any updates?"), false);
  assert.equal(asksForUpdates("The card looks good. Any updates?"), true);
});

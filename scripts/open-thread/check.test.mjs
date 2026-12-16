// Talking with another thread than the brain (src/voice/subThread.ts): the brain's
// `[open thread: <id>]` is found, never shown or spoken, and only a new one opens a thread (never
// history); "back to brain" said or typed is told apart from words meant for the thread.
import assert from "node:assert/strict";
import { test } from "node:test";

import { chatReplyText } from "../../src/voice/chatText.ts";
import { speakableText } from "../../src/voice/speechText.ts";
import { isBackToBrain, newOpenSeen, nextOpenThread, takeOpenThreads } from "../../src/voice/subThreadTags.ts";

test("the tag names the thread", () => {
  assert.deepEqual(takeOpenThreads("[open thread: 4414ae8b-a7bc] Opening it."), ["4414ae8b-a7bc"]);
  assert.deepEqual(takeOpenThreads("[Open Thread:  `mcp:abc` ] ok"), ["mcp:abc"]);
  assert.deepEqual(takeOpenThreads("[open thread: a] then [open thread: b]"), ["a", "b"]);
  assert.deepEqual(takeOpenThreads("[open thread: ] nothing"), []);
  assert.deepEqual(takeOpenThreads("no tag here"), []);
  // Still streaming: half a tag opens nothing.
  assert.deepEqual(takeOpenThreads("[open thread: 4414ae8b"), []);
});

test("the tag is never shown in the chat", () => {
  assert.equal(chatReplyText("[open thread: 4414ae8b] Opening it."), "Opening it.");
  assert.equal(chatReplyText("Opening it. [open thread: x-1]"), "Opening it.");
  // A half tag still streaming never flashes.
  assert.equal(chatReplyText("Opening it. [open thread: 44", true), "Opening it.");
});

test("the tag is never spoken", () => {
  assert.equal(speakableText("[open thread: 4414ae8b] Opening it."), "Opening it.");
  assert.equal(speakableText("[open thread: 4414ae8b]"), "");
});

test("'back to brain' said or typed, and only that", () => {
  for (const words of [
    "back to brain",
    "Back to the brain.",
    "go back to the brain",
    "Okay, back to lalala please.",
    "take me back to the main chat",
    "back to the voice brain",
    "leave this thread",
    "close the thread now",
    "so, back to brain!",
  ]) {
    assert.equal(isBackToBrain(words), true, words);
  }
  for (const words of [
    "",
    "what did the brain say about the release?",
    "send the result back to the brain when you're done",
    "go back to the test and run it again",
    "back to work",
    "is this thread done",
  ]) {
    assert.equal(isBackToBrain(words), false, words);
  }
});

const iso = (ms) => new Date(ms).toISOString();
const reply = (id, text, at, extra = {}) => ({
  visibility: "local",
  item: { id, type: "assistant_message", text, parentItemId: null, updatedAt: iso(at), ...extra },
});

test("only a new tag opens a thread: history and a reload never do", () => {
  const now = Date.now();
  const seen = newOpenSeen();
  const shell = { id: "brain-1" };
  // The page's first rows seed what is there, a tag among them included.
  const history = [reply("r1", "[open thread: old] Opening it.", now - 10_000)];
  assert.equal(nextOpenThread(seen, { shell, rows: history }, now), null);
  // The same rows again (a re-render) open nothing.
  assert.equal(nextOpenThread(seen, { shell, rows: history }, now), null);
  // A new reply with the tag opens its thread.
  const rows = [...history, reply("r2", "[open thread: worker-7] Opening it.", now)];
  assert.equal(nextOpenThread(seen, { shell, rows }, now), "worker-7");
  // Once.
  assert.equal(nextOpenThread(seen, { shell, rows }, now), null);
  // A sub-agent's message or another thread's row never opens one.
  const nested = [...rows, reply("r3", "[open thread: nope]", now, { parentItemId: "r2" })];
  assert.equal(nextOpenThread(seen, { shell, rows: nested }, now), null);
  const synthetic = [...nested, { ...reply("r4", "[open thread: nope]", now), visibility: "synthetic" }];
  assert.equal(nextOpenThread(seen, { shell, rows: synthetic }, now), null);
  // A tag the page first sees long after it was written (a reconnect's older rows) is history.
  const late = [...synthetic, reply("r5", "[open thread: stale]", now - 10 * 60_000)];
  assert.equal(nextOpenThread(seen, { shell, rows: late }, now), null);
});

test("a new brain thread seeds again", () => {
  const now = Date.now();
  const seen = newOpenSeen();
  nextOpenThread(seen, { shell: { id: "a" }, rows: [reply("x", "hi", now)] }, now);
  assert.equal(
    nextOpenThread(seen, { shell: { id: "b" }, rows: [reply("y", "[open thread: t]", now)] }, now),
    null,
  );
  assert.equal(
    nextOpenThread(
      seen,
      { shell: { id: "b" }, rows: [reply("y", "[open thread: t]", now), reply("z", "[open thread: u]", now)] },
      now,
    ),
    "u",
  );
});

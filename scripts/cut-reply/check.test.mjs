// A reply cut off mid-sentence by another thread's message and written again is one update: in the chat,
// for the voice and after a reload (29 Dec, run 6106: the half stayed above the whole one).
// Run: node --experimental-strip-types --test scripts/cut-reply/check.test.mjs
import "../v3/resolve.mjs";

import assert from "node:assert/strict";
import { test } from "node:test";

import { EVENTS, HALF, OTHER, SNAPSHOT, WHOLE } from "./run6106.mjs";

const origin = "https://t3.example";
const storage = new Map([
  ["lalala.t3.session", JSON.stringify({ origin, expiresAt: Date.now() + 60_000 })],
  ["lalala.t3.thread", JSON.stringify({ origin, threadId: "brain" })],
]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem() {} };
globalThis.window = Object.assign(new EventTarget(), { clearTimeout });
globalThis.document = new EventTarget();

const { browserHarness } = await import("../../src/voice/adapters/harness/browser.ts");
const { T3Socket } = await import("../../src/voice/adapters/harness/t3.ts");
const { chatEntries } = await import("../../src/voice/v3/chatModel.ts");
const bridge = await import("../../vite/t3bridge.mjs");
const { createMediaSend } = await import("../../vite/mediaSend.mjs");

const shown = (text) => text.replace("[new topic] ", "");
const chat = (rows) =>
  chatEntries({ rows, held: [], heldLong: false, calls: [], compacting: false, lastSeenAt: null, now: Date.now() })
    .filter((entry) => entry.kind === "assistant")
    .map((entry) => entry.text.trim());
const byBridge = (item) => bridge.slim("local", item, new Map());

/** lalala.talk's harness on a T3 whose brain thread holds `snapshot`; `send` streams an item's update. */
async function onBrowser(t, snapshot) {
  let receive;
  t.mock.method(T3Socket.prototype, "connect", async () => {});
  t.mock.getter(T3Socket.prototype, "open", () => true);
  t.mock.method(T3Socket.prototype, "request", () => new Promise(() => {}));
  t.mock.method(T3Socket.prototype, "stream", (method, _input, listener) => {
    if (method === "orchestration.subscribeThread") {
      receive = listener;
      listener({
        kind: "snapshot",
        projection: {
          thread: { id: "brain" }, runs: [], messages: [], providerThreads: [], providerTurns: [],
          visibleTurnItems: snapshot.map((item) => ({ visibility: "local", item })),
        },
      });
    }
    return { done: new Promise(() => {}), stop() {} };
  });
  const rows = new Map();
  t.after(
    browserHarness().events((event) => {
      if (event.type === "hello") for (const row of event.rows) rows.set(row.item.id, row);
      if (event.type !== "row") return;
      rows.delete(event.row.item.id);
      rows.set(event.row.item.id, event.row);
    }),
  );
  await new Promise(setImmediate);
  return { rows, send: (item) => receive({ kind: "event", event: { type: "turn-item.updated", payload: item } }) };
}

/** The chat after every update of a run: never the half and its restart together. */
function followed(rows, seen) {
  const entries = chat(rows);
  seen.push(entries);
  assert.ok(entries.filter((text) => text.startsWith("Docs")).length <= 1, `shown twice: ${JSON.stringify(entries)}`);
  return entries;
}

test("live, through the app's bridge: the whole reply takes the half one's place", () => {
  const rows = new Map();
  const seen = [];
  for (const item of EVENTS) {
    rows.delete(item.id);
    rows.set(item.id, byBridge(item));
    followed([...rows.values()], seen);
  }
  assert.ok(seen.some((entries) => entries[0] === shown(HALF)), "the half shows until it is written again");
  assert.deepEqual(seen.at(-1), [shown(WHOLE), shown(OTHER)]);
});

test("live, through lalala.talk's harness: the same", async (t) => {
  const { rows, send } = await onBrowser(t, []);
  const seen = [];
  for (const item of EVENTS) {
    send(item);
    followed([...rows.values()], seen);
  }
  assert.deepEqual(seen.at(-1), [shown(WHOLE), shown(OTHER)]);
});

test("after a reload both updates are there once, on both", async (t) => {
  assert.deepEqual(chat(SNAPSHOT.map(byBridge)), [shown(WHOLE), shown(OTHER)]);
  const { rows } = await onBrowser(t, SNAPSHOT);
  assert.deepEqual(chat([...rows.values()]), [shown(WHOLE), shown(OTHER)]);
});

test("the new message told first, the half one after it: both once, in the order they were written", () => {
  const [wake, half, steer, whole, other] = SNAPSHOT;
  const swapped = [wake, half, steer, { ...whole, text: OTHER }, { ...other, text: WHOLE }];
  assert.deepEqual(chat(swapped.map(byBridge)), [shown(OTHER), shown(WHOLE)]);
});

test("a half nobody wrote again stays in the chat", () => {
  const [wake, half, steer, , other] = SNAPSHOT;
  assert.deepEqual(chat([wake, half, steer, other].map(byBridge)), [shown(HALF), shown(OTHER)]);
});

test("a reply the user stopped stays in the chat", () => {
  const [wake, half, steer, whole] = SNAPSHOT;
  // Stopped in T3: the run ends there, and the next run is another one.
  assert.deepEqual(chat([wake, half, { ...whole, runId: "run-6107" }].map(byBridge)), [shown(HALF), shown(WHOLE)]);
  // Their own words steered into it.
  const own = { ...steer, senderThreadId: undefined, createdBy: "user", text: "wait, which screen?" };
  assert.ok(chat([wake, half, own, whole].map(byBridge)).includes(shown(HALF)));
});

test("two whole updates that sound alike both stay", () => {
  const [wake, half, steer, whole, other] = SNAPSHOT;
  const alike = [wake, { ...half, status: "completed", text: WHOLE }, steer, whole, other];
  assert.equal(chat(alike.map(byBridge)).length, 3);
});

test("a picture in the half and in its restart goes to Telegram once", () => {
  const sent = [];
  const media = createMediaSend({ command: ["send"], workspaceRoot: "/w", startedAt: 0, run: (_file, args) => sent.push(args[0]) });
  const [, half, steer, whole] = SNAPSHOT;
  const asked = { ...steer, id: "asked", runId: "run-1", senderThreadId: undefined, startedAt: "2026-12-29T10:50:00Z", text: "[telegram] show me" };
  const picture = "![the screen](/tmp/screen.png) ";
  const rows = [asked, { ...half, text: picture + half.text }, steer, { ...whole, text: picture + whole.text }].map(byBridge);
  media.take(rows.slice(0, 3));
  media.take(rows);
  assert.deepEqual(sent, ["/tmp/screen.png"]);
});

const cutReply = await import("../../src/voice/cutReply.ts").catch(() => null);

test("speech: a half sentence is never whole, a finished one is", () => {
  assert.equal(cutReply.wholeSentences("One is done. The biggest"), "One is done.");
  assert.equal(cutReply.wholeSentences("One is done. Two is done."), "One is done. Two is done.");
  assert.equal(cutReply.wholeSentences("It passed 3."), "");
  assert.equal(cutReply.wholeSentences("The biggest"), "");
});

test("speech: a restart goes on after the sentences the half gave the call", () => {
  const said = { text: "One is done. Two is done. The big", marks: [{ at: 12, parts: 1 }, { at: 25, parts: 1 }] };
  const at = (text, streaming = false) => cutReply.resumeAt(said, text, streaming)?.at ?? null;
  assert.equal(at("One is done. Two is done. The biggest is three."), 25);
  assert.equal(at("One is", true), null, "still writing the opening: it waits");
  assert.equal(at("One is"), 0);
  assert.equal(at("One is done. Two is not done."), 12, "a changed sentence is said");
  assert.equal(at("Something else.", true), 0);
});

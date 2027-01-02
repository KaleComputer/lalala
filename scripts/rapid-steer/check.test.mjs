// Replay a provider disconnect, two steers and recovery locally. No socket, mic or speaker.
import "../v3/resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { slim } = await import("../../vite/t3bridge.mjs");
const { INITIAL_BRIDGE_STATE, reduceBridgeState } = await import("../../src/t3/bridgeState.ts");
const { chatEntries } = await import("../../src/voice/v3/chatModel.ts");
const { newOpenSeen, nextOpenThread, OPEN_THREAD_TAG } = await import("../../src/voice/subThreadTags.ts");
const { speakableText } = await import("../../src/voice/speechText.ts");
const { takeFocus } = await import("../../src/voice/follow.ts");
const { cutsBefore, replySentences, resumeAt } = await import("../../src/voice/cutReply.ts");

const now = Date.now();
const at = (second) => new Date(now - 90_000 + second * 1000).toISOString();
const reply = (id, second, text, more = {}) => ({
  id, threadId: "brain", runId: "turn", type: "assistant_message", startedAt: at(second), text, ...more,
});
const ask = (id, second) => reply(id, second, id, { messageId: id, type: "user_message" });
const project = (item) => slim("local", item);
const tag = "[open thread: mcp:sample-7]";
const cut = reply("half", 9, tag.slice(0, -4), { status: "interrupted" });
const steers = [ask("first", 10), ask("second", 11)];
const ack = "Opening the sample now.";
const stale = reply("old", 20, ack, { streaming: true });
const retry = reply("new", 34, ack);
const blank = { ...stale, text: "", streaming: false, status: "cancelled", updatedAt: at(80) };
const answer = reply("answer", 80, tag + " [show: notes] Review is ready.");
const start = [ask("start", 0), cut, ...steers];

function page(initial = []) {
  let state = INITIAL_BRIDGE_STATE;
  const seen = newOpenSeen();
  const send = (event) => {
    state = reduceBridgeState(state, event);
    return nextOpenThread(seen, state, now);
  };
  const load = (items) => send({
    type: "hello", shell: { id: "brain", active: true }, connected: true, rows: items.map(project),
  });
  assert.equal(load(initial), null);
  const chat = (held = []) => chatEntries({ ...state, held, calls: [], lastSeenAt: null, now })
    .filter((entry) => entry.kind === "assistant" || entry.kind === "user");
  return {
    load, send, chat, state: () => state, row: (item) => send({ type: "row", row: project(item) }),
    replies: () => chat().filter((entry) => entry.kind === "assistant").map((entry) => entry.text),
  };
}

test("C1 interrupted directive, terminal partial and replay stay silent", () => {
  for (const status of ["interrupted", "cancelled", "completed"]) {
    const p = page([start[0]]);
    const item = { ...cut, text: "One moment. " + cut.text, status };
    for (const streaming of [true, false]) {
      assert.equal(p.row({ ...item, status: streaming ? "running" : status, streaming }), null);
      assert.deepEqual(p.replies(), ["One moment."]);
    }
    assert.equal(speakableText(item.text), "One moment.");
    assert.equal(speakableText(item.text + "\nMore words."), "One moment. More words.");
    for (let i = 1; i < tag.length; i++) {
      assert.equal(speakableText("One moment. " + tag.slice(0, i)), "One moment.");
    }
    p.load([item, cut]);
    assert.deepEqual(p.replies(), ["One moment."]);
    assert.equal(p.row(reply("words", 15, "Read [section two] first.")), null);
    assert.deepEqual(p.replies(), ["One moment.", "Read [section two] first."]);
  }
});

test("C2 two steers preserve sends, real work and final answer, then the next turn", async (t) => {
  const origin = "https://t3.example";
  const storage = new Map([
    ["lalala.t3.session", JSON.stringify({ origin, expiresAt: now + 600_000 })],
    ["lalala.t3.thread", JSON.stringify({ origin, threadId: "brain" })],
  ]);
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem() {} };
  globalThis.window = Object.assign(new EventTarget(), { clearTimeout, setTimeout });
  globalThis.document = new EventTarget();
  const { browserHarness } = await import("../../src/voice/adapters/harness/browser.ts");
  const { T3Socket } = await import("../../src/voice/adapters/harness/t3.ts");
  const p = page();
  let receive;
  const event = (type, payload) => receive({ kind: "event", event: { type, payload } });
  const put = (item) => event("turn-item.updated", item);
  const run = (id, status, userMessageId) => event("run.updated", { id, status, userMessageId, requestedAt: at(0) });
  const socket = T3Socket.prototype;
  t.mock.method(socket, "connect", async () => {});
  t.mock.getter(socket, "open", () => true);
  t.mock.method(socket, "stream", (method, _, callback) => {
    if (method === "orchestration.subscribeThread") {
      receive = callback;
      callback({ kind: "snapshot", projection: {
        thread: { id: "brain" }, runs: [], messages: [], providerThreads: [], providerTurns: [], visibleTurnItems: [],
      } });
    }
    return { done: new Promise(() => {}), stop() {} };
  });
  const promoted = [];
  t.mock.method(socket, "request", async (method, command) => {
    if (method === "server.getConfig") return new Promise(() => {});
    assert.equal(command.type, "queued-message.promote-to-steer");
    assert.equal(command.targetRunId, "turn");
    const id = command.queuedRunId.slice(2);
    promoted.push(id);
    run(command.queuedRunId, "cancelled", id);
    put(steers.find((item) => item.id === id));
  });
  const harness = browserHarness();
  t.after(harness.events(p.send));
  await new Promise(setImmediate);
  run("turn", "running", "start");
  put(start[0]);
  const draft = reply("draft", 8, "An earlier thought", { streaming: true });
  put(draft);
  for (const { id } of steers) {
    run("q-" + id, "queued", id);
    event("message.updated", { id, text: id, role: "user" });
  }
  await Promise.all(steers.map(({ id }) => harness.steer(id)));
  assert.deepEqual(promoted, ["first", "second"]);
  assert.equal(p.state().shell.active, true);
  assert.deepEqual(p.chat(steers.map((item) => ({ ...item, restored: true })))
    .filter((entry) => entry.kind === "user").map((entry) => [entry.text, entry.pending]),
    [["start", null], ["first", null], ["second", null]]);
  put({ ...draft, status: "interrupted" });
  assert.equal(p.chat().some((entry) => entry.streaming), false);
  put(stale);
  put(answer);
  assert.equal(p.state().shell.active, true, "still working until the run actually ends");
  assert.deepEqual(spoken(p, "old"), [], "a stale stream must not flush its tail");
  assert.deepEqual(spoken(p, "answer"), ["Review is ready."]);
  run("turn", "completed", "start");
  assert.equal(p.state().shell.active, false);
  assert.equal(p.chat().some((entry) => entry.streaming || entry.pending), false);
  assert.equal(p.replies().at(-1), "Review is ready.");
  run("next", "running", "later");
  put({ ...ask("later", 81), runId: "next" });
  put(reply("next-answer", 82, "Next answer.", { streaming: true, runId: "next" }));
  assert.equal(p.chat().at(-1).streaming, true);
  put(reply("next-answer", 82, "Next answer.", { runId: "next" }));
  assert.deepEqual(spoken(p, "next-answer"), ["Next answer."]);
  put(reply("more", 83, "More", { streaming: true, runId: "next" }));
  run("pending", "queued", "queued");
  run("next", "interrupted", "later");
  assert.equal(p.state().shell.active, true, "unrelated pending work survives");
  assert.equal(p.chat().at(-1).streaming, false);
  run("pending", "cancelled", "queued");
  assert.equal(p.state().shell.active, false);
  assert.equal(p.chat().at(-1).streaming, false);
  assert.deepEqual(spoken(p, "more"), []);
  assert.deepEqual(p.replies().slice(-2), ["Next answer.", "More"]);
});

test("C3 only complete live opens navigate, once across recovery, history and replay", () => {
  const p = page([start[0]]);
  for (const item of [...start.slice(1), stale, retry]) assert.equal(p.row(item), null);
  p.load([...start, stale, retry]);
  assert.equal(p.row(reply("compact", 50, "", { type: "compaction" })), null);
  assert.equal(p.row(answer), "mcp:sample-7");
  assert.equal(p.row(blank), null);
  assert.equal(p.row(answer), null);
  assert.equal(p.row({ ...answer, id: "replayed" }), null);
  assert.equal(p.row(reply("bad", 81, "[open thread: mcp:cut [show: notes]")), null);
  assert.equal(p.row(reply("cancel", 82, "[open thread: gone]", { status: "cancelled" })), null);
  assert.equal(p.load([answer, reply("history", 82, "[open thread: old]")]), null);
  assert.equal(p.send({ type: "older", rows: [project(reply("older", 2, "[open thread: older]"))] }), null);
  const fresh = reply("fresh", 85, "[open thread: other", { runId: "next", streaming: true });
  assert.equal(p.row(fresh), null);
  assert.equal(p.row({ ...fresh, text: fresh.text + "]" }), "other");
  assert.equal(p.row({ ...fresh, text: fresh.text + "] Done.", streaming: false }), null);
  assert.equal(page().row(answer), "mcp:sample-7", "an empty initial snapshot still seeds navigation");
  assert.equal(p.row({ ...answer, id: "again", runId: "another-turn" }), "mcp:sample-7");
});

// Inspect the same sentence queue and recovery offsets used by the voice engine, without audio.
function spoken(p, id, said = new Map()) {
  const { rows } = p.state();
  const { item } = rows.find((row) => row.item.id === id);
  const { text } = takeFocus(item.text.replace(OPEN_THREAD_TAG, ""));
  let queued = 0;
  for (const cut of cutsBefore(rows).get(id) ?? []) {
    if (!said.has(cut.id)) continue;
    const point = resumeAt(said.get(cut.id), text, item.streaming);
    if (!point) return [];
    queued = Math.max(queued, point.at);
  }
  return replySentences(item, text, queued).sentences.map(speakableText).filter(Boolean);
}

test("C4 overlapping acknowledgements render and speak once, intentional repeats survive", () => {
  const p = page([start[0], ...steers]);
  p.row(stale);
  assert.deepEqual(p.replies(), [ack]);
  assert.deepEqual(spoken(p, "old"), [], "the streaming tail is still pending");
  p.row({ ...retry, text: "Opening the", streaming: true });
  assert.equal(p.replies().length, 1);
  assert.deepEqual(spoken(p, "old"), [], "no premature speech on recovery");
  p.row(retry);
  assert.deepEqual(p.replies(), [ack]);
  assert.deepEqual([...spoken(p, "old"), ...spoken(p, "new")], [ack]);
  p.load([...start, stale, retry]);
  assert.deepEqual(p.replies(), [ack]);
  assert.deepEqual([...spoken(p, "old"), ...spoken(p, "new")], [ack]);
  p.row(blank);
  p.row(stale);
  p.row(answer);
  assert.deepEqual(p.replies(), [ack, "Review is ready."]);
  p.row(reply("repeat", 84, ack, { runId: "next" }));
  assert.deepEqual(p.replies(), [ack, "Review is ready.", ack]);
  assert.deepEqual(spoken(p, "repeat"), [ack]);

  // A trailing space lets the first stream speak before disconnect. Cancellation erases its text,
  // but the replacement must still resume after that sentence, even on a batched update.
  const early = page(start);
  early.row({ ...stale, text: ack + " " });
  const heard = spoken(early, "old");
  assert.deepEqual(heard, [ack]);
  const said = new Map([["old", { text: ack + " ", marks: [{ at: ack.length, parts: 0 }] }]]);
  early.row(retry);
  assert.deepEqual(spoken(early, "new", said), []);
  early.row(blank);
  assert.deepEqual(spoken(early, "new", said), []);
  early.row({ ...retry, id: "another" });
  assert.deepEqual(early.replies(), [ack, ack], "two finished messages remain distinct");

  const across = page([start[0]]);
  for (const item of [{ ...stale, startedAt: at(8) }, ...steers, retry]) across.row(item);
  assert.deepEqual(across.replies(), [ack]);
  assert.deepEqual([...spoken(across, "old"), ...spoken(across, "new")], [ack]);
});

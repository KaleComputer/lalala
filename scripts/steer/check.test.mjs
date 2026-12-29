// A waiting message and its Steer: the page reads T3's queue, and a tap puts exactly that message into
// the running turn, once, with T3's own command; the rest stay queued in order. The T3 here is a
// stand-in that follows its rules (a promote works only on a message still queued and a turn that runs,
// a known command id is answered with what it did). No T3 server is touched.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      return next(specifier + ".ts", context);
    }
  },
});
const { browserHarness } = await import("../../src/voice/adapters/harness/browser.ts");
const { T3Socket, SOCKET_CLOSED } = await import("../../src/voice/adapters/harness/t3.ts");
const { queueOf, steerQueued } = await import("../../src/voice/adapters/harness/queue.ts");
const { chatEntries } = await import("../../src/voice/v3/chatModel.ts");
const { INITIAL_BRIDGE_STATE, reduceBridgeState } = await import("../../src/t3/bridgeState.ts");

const origin = "https://t3.example";
const storage = new Map([
  ["lalala.t3.session", JSON.stringify({ origin, expiresAt: Date.now() + 600_000 })],
  ["lalala.t3.thread", JSON.stringify({ origin, threadId: "brain" })],
]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem() {} };
globalThis.window = Object.assign(new EventTarget(), { clearTimeout });
globalThis.document = new EventTarget();

const tick = () => new Promise(setImmediate);
const AT = Date.parse("2026-12-29T10:00:00Z");

/** T3's queue, as far as this needs it. */
function fakeT3(t) {
  const runs = new Map();
  const items = new Set();
  const receipts = new Map();
  const steered = [];
  const commands = [];
  let receive = null;
  const t3 = {
    runs, steered, commands,
    /** Called before a promote is worked on: throw to stand in for the network or T3. */
    before: () => {},
    /** Called after it was done, before the answer: throw to lose the answer. */
    after: () => {},
    event(type, payload) {
      receive?.({ kind: "event", event: { type, payload } });
    },
    run(id, status, messageId, more = {}) {
      const known = runs.has(id);
      const run = { ...runs.get(id), id, status, userMessageId: messageId, ordinal: runs.get(id)?.ordinal ?? runs.size + 1, requestedAt: new Date(AT).toISOString(), ...more };
      runs.set(id, run);
      t3.event(known ? "run.updated" : "run.created", run);
    },
    message(id, text, more = {}) {
      t3.event("message.updated", { id, role: "user", createdBy: "user", text, attachments: [], createdAt: new Date(AT + runs.size * 1000).toISOString(), ...more });
    },
    queue(messageId, text, more = {}) {
      const position = Math.max(0, ...[...runs.values()].filter((r) => r.status === "queued").map((r) => r.queuePosition)) + 1;
      t3.run(`run-${messageId}-${runs.size}`, "queued", messageId, { queuePosition: position });
      t3.message(messageId, text, more);
    },
    row(messageId, text, runId) {
      items.add(messageId);
      t3.event("turn-item.updated", { id: `item-${messageId}`, threadId: "brain", type: "user_message", messageId, text, runId, status: "completed", startedAt: new Date(AT + 60_000).toISOString() });
    },
    queued: () => [...runs.values()].filter((r) => r.status === "queued").sort((a, b) => a.queuePosition - b.queuePosition).map((r) => r.userMessageId),
    promote(command) {
      const receipt = receipts.get(command.commandId);
      if (receipt === "rejected") throw new Error("Previously rejected.");
      if (receipt === "accepted") return;
      const run = runs.get(command.queuedRunId);
      const target = runs.get(command.targetRunId);
      if (run?.status !== "queued" || target?.status !== "running") {
        receipts.set(command.commandId, "rejected");
        throw new Error(run?.status !== "queued" ? "is not queued." : "cannot be steered.");
      }
      receipts.set(command.commandId, "accepted");
      steered.push(run.userMessageId);
      t3.run(run.id, "cancelled", run.userMessageId, { queuePosition: null });
      t3.row(run.userMessageId, run.userMessageId, target.id);
    },
  };
  const socket = T3Socket.prototype;
  t.mock.method(socket, "connect", async () => {});
  t.mock.getter(socket, "open", () => true);
  t.mock.method(socket, "stream", (method, { threadId }, chunk) => {
    if (method === "orchestration.subscribeThread" && threadId === "brain") {
      receive = chunk;
      chunk({ kind: "snapshot", projection: { thread: { id: "brain" }, runs: t3.snapshotRuns ?? [], messages: t3.snapshotMessages ?? [], providerThreads: [], providerTurns: [], visibleTurnItems: [] } });
    }
    return { done: new Promise(() => {}), stop() {} };
  });
  t.mock.method(socket, "request", async (method, command) => {
    if (method === "server.getConfig") return new Promise(() => {});
    assert.equal(method, "orchestration.dispatchCommand");
    commands.push(command);
    await t3.before(command);
    t3.promote(command);
    await t3.after(command);
  });
  return t3;
}

async function page(t, setup = () => {}) {
  const t3 = fakeT3(t);
  setup(t3);
  const harness = browserHarness();
  let state = INITIAL_BRIDGE_STATE;
  t.after(harness.events((event) => { state = reduceBridgeState(state, event); }));
  await tick();
  return { t3, harness, state: () => state, chat: (held = []) => bubbles(state, held) };
}
const bubbles = (state, held = []) =>
  chatEntries({ rows: state.rows, held, heldLong: false, queue: state.queue, calls: [], compacting: false, lastSeenAt: null, now: AT + 90_000 })
    .filter((entry) => entry.kind === "user")
    .map((entry) => [entry.text, entry.pending, entry.steer ?? null]);

test("words behind a running turn say queued, in T3's order, with their hand; the turn's own never", async (t) => {
  const { t3, chat } = await page(t);
  t3.run("turn", "running", "now");
  t3.row("now", "now", "turn");
  for (const id of ["a", "b", "c"]) t3.queue(id, `words ${id}\n\n[canvas: none · follow off · delegates: default]`);
  assert.deepEqual(chat(), [["now", null, null], ["words a", "queued", "a"], ["words b", "queued", "b"], ["words c", "queued", "c"]]);
  const [a, , c] = [...t3.runs.values()].filter((run) => run.status === "queued");
  t3.run(c.id, "queued", "c", { queuePosition: 0 });
  assert.deepEqual(chat().slice(1).map(([text]) => text), ["words c", "words a", "words b"], "reordered in T3");
  t3.run(a.id, "cancelled", "a", { queuePosition: null });
  assert.deepEqual(chat().slice(1).map(([text]) => text), ["words c", "words b"], "cancelled in T3");
});

test("a page opened later finds the queue in T3's snapshot", async (t) => {
  const { chat } = await page(t, (t3) => {
    t3.snapshotRuns = [{ id: "turn", status: "running", userMessageId: "now", ordinal: 1 }, { id: "q", status: "queued", userMessageId: "a", ordinal: 2, queuePosition: 1 }];
    t3.snapshotMessages = [{ id: "a", role: "user", createdBy: "user", text: "from the phone", attachments: [], createdAt: new Date(AT).toISOString() }];
  });
  assert.deepEqual(chat(), [["from the phone", "queued", "a"]]);
});

test("only the user's own words are shown: no agent messages, results, schedules or /compact", () => {
  const runs = new Map();
  const messages = new Map();
  const add = (id, more) => {
    runs.set(id, { id, status: "queued", userMessageId: id, ordinal: runs.size, queuePosition: runs.size });
    messages.set(id, { id, role: "user", createdBy: "user", text: id, ...more });
  };
  add("mine", {});
  add("agent", { createdBy: "agent", senderThreadId: "t" });
  add("result", { delegatedCompletion: {} });
  add("note", { notification: {} });
  add("cron", { scheduledTaskId: "s" });
  add("compact", { text: "/compact" });
  assert.deepEqual(queueOf(runs, messages, () => "").messages.map((m) => m.messageId), ["mine"]);
});

test("this page's own copy and T3's are one bubble, and it keeps its place in the list when the copy goes", async (t) => {
  const { t3, state } = await page(t);
  t3.run("turn", "running", "now");
  const held = [{ id: "o1", messageId: "a", text: "words", at: AT, images: [], recording: null, sent: true }];
  const list = (h) => chatEntries({ rows: state().rows, held: h, heldLong: false, queue: state().queue, calls: [], compacting: false, lastSeenAt: null, now: AT }).filter((e) => e.kind === "user");
  assert.deepEqual(list(held).map((e) => [e.id, e.pending, e.steer]), [["held:o1", "queued", "a"]], "on its way");
  t3.queue("a", "words");
  assert.deepEqual(list(held).map((e) => [e.id, e.pending, e.steer]), [["held:o1", "queued", "a"]], "in T3's queue");
  assert.deepEqual(list([]).map((e) => [e.id, e.pending, e.steer]), [["held:o1", "queued", "a"]], "the copy is gone");
});

test("nothing running: queued has no hand", () => {
  const held = [{ id: "o1", messageId: "a", text: "words", at: AT, images: [], recording: null }];
  assert.deepEqual(bubbles(INITIAL_BRIDGE_STATE, held), [["words", "queued", null]]);
  const own = { ...INITIAL_BRIDGE_STATE, queue: { messages: [], turn: "a" } };
  assert.deepEqual(bubbles(own, held), [["words", "queued", null]], "its own turn starting");
});

test("steer sends T3's own command for exactly that message; the others keep their order", async (t) => {
  const { t3, harness, chat } = await page(t);
  t3.run("turn", "running", "now");
  for (const id of ["a", "b", "c", "d"]) t3.queue(id, id);
  const run = [...t3.runs.values()].find((r) => r.userMessageId === "c");
  await harness.steer("c");
  assert.equal(t3.commands.length, 1);
  const { commandId, ...command } = t3.commands[0];
  assert.ok(commandId);
  assert.deepEqual(command, { type: "queued-message.promote-to-steer", threadId: "brain", queuedRunId: run.id, targetRunId: "turn" });
  assert.deepEqual(t3.steered, ["c"]);
  assert.deepEqual(t3.queued(), ["a", "b", "d"]);
  assert.deepEqual(chat(), [["c", null, null], ["a", "queued", "a"], ["b", "queued", "b"], ["d", "queued", "d"]]);
});

test("a double tap steers once; two messages steer in the order tapped", async (t) => {
  const { t3, harness } = await page(t);
  t3.run("turn", "running", "now");
  for (const id of ["a", "b", "c"]) t3.queue(id, id);
  await Promise.all([harness.steer("b"), harness.steer("b"), harness.steer("a")]);
  await harness.steer("b");
  assert.deepEqual(t3.steered, ["b", "a"]);
  assert.equal(t3.commands.length, 2);
  assert.deepEqual(t3.queued(), ["c"]);
});

test("a tap before T3 has the message waits for it", async (t) => {
  const { t3, harness } = await page(t);
  t3.run("turn", "running", "now");
  const steer = harness.steer("a");
  await tick();
  assert.equal(t3.commands.length, 0);
  t3.queue("a", "a");
  await steer;
  assert.deepEqual(t3.steered, ["a"]);
});

test("the turn ends first: the message starts by itself and is not sent again", async (t) => {
  const { t3, harness } = await page(t);
  t3.run("turn", "waiting", "now");
  t3.queue("a", "a");
  const steer = harness.steer("a");
  await tick();
  t3.run("turn", "completed", "now");
  t3.run([...t3.runs.values()].at(-1).id, "starting", "a", { queuePosition: null });
  await steer;
  assert.deepEqual([t3.steered, t3.commands.length], [[], 0]);
});

test("the turn ends as the command arrives: T3 refuses, the message goes with its own turn", async (t) => {
  const { t3, harness } = await page(t);
  t3.run("turn", "running", "now");
  t3.queue("a", "a");
  const mine = [...t3.runs.values()].at(-1).id;
  t3.before = () => {
    t3.run("turn", "completed", "now");
    t3.run(mine, "running", "a", { queuePosition: null });
  };
  await harness.steer("a");
  assert.deepEqual([t3.steered, t3.commands.length], [[], 1]);
});

test("another device steered it first: done, not twice", async (t) => {
  const { t3, harness } = await page(t);
  t3.run("turn", "running", "now");
  t3.queue("a", "a");
  const mine = [...t3.runs.values()].at(-1).id;
  t3.before = () => {
    t3.before = () => {};
    t3.promote({ commandId: "other-device", queuedRunId: mine, targetRunId: "turn" });
  };
  await harness.steer("a");
  assert.deepEqual(t3.steered, ["a"]);
});

test("the answer is lost with the socket: asked again under the same id, steered once", async (t) => {
  const t3 = fakeT3(t);
  // The page hears nothing of what T3 did before the link dropped.
  const runs = [{ id: "turn", status: "running", userMessageId: "now" }, { id: "q", status: "queued", userMessageId: "a" }];
  for (const run of runs) t3.runs.set(run.id, run);
  const ids = [];
  let n = 0;
  const result = await steerQueued("a", {
    runs: () => runs,
    onThread: () => false,
    promote: async (command) => {
      ids.push(command.commandId);
      t3.promote(command);
      if (ids.length === 1) throw new Error(SOCKET_CLOSED);
    },
    linkLost: (error) => error.message === SOCKET_CLOSED,
    newId: () => `id-${(n += 1)}`,
    sleep: async () => {},
  });
  assert.deepEqual([result, ids, t3.steered], ["steered", ["id-1", "id-1"], ["a"]]);
});

test("the socket drops before T3 saw it: it still goes, once", async (t) => {
  const { t3, harness } = await page(t);
  t3.run("turn", "running", "now");
  t3.queue("a", "a");
  t3.before = () => {
    t3.before = () => {};
    throw new Error(SOCKET_CLOSED);
  };
  await harness.steer("a");
  assert.deepEqual([t3.steered, new Set(t3.commands.map((c) => c.commandId)).size], [["a"], 1]);
});

test("T3 refuses for good: the tap fails, the message keeps its place, and a later tap works", async (t) => {
  const { t3, harness, chat } = await page(t);
  t3.run("turn", "running", "now");
  for (const id of ["a", "b", "c"]) t3.queue(id, id);
  t3.before = () => { throw new Error("Provider session is not active."); };
  await assert.rejects(harness.steer("b"), /not active/);
  assert.equal(new Set(t3.commands.map((c) => c.commandId)).size, t3.commands.length, "a refused id is never reused");
  assert.deepEqual([t3.steered, t3.queued()], [[], ["a", "b", "c"]]);
  assert.deepEqual(chat().map(([text, pending, steer]) => [text, pending, steer]), [["a", "queued", "a"], ["b", "queued", "b"], ["c", "queued", "c"]]);
  t3.before = () => {};
  await harness.steer("b");
  assert.deepEqual([t3.steered, t3.queued()], [["b"], ["a", "c"]]);
});

test("no moment comes: it gives up and says so, nothing sent", async () => {
  let clock = 0;
  const sent = [];
  await assert.rejects(
    steerQueued("a", {
      runs: () => [{ id: "turn", status: "waiting", userMessageId: "now" }, { id: "q", status: "queued", userMessageId: "a" }],
      onThread: () => false,
      promote: async (command) => void sent.push(command),
      linkLost: () => false,
      newId: () => "id",
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    }),
    /Still waiting/,
  );
  assert.deepEqual(sent, []);
});

test("T3 puts a steered message back in its queue (the turn ended under it): queued again, with its hand", async (t) => {
  const { t3, harness, chat } = await page(t);
  t3.run("turn", "running", "now");
  t3.queue("a", "a");
  await harness.steer("a");
  assert.deepEqual(chat(), [["a", null, null]]);
  t3.queue("a", "a");
  assert.deepEqual(chat(), [["a", "queued", "a"]], "one bubble, waiting");
  await harness.steer("a");
  assert.deepEqual([t3.steered, chat()], [["a", "a"], [["a", null, null]]]);
});

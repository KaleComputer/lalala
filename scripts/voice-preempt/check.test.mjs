// Words the user said go into the brain's running turn at once; typed words, and words to an open
// worker thread, wait for its end (Tim, 30 Dec: "messages that are sent via voice, interrupt the chat
// immediately"). The T3 here is a stand-in with its rules: "auto" steers a turn that runs, starts when
// idle and queues behind one that is only starting or compacting; a known command id does nothing
// twice; a promote works only on a queued message and a running turn. No T3 server is touched.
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

const origin = "https://t3.example";
const storage = new Map([
  ["lalala.t3.session", JSON.stringify({ origin, expiresAt: Date.now() + 600_000 })],
  ["lalala.t3.thread", JSON.stringify({ origin, threadId: "brain" })],
]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem() {} };
globalThis.window = Object.assign(new EventTarget(), { clearTimeout, setTimeout });
globalThis.document = new EventTarget();

const tick = () => new Promise(setImmediate);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function brain(t, { turn = null, compacting = false } = {}) {
  const runs = new Map();
  const receipts = new Set();
  const log = { commands: [], steered: [], started: [] };
  const t3 = { ...log, runs, before: () => {}, after: () => {} };
  let receive = null;
  const event = (type, payload) => receive?.({ kind: "event", event: { type, payload } });
  t3.run = (id, status, messageId, more = {}) => {
    const known = runs.has(id);
    const run = { ...runs.get(id), id, status, userMessageId: messageId, ordinal: runs.get(id)?.ordinal ?? runs.size + 1, requestedAt: new Date().toISOString(), ...more };
    runs.set(id, run);
    event(known ? "run.updated" : "run.created", run);
  };
  const row = (messageId, text, runId) =>
    event("turn-item.updated", { id: `item-${messageId}`, threadId: "brain", type: "user_message", messageId, text, runId, status: "completed", startedAt: new Date().toISOString() });
  const active = () => [...runs.values()].findLast((r) => ["preparing", "starting", "running", "waiting"].includes(r.status));
  t3.queued = () => [...runs.values()].filter((r) => r.status === "queued").map((r) => r.userMessageId);
  t3.compactionStopped = false;
  const work = (command) => {
    if (receipts.has(command.commandId)) return;
    if (command.type === "message.dispatch") {
      receipts.add(command.commandId);
      if (command.threadId !== "brain") return;
      const now = active();
      const isCompact = now?.userMessageId === "compact";
      if (command.deliveryIntent === "auto" && now?.status === "running" && !isCompact) {
        t3.steered.push(command.messageId);
        row(command.messageId, command.text, now.id);
      } else if (now !== undefined) {
        event("message.updated", { id: command.messageId, role: "user", createdBy: "user", text: command.text, attachments: [], createdAt: new Date().toISOString() });
        t3.run(`run-${command.messageId}`, "queued", command.messageId, { queuePosition: runs.size + 1 });
      } else {
        t3.started.push(command.messageId);
        t3.run(`run-${command.messageId}`, "running", command.messageId);
        row(command.messageId, command.text, `run-${command.messageId}`);
      }
      return;
    }
    assert.equal(command.type, "queued-message.promote-to-steer");
    const mine = runs.get(command.queuedRunId);
    const target = runs.get(command.targetRunId);
    if (mine?.status !== "queued" || target?.status !== "running") throw new Error("cannot be steered.");
    receipts.add(command.commandId);
    if (target.userMessageId === "compact") t3.compactionStopped = true;
    t3.steered.push(mine.userMessageId);
    t3.run(mine.id, "cancelled", mine.userMessageId, { queuePosition: null });
    row(mine.userMessageId, mine.userMessageId, target.id);
  };
  const socket = T3Socket.prototype;
  t.mock.method(socket, "connect", async () => {});
  t.mock.getter(socket, "open", () => true);
  t.mock.method(socket, "stream", (method, { threadId }, chunk) => {
    if (method === "orchestration.subscribeThread" && threadId === "brain") {
      receive = chunk;
      chunk({ kind: "snapshot", projection: { thread: { id: "brain" }, runs: [], messages: [], providerThreads: [], providerTurns: [], visibleTurnItems: [] } });
    }
    return { done: new Promise(() => {}), stop() {} };
  });
  t.mock.method(socket, "request", async (method, command) => {
    if (method === "server.getConfig") return new Promise(() => {});
    assert.equal(method, "orchestration.dispatchCommand");
    t3.commands.push(command);
    await t3.before(command);
    work(command);
    await t3.after(command);
  });
  const harness = browserHarness();
  t.after(harness.events(() => {}));
  await tick();
  if (compacting) {
    t3.run("turn", "running", "compact");
    event("message.updated", { id: "compact", role: "user", createdBy: "user", text: "/compact", attachments: [], createdAt: new Date().toISOString() });
    row("compact", "/compact", "turn");
  } else if (turn !== null) t3.run("turn", turn, "now");
  const send = (id, spoken, commandId = `cmd-${id}`) =>
    harness.send({ commandId, threadId: "brain", message: { messageId: id, text: id, ...(spoken ? { spoken: true } : {}) } });
  return { t3, harness, say: (id, commandId) => send(id, true, commandId), type: (id) => send(id, false) };
}
const dispatched = (t3) => t3.commands.filter((c) => c.type === "message.dispatch").map((c) => c.messageId);

test("spoken words go into the running turn with the send itself, one command", async (t) => {
  const { t3, say } = await brain(t, { turn: "running" });
  await say("a");
  assert.deepEqual([t3.steered, t3.queued()], [["a"], []]);
  await sleep(250);
  assert.equal(t3.commands.length, 1, "nothing more to do");
  assert.equal(t3.commands[0].deliveryIntent, "auto");
  assert.ok(!("spoken" in t3.commands[0]), "T3 is sent no field it doesn't know");
});

test("typed words wait for the running turn, also around spoken ones, in their order", async (t) => {
  const { t3, say, type } = await brain(t, { turn: "running" });
  await type("one");
  await say("voice");
  await type("two");
  await sleep(250);
  assert.deepEqual([t3.steered, t3.queued()], [["voice"], ["one", "two"]]);
  for (const c of t3.commands.filter((c) => c.messageId !== "voice")) {
    assert.deepEqual([c.dispatchMode, c.deliveryIntent], [{ type: "queue_after_active" }, undefined]);
  }
});

test("words to an open worker thread stay queued there", async (t) => {
  const { t3, harness } = await brain(t, { turn: "running" });
  await harness.sendToThread("worker", "words", "w");
  await sleep(150);
  assert.deepEqual(t3.commands.map((c) => [c.threadId, c.dispatchMode, c.deliveryIntent]), [["worker", { type: "queue_after_active" }, undefined]]);
});

test("nothing running: spoken words start a turn, once", async (t) => {
  const { t3, say } = await brain(t);
  await say("a");
  await sleep(150);
  assert.deepEqual([t3.started, t3.steered, t3.commands.length], [["a"], [], 1]);
});

test("the turn was only just starting: T3 queues spoken words, they go in as soon as it runs, once", async (t) => {
  const { t3, say, type } = await brain(t, { turn: "starting" });
  await type("typed");
  await say("a");
  await sleep(250);
  assert.deepEqual([t3.steered, t3.queued()], [[], ["typed", "a"]]);
  t3.run("turn", "running", "now");
  await sleep(250);
  assert.deepEqual([t3.steered, t3.queued(), dispatched(t3)], [["a"], ["typed"], ["typed", "a"]]);
});

test("the send returns before the promote: nothing waits for it", async (t) => {
  const { t3, say } = await brain(t, { turn: "starting" });
  await Promise.race([say("a"), sleep(100).then(() => assert.fail("the send waited"))]);
  assert.deepEqual(t3.queued(), ["a"]);
  t3.run("turn", "running", "now");
  await sleep(200);
});

test("the link drops after T3 took them: sent again under the same id, in the turn once", async (t) => {
  const { t3, say } = await brain(t, { turn: "running" });
  t3.after = () => {
    t3.after = () => {};
    throw new Error(SOCKET_CLOSED);
  };
  await say("a");
  await sleep(150);
  assert.deepEqual([t3.steered, new Set(t3.commands.map((c) => c.commandId)).size], [["a"], 1]);
});

test("the outbox tries the same words again (a timeout, a reload): in the turn once", async (t) => {
  const { t3, say } = await brain(t, { turn: "running" });
  await say("a", "same");
  await say("a", "same");
  await sleep(150);
  assert.deepEqual([t3.steered, t3.queued()], [["a"], []]);
});

test("T3 refuses to put them in: they keep their place in the queue, nothing is lost or sent twice", async (t) => {
  const { t3, say } = await brain(t, { turn: "starting" });
  t3.before = (c) => {
    if (c.type === "queued-message.promote-to-steer") throw new Error("Provider session is not active.");
  };
  await say("a");
  t3.run("turn", "running", "now");
  await sleep(1_600);
  assert.deepEqual([t3.steered, t3.queued(), dispatched(t3)], [[], ["a"], ["a"]]);
  assert.equal(t3.commands.length, 4, "three tries, then it stops asking");
});

test("the turn ends while they wait: they start by themselves, once", async (t) => {
  const { t3, say } = await brain(t, { turn: "starting" });
  await say("a");
  t3.run("turn", "completed", "now");
  t3.run("run-a", "running", "a", { queuePosition: null });
  await sleep(200);
  assert.deepEqual([t3.steered, t3.commands.length], [[], 1]);
});

test("a compaction is never stopped by spoken words: they wait for its end", async (t) => {
  const { t3, say } = await brain(t, { compacting: true });
  await say("a");
  await sleep(500);
  assert.deepEqual([t3.compactionStopped, t3.steered, t3.queued(), t3.commands.length], [false, [], ["a"], 1]);
  t3.run("turn", "completed", "compact");
  t3.run("run-a", "running", "a", { queuePosition: null });
  await sleep(150);
  assert.equal(t3.commands.length, 1);
});

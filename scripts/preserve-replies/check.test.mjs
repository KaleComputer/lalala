// Exercise both send paths and the chat projection without connecting to a T3 server.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { supersededReply } from "../../src/voice/coalesce.ts";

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
const { T3Socket } = await import("../../src/voice/adapters/harness/t3.ts");
const { chatEntries } = await import("../../src/voice/v3/chatModel.ts");

const origin = "https://t3.example";
const storage = new Map([
  ["lalala.t3.session", JSON.stringify({ origin, expiresAt: Date.now() + 60_000 })],
  ["lalala.t3.thread", JSON.stringify({ origin, threadId: "brain" })],
]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null };
globalThis.window = Object.assign(new EventTarget(), { clearTimeout });
globalThis.document = new EventTarget();

for (const threadId of ["brain", "other"]) {
  test(threadId + ": rapid sends let a streaming table finish even when speech is superseded", async (t) => {
    const streams = new Map();
    // Model T3's steering-capable provider: auto redirects the active turn. Explicit
    // queueing starts an idle thread and leaves a running turn alone.
    let active = null;
    const queued = [];
    const socket = T3Socket.prototype;
    t.mock.method(socket, "connect", async () => {});
    t.mock.getter(socket, "open", () => true);
    t.mock.method(socket, "stream", (method, { threadId }, receive) => {
      if (method === "orchestration.subscribeThread") {
        streams.set(threadId, receive);
        receive({
          kind: "snapshot",
          projection: {
            thread: { id: threadId }, runs: [], messages: [], providerThreads: [],
            providerTurns: [], visibleTurnItems: [],
          },
        });
      }
      return { done: new Promise(() => {}), stop() {} };
    });
    t.mock.method(socket, "request", async (method, command) => {
      if (method === "server.getConfig") return new Promise(() => {});
      assert.equal(method, "orchestration.dispatchCommand");
      assert.equal(command.type, "message.dispatch");
      assert.equal(command.threadId, threadId);
      if (active && command.deliveryIntent === undefined && command.dispatchMode.type === "queue_after_active") {
        queued.push(command);
      } else {
        active = command;
      }
    });
    const harness = browserHarness();
    const rows = new Map();
    t.after(harness.events((event) => {
      if (threadId === "brain" && event.type === "row") rows.set(event.row.item.id, event.row);
    }));
    if (threadId !== "brain") {
      t.after(harness.watchThread(threadId, (view) => {
        for (const row of view.rows) rows.set(row.item.id, row);
      }));
    }
    await new Promise(setImmediate);
    const send = (id) => threadId === "brain"
      ? harness.send({ threadId, message: { messageId: id, text: id } })
      : harness.sendToThread(threadId, id, id);
    const update = (id, type, text, at, streaming = false) => streams.get(threadId)({
      kind: "event",
      event: { type: "turn-item.updated", payload: {
        id, threadId, type, text, startedAt: new Date(at).toISOString(), streaming,
      } },
    });
    const chat = () => chatEntries({
      rows: [...rows.values()], held: [], calls: [], lastSeenAt: null, now: Date.now(),
    }).filter((entry) => entry.kind === "assistant" || entry.kind === "user");

    await send("table");
    assert.equal(active.messageId, "table");
    const start = "| Name | Count |\n|---|---|\n| One | 1 |\n| Two |";
    const full = start + " 2 |\n| Three | 3 |";
    update("answer", "assistant_message", start, 1000, true);
    assert.equal(chat()[0].streaming, true);
    await Promise.all(["a", "b", "c"].map(send));
    assert.equal(active.messageId, "table");
    assert.deepEqual(queued.map((c) => c.messageId), ["a", "b", "c"]);
    for (const [i, c] of queued.entries()) {
      update(c.messageId, "user_message", c.text, 1100 + i);
    }
    assert.equal(supersededReply(1000, false, 1102), true);
    update("answer", "assistant_message", full, 1000);
    assert.deepEqual(chat().map((entry) => entry.text), [full, "a", "b", "c"]);
    assert.equal(chat()[0].streaming, false);
  });
}

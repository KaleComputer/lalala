// A socket to T3 that the browser still calls open but that carries nothing (a phone on mobile data,
// NetBird after a network switch, a tab iOS froze) is found and dropped, so the harness reconnects
// and held words go again without a reload (9 Dec: "Not sent yet" that never recovered).
// Run: node --experimental-strip-types --no-warnings --test scripts/dead-socket/check.test.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The app's imports leave off ".ts" (Vite resolves them); here a relative one without it gets it.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      return next(`${specifier}.ts`, context);
    }
  },
});
const { PING_EVERY_MS, PONG_TIMEOUT_MS, SOCKET_CLOSED, T3Socket } = await import(
  "../../src/voice/adapters/harness/t3.ts"
);
const { withTimeout } = await import("../../src/voice/voiceErrors.ts");

/** A WebSocket whose far end answers (Pong, an Exit per Request) until `dead` is set; then silence, and no close event. */
class FakeSocket extends EventTarget {
  static OPEN = 1;
  static last = null;
  readyState = 0;
  dead = false;
  sent = [];
  constructor() {
    super();
    FakeSocket.last = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }
  send(raw) {
    const message = JSON.parse(raw);
    this.sent.push(message);
    if (this.dead) return;
    const reply =
      message._tag === "Ping"
        ? { _tag: "Pong" }
        : message._tag === "Request"
          ? { _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value: "ok" } }
          : null;
    if (reply) queueMicrotask(() => this.#receive(reply));
  }
  #receive(message) {
    const event = new Event("message");
    event.data = JSON.stringify(message);
    this.dispatchEvent(event);
  }
  // A dead link's close never completes: no close event comes.
  close() {
    this.readyState = 2;
  }
}

const session = { origin: "https://t3.example", accessToken: "token", expiresAt: Date.now() + 3_600_000 };

async function openSocket() {
  globalThis.WebSocket = FakeSocket;
  globalThis.fetch = async () => new Response(JSON.stringify({ ticket: "t" }), { status: 200 });
  const socket = new T3Socket(session);
  let closed = 0;
  socket.onClose = () => void (closed += 1);
  await socket.connect();
  return { socket, ws: FakeSocket.last, closed: () => closed };
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => queueMicrotask(resolve));
};

test("a live socket answers pings and stays open", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const { socket, closed } = await openSocket();
  for (let i = 0; i < 5; i += 1) {
    t.mock.timers.tick(PING_EVERY_MS);
    await settle();
  }
  assert.equal(socket.open, true);
  assert.equal(closed(), 0);
  assert.equal(await socket.request("server.getConfig", {}), "ok");
  socket.close();
});

test("a socket that goes silent is dropped by its own pings, and a waiting request fails so it can go again", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const { socket, ws, closed } = await openSocket();
  ws.dead = true;
  // A send into the dead socket: before, this never settled.
  const send = socket.request("orchestration.dispatchCommand", {});
  // First tick pings; the next one finds it unanswered.
  t.mock.timers.tick(PING_EVERY_MS);
  await settle();
  assert.equal(socket.open, true);
  t.mock.timers.tick(PING_EVERY_MS);
  await settle();
  assert.equal(socket.open, false);
  assert.equal(closed(), 1, "onClose runs once, so the harness reconnects");
  await assert.rejects(send, new RegExp(SOCKET_CLOSED));
});

test("back from a frozen tab, the first tick asks again before judging", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const { socket, ws, closed } = await openSocket();
  t.mock.timers.tick(PING_EVERY_MS);
  await settle();
  ws.dead = true;
  t.mock.timers.tick(PING_EVERY_MS); // unanswered ping out
  ws.dead = false;
  // iOS stopped timers for a minute: the clock jumps, then a tick.
  t.mock.timers.setTime(Date.now() + 60_000);
  t.mock.timers.tick(PING_EVERY_MS);
  await settle();
  assert.equal(closed(), 0, "a socket that answers again after a freeze is kept");
  assert.equal(socket.open, true);
  socket.close();
});

test("alive() pings now: true on a live socket, false and dropped on a silent one", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const live = await openSocket();
  const yes = live.socket.alive();
  await settle();
  assert.equal(await yes, true);
  live.socket.close();

  const silent = await openSocket();
  silent.ws.dead = true;
  const no = silent.socket.alive();
  t.mock.timers.tick(PONG_TIMEOUT_MS);
  assert.equal(await no, false);
  assert.equal(silent.socket.open, false);
  assert.equal(silent.closed(), 1);
});

test("withTimeout ends a send that never settles, and passes a real answer through", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const never = withTimeout(new Promise(() => {}), 8_000);
  t.mock.timers.tick(8_000);
  assert.equal(await never, "timeout");
  assert.equal(await withTimeout(Promise.resolve("sent"), 8_000), "sent");
  await assert.rejects(withTimeout(Promise.reject(new Error("no")), 8_000), /no/);
});

// The computer's speech service (scripts/speech.sh) is ~2 GB of models per server, so none may be left
// behind: a start never loads a second one on a port, and on any port but the shared 5797 (test and
// worktree lalalas) the server stops with the process that started it, kill -9 included. 7 Dec: about
// 70 orphans from test runs, each on its own port, took Tim's Mac to 86 GB of swap.
// Runs speech.sh for real against a fake server (a tiny node HTTP server standing in for the venv's
// python), in a temp LALALA_SPEECH_HOME on a free port: nothing loads, nothing plays.
// Run: node --test scripts/speech-lifecycle/check.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { after, test } from "node:test";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SCRIPT = NodePath.join(root, "scripts/speech.sh");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// speech.sh runs the server only on an Apple Silicon Mac with uv; elsewhere there is nothing to leak.
const hasUv = (() => {
  try {
    execFileSync("bash", ["-lc", "command -v uv"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const skip = process.platform !== "darwin" || process.arch !== "arm64" || !hasUv ? "needs an Apple Silicon Mac with uv" : false;

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-speech-test-"));
const mark = NodePath.join(home, "servers");
// A venv speech.sh takes as ready (same requirements stamp), whose python is the fake server: it notes
// its pid, then answers /health as ready after 1.5 s (a load still going on, as with the real models).
NodeFS.mkdirSync(NodePath.join(home, "venv/bin"), { recursive: true });
NodeFS.copyFileSync(NodePath.join(root, "scripts/speech/requirements.txt"), NodePath.join(home, "venv/.lalala-requirements"));
NodeFS.writeFileSync(
  NodePath.join(home, "fake-server.cjs"),
  `require("fs").appendFileSync(${JSON.stringify(mark)}, process.pid + "\\n");
setTimeout(() => require("http").createServer((q, r) => r.end('{"state":"ready"}')).listen(Number(process.env.LALALA_LOCAL_PORT), "127.0.0.1"), 1500);
`,
);
NodeFS.writeFileSync(
  NodePath.join(home, "venv/bin/python"),
  `#!/bin/bash\nexec "${process.execPath}" "${NodePath.join(home, "fake-server.cjs")}" "$@"\n`,
  { mode: 0o755 },
);

const owners = [];
after(() => {
  for (const owner of owners) owner.kill("SIGKILL");
  for (const pid of servers()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  NodeFS.rmSync(home, { recursive: true, force: true });
});

async function freePort() {
  for (let port = 6100 + Math.floor(Math.random() * 400); ; port += 1) {
    const ok = await new Promise((resolve) => {
      const probe = NodeNet.createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
    });
    if (ok) return port;
  }
}
const servers = () => (NodeFS.existsSync(mark) ? NodeFS.readFileSync(mark, "utf8").split("\n").filter(Boolean).map(Number) : []);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const ready = async (port) => {
  try {
    return (await (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) })).text()).includes('"ready"');
  } catch {
    return false;
  }
};
async function until(what, check, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await check()) return;
  assert.fail(`timed out waiting for ${what}`);
}
/** A lalala stand-in that started the service. */
function owner() {
  const child = spawn("sleep", ["120"], { stdio: "ignore" });
  owners.push(child);
  return child;
}
const speech = (command, port, ownerPid) =>
  execFileSync("bash", [SCRIPT, command], {
    env: { ...process.env, LALALA_LOCAL_PORT: String(port), LALALA_SPEECH_HOME: home, LALALA_SPEECH_OWNER: String(ownerPid ?? "") },
    encoding: "utf8",
  });
const pidFile = (port) => NodePath.join(home, `speech-${port}.pid`);

test("a start while one is loading or running never loads a second server", { skip }, async () => {
  const port = await freePort();
  const lalala = owner();
  const before = servers().length;
  speech("start", port, lalala.pid);
  speech("start", port, lalala.pid); // still loading
  await until("the server to answer", () => ready(port));
  speech("start", port, lalala.pid); // answering
  await sleep(300);
  assert.equal(servers().length - before, 1);
  speech("stop", port);
  await until("stop", () => !alive(servers().at(-1)));
  assert.equal(NodeFS.existsSync(pidFile(port)), false);
});

test("off the shared port, the server stops once its lalala is killed (kill -9 too)", { skip }, async () => {
  const port = await freePort();
  const lalala = owner();
  speech("start", port, lalala.pid);
  await until("the server to answer", () => ready(port));
  const server = servers().at(-1);
  lalala.kill("SIGKILL");
  await until("the orphan to stop", () => !alive(server));
  assert.equal(await ready(port), false);
  // speech.sh sees the server gone up to 0.1 s later (more on a busy Mac), then drops its PID file.
  await until("its PID file to go", () => !NodeFS.existsSync(pidFile(port)));
});

test("a stale PID file naming some other process neither blocks a start nor gets that process killed", { skip }, async () => {
  const port = await freePort();
  const lalala = owner();
  const other = owner(); // a live process that isn't a speech server
  NodeFS.writeFileSync(pidFile(port), String(other.pid));
  speech("stop", port);
  assert.ok(alive(other.pid), "speech.sh stop killed a process that wasn't its server");
  NodeFS.writeFileSync(pidFile(port), String(other.pid));
  speech("start", port, lalala.pid);
  await until("the server to answer", () => ready(port));
  speech("stop", port);
  await until("stop", () => !alive(servers().at(-1)));
  assert.ok(alive(other.pid));
});

test("its lalala alive, the server stays until speech.sh stop", { skip }, async () => {
  const port = await freePort();
  const lalala = owner();
  speech("start", port, lalala.pid);
  await until("the server to answer", () => ready(port));
  await sleep(2500); // past a watchdog round
  const server = servers().at(-1);
  assert.ok(alive(server));
  speech("stop", port);
  await until("stop", () => !alive(server));
});

test("test and worktree lalalas stop their own speech service on exit", () => {
  const lib = NodeFS.readFileSync(NodePath.join(root, "scripts/v3/lib.mjs"), "utf8");
  assert.match(lib, /stop: \(\) => \{[^}]*scripts\/speech\.sh"\), "stop"\]/s, "scripts/v3/lib.mjs stop() runs speech.sh stop");
  const voice = NodeFS.readFileSync(NodePath.join(root, "vite/voice.ts"), "utf8");
  assert.match(voice, /LALALA_SPEECH_OWNER: String\(process\.pid\)/, "vite/voice.ts names itself the owner");
  assert.match(voice, /process\.once\("exit", stopOwnSpeech\)/, "vite/voice.ts stops its own on exit");
});

// Several pictures in one reply reach Telegram as one album, in the reply's order, and none gets lost
// (31 Dec: A and B of one reply went out side by side, B first, one failed and nobody sent it again).
// The command here is a real child process that posts to a fake Telegram on this machine.
import assert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { albumCommand, albums, createMediaSend } from "../../vite/mediaSend.mjs";

const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-album-"));
const got = [];
let refuse = () => false;
let server;
let command;
let album;

const file = (name) => NodePath.join(dir, name);
const t = (ms) => new Date(ms).toISOString();
const asked = { item: { id: "u", type: "user_message", channel: "telegram", parentItemId: null, startedAt: t(1_000), updatedAt: t(1_000) } };
const reply = (id, names, at = 2_000) => ({
  item: {
    id,
    type: "assistant_message",
    parentItemId: null,
    streaming: false,
    text: `Here. ${names.map((name) => `![${name}, shown](${file(`${name}.png`)})`).join(" ")}`,
    startedAt: t(at),
    updatedAt: t(at + 1),
  },
});
const shown = (names) => names.map((name) => [`${name}.png`, `${name}, shown`]);
const many = (count) => Array.from({ length: count }, (_, i) => `p${i + 1}`);

before(async () => {
  server = NodeHttp.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const post = { method: req.url.slice(1), pictures: JSON.parse(body) };
      const no = refuse(post);
      got.push({ ...post, ok: !no });
      // A slow answer to the first picture: sent side by side, the next one would overtake it.
      setTimeout(() => res.writeHead(no ? 429 : 200).end(), got.length === 1 ? 150 : 0);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const script = file("send.mjs");
  NodeFS.writeFileSync(
    script,
    `import { existsSync } from "node:fs";
import { basename } from "node:path";
const [method, ...rest] = process.argv.slice(2);
const pictures = [];
for (let i = 0; i < rest.length; i += 2) {
  if (!existsSync(rest[i])) { console.error("no such picture"); process.exit(2); }
  pictures.push([basename(rest[i]), rest[i + 1]]);
}
const res = await fetch("http://127.0.0.1:${server.address().port}/" + method, { method: "POST", body: JSON.stringify(pictures) });
if (!res.ok) { console.error("Too Many Requests"); process.exit(1); }
`,
  );
  command = [process.execPath, script, "sendPhoto"];
  album = [process.execPath, script, "sendMediaGroup"];
  for (const name of ["A", "B", "C", ...many(23)]) NodeFS.writeFileSync(file(`${name}.png`), "png");
});
beforeEach(() => {
  got.length = 0;
  refuse = () => false;
});
after(() => {
  server.close();
  NodeFS.rmSync(dir, { recursive: true, force: true });
});

const warnings = [];
const sender = (options = {}) => {
  warnings.length = 0;
  return createMediaSend({ command, album, workspaceRoot: dir, startedAt: 0, retryMs: 10, warn: (line) => warnings.push(line), ...options });
};
/** Waits until Telegram got `count` posts, then a little longer for one too many. */
async function posts(count) {
  const until = Date.now() + 15_000;
  while (got.length < count && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise((resolve) => setTimeout(resolve, 200));
  return got.map(({ method, pictures }) => [method, pictures]);
}

test("two pictures in one reply are one album, A before B, each with its caption, once", async () => {
  const media = sender();
  media.take([asked, reply("r", ["A", "B"])]);
  media.take([asked, reply("r", ["A", "B"])]);
  assert.deepEqual(await posts(1), [["sendMediaGroup", shown(["A", "B"])]]);
});

test("one picture stays a single photo", async () => {
  sender().take([asked, reply("r", ["A"])]);
  assert.deepEqual(await posts(1), [["sendPhoto", shown(["A"])]]);
});

test("more than ten are split in order, none alone and none lost", async () => {
  assert.deepEqual([2, 10, 11, 12, 20, 21, 23].map((n) => albums(many(n)).map((group) => group.length)), [
    [2], [10], [9, 2], [10, 2], [10, 10], [10, 9, 2], [10, 10, 3],
  ]);
  sender().take([asked, reply("r", many(23))]);
  const sent = await posts(3);
  assert.deepEqual(sent.map(([method, pictures]) => [method, pictures.length]), [["sendMediaGroup", 10], ["sendMediaGroup", 10], ["sendMediaGroup", 3]]);
  assert.deepEqual(sent.flatMap(([, pictures]) => pictures), shown(many(23)));
});

test("an album Telegram refuses goes picture by picture, and a refused picture is tried again", async () => {
  let refusedB = false;
  refuse = ({ method, pictures }) => {
    if (method === "sendMediaGroup") return true;
    if (pictures[0][0] !== "B.png" || refusedB) return false;
    return (refusedB = true);
  };
  sender().take([asked, reply("r", ["A", "B", "C"])]);
  await posts(5);
  assert.deepEqual(got.filter(({ ok }) => ok).map(({ pictures }) => pictures[0]), shown(["A", "B", "C"]));
  assert.equal(got.length, 5);
  assert.match(warnings.join("\n"), /failed for A\.png, B\.png, C\.png \(1: Too Many Requests\), sending them one by one/);
});

test("a missing file doesn't sink the album, and the log names it", async () => {
  sender().take([asked, reply("r", ["A", "gone", "B"])]);
  assert.deepEqual(await posts(1), [["sendMediaGroup", shown(["A", "B"])]]);
  const until = Date.now() + 5_000;
  while (warnings.length < 2 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(warnings.at(-1), /gone\.png \(2: no such picture\), given up/);
});

test("without an album command they go one by one, in order; the next reply waits its turn", async () => {
  sender({ album: null }).take([asked, reply("r1", ["A", "B"]), reply("r2", ["C"], 3_000)]);
  assert.deepEqual(await posts(3), ["A", "B", "C"].map((name) => ["sendPhoto", shown([name])]));
  assert.equal(albumCommand(""), null);
  assert.deepEqual(albumCommand("/opt/bin/send-me --album"), ["/opt/bin/send-me", "--album"]);
});

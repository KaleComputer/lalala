// An edit reaches the page when the system never reports it, once, and in about a second
// (vite/fileChanges.mjs). A real Vite server whose watcher ignores every file, so it never reports one.
import assert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { after, test } from "node:test";
import { createServer } from "vite";

import { fileChangesPlugin } from "../../vite/fileChanges.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const open = [];
after(async () => {
  for (const { server, dir } of open) {
    await server.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

async function page({ plugin = true, every = 100, settle = 300 } = {}) {
  const dir = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-file-changes-")));
  const card = NodePath.join(dir, "card.js");
  NodeFS.writeFileSync(card, "export const text = 'old';\nimport.meta.hot.accept();\n");
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, ws: false, hmr: false, watch: { ignored: () => true } },
    plugins: plugin ? [fileChangesPlugin({ every })] : [],
  });
  open.push({ server, dir });
  const heard = [];
  server.watcher.on("change", (file) => heard.push(file));
  const served = async () => (await server.environments.client.transformRequest("/card.js")).code;
  assert.match(await served(), /old/);
  await wait(settle);
  return { dir, card, server, heard, served };
}

test("without it, an edit nobody reports stays unseen", async () => {
  const { card, served, heard } = await page({ plugin: false });
  NodeFS.writeFileSync(card, "export const text = 'new';\n");
  await wait(600);
  assert.equal(heard.length, 0);
  assert.match(await served(), /old/);
});

test("with it, the edit is served, and passed on once", async () => {
  const { card, served, heard } = await page();
  assert.equal(heard.length, 0, "a file that did not change is not passed on");
  NodeFS.writeFileSync(card, "export const text = 'new';\n");
  await wait(600);
  assert.deepEqual(heard, [card]);
  assert.match(await served(), /new/);
});

test("the late report of the same edit is dropped, the next edit is not", async () => {
  const { card, server, heard } = await page();
  NodeFS.writeFileSync(card, "export const text = 'new';\n");
  await wait(600);
  server.watcher.emit("change", card);
  assert.equal(heard.length, 1);
  NodeFS.writeFileSync(card, "export const text = 'newer';\n");
  server.watcher.emit("change", card);
  await wait(400);
  assert.equal(heard.length, 2, "reported in time: passed on by the watcher, not a second time here");
});

test("a file replaced by another one (how editors save) counts", async () => {
  const { card, served, heard } = await page();
  NodeFS.writeFileSync(`${card}.tmp`, "export const text = 'swapped';\n");
  NodeFS.renameSync(`${card}.tmp`, card);
  await wait(600);
  assert.equal(heard.length, 1);
  assert.match(await served(), /swapped/);
});

test("an edit right after the page loaded the file, before the first look, counts", async () => {
  const { card, served, heard } = await page({ every: 300, settle: 0 });
  NodeFS.writeFileSync(card, "export const text = 'new';\n");
  await wait(900);
  assert.deepEqual(heard, [card]);
  assert.match(await served(), /new/);
});

test("a file put in place with its old time (cp -p, mv) counts", async () => {
  const { card, served, heard } = await page();
  const time = new Date("2026-01-01T00:00:00Z");
  NodeFS.utimesSync(card, time, time);
  await wait(400);
  heard.length = 0;
  const same = NodeFS.readFileSync(card, "utf8").replace("old", "new");
  NodeFS.writeFileSync(`${card}.tmp`, same);
  NodeFS.utimesSync(`${card}.tmp`, time, time);
  NodeFS.renameSync(`${card}.tmp`, card);
  await wait(600);
  assert.equal(heard.length, 1);
  assert.match(await served(), /new/);
});

test("a report about a path that can't be read is passed on and breaks nothing", async () => {
  const { dir, card, server, heard } = await page();
  const loop = NodePath.join(dir, "loop.js");
  NodeFS.symlinkSync(loop, loop);
  assert.doesNotThrow(() => server.watcher.emit("change", loop));
  assert.deepEqual(heard, [loop]);
  NodeFS.writeFileSync(card, "export const text = 'new';\n");
  await wait(600);
  assert.deepEqual(heard, [loop, card]);
});

test("a listener that throws doesn't end the looking", async () => {
  const { card, server, heard } = await page();
  server.watcher.once("change", () => {
    throw new Error("a listener's own fault");
  });
  NodeFS.writeFileSync(card, "export const text = 'new';\n");
  await wait(400);
  NodeFS.writeFileSync(card, "export const text = 'newer';\n");
  await wait(400);
  assert.equal(heard.length, 2);
});

test("after a restart an edit is passed on once, after a close not at all", async () => {
  const { card, server, served, heard: before } = await page();
  await server.restart();
  const heard = [];
  server.watcher.on("change", (file) => heard.push(file));
  assert.match(await served(), /old/);
  await wait(300);
  NodeFS.writeFileSync(card, "export const text = 'new';\n");
  await wait(600);
  assert.deepEqual(heard, [card]);
  assert.equal(before.length, 0);
  assert.match(await served(), /new/);
  const { watcher } = server;
  await server.close();
  const late = [];
  watcher.on("change", (file) => late.push(file));
  NodeFS.writeFileSync(card, "export const text = 'newer';\n");
  await wait(400);
  assert.equal(late.length, 0);
});

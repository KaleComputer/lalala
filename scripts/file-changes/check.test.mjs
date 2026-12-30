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

async function page({ plugin = true } = {}) {
  const dir = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-file-changes-")));
  const card = NodePath.join(dir, "card.js");
  NodeFS.writeFileSync(card, "export const text = 'old';\nimport.meta.hot.accept();\n");
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, ws: false, hmr: false, watch: { ignored: () => true } },
    plugins: plugin ? [fileChangesPlugin({ every: 100 })] : [],
  });
  open.push({ server, dir });
  const heard = [];
  server.watcher.on("change", (file) => heard.push(file));
  const served = async () => (await server.environments.client.transformRequest("/card.js")).code;
  assert.match(await served(), /old/);
  await wait(300);
  return { card, server, heard, served };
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

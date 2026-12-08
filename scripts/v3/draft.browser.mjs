// lalala v3: the composer's unsent draft is never lost. Words, a picture and a file stay through a
// switch to Canvas and Agents and back, a call starting and ending, a reload, and a crashed tab;
// pictures come back as thumbnails and files upload again; only a successful send clears it, on disk
// too. Typing stays as fast with the draft being saved (key to next frame at phone size).
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome with a fake mic; T3's
// upload is answered in the page's network (no T3 behind it).
// Run: node scripts/v3/draft.browser.mjs
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const WORDS = "half a thought about the pricing page, keep the middle plan";
const MORE = " and the footer";
const FIELD = `document.querySelector("[data-v3-composer] textarea")`;

const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-v3-draft-"));
const picture = NodePath.join(tmp, "pic.png");
NodeFS.writeFileSync(
  picture,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAHUlEQVR4nGP4z8DwnxLMMGrAqAGjBowaMGoAkhkAWRL/Ae0Vg2kAAAAASUVORK5CYII=",
    "base64",
  ),
);
const notes = NodePath.join(tmp, "notes.txt");
NodeFS.writeFileSync(notes, "draft notes\n".repeat(20));

const server = await startServer(root);
const chrome = await launchChrome({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const exceptions = [];
chrome.on("Runtime.exceptionThrown", (params) =>
  exceptions.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text),
);

// The tab's harness uploads to T3 (none here): a stand-in (the fixture installs it with the
// adapters on every load, before a restored file uploads again) that counts them and hands back an id.
const HARNESS_STUB = `globalThis.__testHarness = {
  upload: () => {
    const n = Number(sessionStorage.getItem("test:uploads") ?? 0) + 1;
    sessionStorage.setItem("test:uploads", String(n));
    return { done: Promise.resolve({ attachmentId: "pending-test-" + n }), abort() {} };
  },
};`;
let uploads = 0;
const countUploads = async () => (uploads = Number(await chrome.page(`sessionStorage.getItem("test:uploads") ?? 0`)));

const draft = () =>
  chrome.page(`(() => {
    const f = ${FIELD};
    return {
      text: f?.value ?? null,
      filled: document.querySelector("[data-v3-composer]")?.hasAttribute("data-filled") ?? false,
      send: !document.querySelector("[data-v3-composer] .v3-send")?.disabled,
      images: [...document.querySelectorAll("[data-v3-attachment='image'] img")].filter((img) => img.complete && img.naturalWidth > 0).length,
      files: [...document.querySelectorAll("[data-v3-attachment='file']")].map((el) => ({ name: el.textContent.trim(), uploading: !!el.querySelector(".v3-att-progress"), failed: el.hasAttribute("data-failed") })),
    };
  })()`);
const whole = (d, text) =>
  d.text === text && d.filled && d.send && d.images === 1 && d.files.length === 1 && d.files[0].name === "notes.txt" && !d.files[0].failed;
const show = (d) => JSON.stringify({ ...d, text: d.text?.slice(0, 24) });
const onChat = () => chrome.until(`!!${FIELD} && !document.getElementById("lala-boot")`, "the chat");
const settled = () =>
  chrome.until(
    `document.querySelectorAll("[data-v3-attachment='image'] img").length === 1 && [...document.querySelectorAll("[data-v3-attachment='file']")].length === 1 && !document.querySelector(".v3-att-progress")`,
    "the restored picture and file",
  );
const tab = async (name) => {
  await chrome.click(`[data-v3-tab='${name}']`);
  await chrome.until(`document.querySelector("[data-v3-tab='${name}']").hasAttribute("data-on")`, `the ${name} tab`);
};

try {
  await chrome.size(393, 852, true);
  await chrome.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  await chrome.cdp("Network.enable");
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: HARNESS_STUB });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  await chrome.navigate(server.url);
  await onChat();
  await chrome.page(seedSource({ turns: 20 }));

  // ── typing stays fast while the draft is kept ──
  await chrome.page(`${FIELD}.focus()`);
  await chrome.page(`(() => {
    window.__keyLag = [];
    addEventListener("keydown", () => { const t = performance.now(); requestAnimationFrame(() => setTimeout(() => window.__keyLag.push(performance.now() - t), 0)); }, true);
  })()`);
  for (const ch of WORDS) {
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch });
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
    // One key per frame, as a person types: its frame is done before the next key.
    await chrome.page(`new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))`);
  }
  const lag = (await chrome.page(`window.__keyLag`)).sort((a, b) => a - b);
  const p50 = lag[Math.floor(lag.length / 2)];
  const p95 = lag[Math.floor(lag.length * 0.95)];
  check(
    lag.length >= WORDS.length - 2 && p95 < 25,
    `key to next frame stays one frame (${lag.length} keys, p50 ${p50?.toFixed(1)} ms, p95 ${p95?.toFixed(1)} ms)`,
  );
  check((await chrome.page(`${FIELD}.value`)) === WORDS, "the typed words are in the field");

  // ── a picture and a file ──
  const { root: doc } = await chrome.cdp("DOM.getDocument", { depth: 1 });
  const { nodeId } = await chrome.cdp("DOM.querySelector", { nodeId: doc.nodeId, selector: "[data-v3-composer] input[type=file]" });
  await chrome.cdp("DOM.setFileInputFiles", { nodeId, files: [picture, notes] });
  await settled();
  await countUploads();
  check(uploads === 1, `the file uploads once (${uploads})`);
  // The words get only the added picture's and file's names, where the cursor was (the end).
  const NAMED = await chrome.page(`${FIELD}.value`);
  check(/^half a thought about the pricing page, keep the middle plan \[image: [^\]]+\] \[file: notes\.txt\] $/.test(NAMED), `the words get the picture's and file's names at the cursor (${NAMED})`);
  await sleep(400);
  const saved = await chrome.page(`localStorage.getItem("lalala:v3:draft:text")`);
  check(saved === NAMED, "the words are on disk shortly after typing");

  // ── tab switches ──
  for (const name of ["canvas", "agents"]) {
    await tab(name);
    check(!(await chrome.page(`!!${FIELD}`)), `Chat (and its composer) is gone on ${name}`);
    await tab("chat");
    await settled();
    const d = await draft();
    check(whole(d, NAMED), `back from ${name}: words, picture and file are all there (${show(d)})`);
  }
  await countUploads();
  check(uploads === 1, `a tab switch never uploads the file again (${uploads})`);

  // ── a call starts and ends ──
  await chrome.click("[data-v3-call]");
  await chrome.until(`!!document.querySelector("[data-v3-call-end]")`, "the call screen", 60_000);
  await sleep(500);
  await chrome.click("[data-v3-call-end]");
  await chrome.until(`!document.querySelector("[data-v3-incall]") && !document.querySelector("[data-v3-call]").hasAttribute("data-live")`, "the call to end", 30_000);
  if (!(await chrome.page(`!!${FIELD}`))) await tab("chat");
  await settled();
  {
    const d = await draft();
    check(whole(d, NAMED), `after a call: words, picture and file are all there (${show(d)})`);
  }

  // ── reload ──
  await chrome.navigate(server.url);
  await onChat();
  await settled();
  {
    const d = await draft();
    check(whole(d, NAMED), `after a reload: words, picture (shown) and file (uploaded again) are back (${show(d)})`);
  }
  await countUploads();
  check(uploads === 2, `the restored file uploads again for a fresh T3 attachment (${uploads})`);

  // ── crash: no pagehide, only the timed save ──
  await chrome.page(`${FIELD}.focus(); ${FIELD}.setSelectionRange(${FIELD}.value.length, ${FIELD}.value.length)`);
  await chrome.cdp("Input.insertText", { text: MORE });
  await sleep(600);
  // Page.crash never answers (the renderer is gone).
  await Promise.race([chrome.cdp("Page.crash").catch(() => {}), sleep(1500)]);
  check(await Promise.race([chrome.page("1").then(() => false, () => true), sleep(1500).then(() => true)]), "the tab crashed");
  // A crashed page's domains are gone: open it again and turn them back on.
  await Promise.race([chrome.cdp("Page.navigate", { url: server.url }).catch(() => {}), sleep(5000)]);
  await Promise.race([Promise.all([chrome.cdp("Page.enable"), chrome.cdp("Runtime.enable")]).catch(() => {}), sleep(5000)]);
  await onChat();
  await settled();
  {
    const d = await draft();
    check(whole(d, NAMED + MORE), `after a crashed tab: the words typed just before, picture and file are back (${show(d)})`);
  }

  // ── remove one, then send: the draft is gone, also after a reload ──
  await chrome.click("[data-v3-attachment='file'] .v3-att-x");
  await chrome.until(`!document.querySelector("[data-v3-attachment='file']")`, "the removed file");
  await sleep(200);
  await chrome.navigate(server.url);
  await onChat();
  await chrome.until(`document.querySelectorAll("[data-v3-attachment='image'] img").length === 1`, "the picture");
  await sleep(500);
  {
    const d = await draft();
    check(d.files.length === 0 && d.images === 1, `a removed file stays removed after a reload (${show(d)})`);
  }
  await chrome.click("[data-v3-composer] .v3-send");
  await chrome.until(`[...document.querySelectorAll("[data-v3-message='user'][data-pending]")].some((m) => m.textContent.includes("keep the middle plan"))`, "the sent words in the chat");
  const after = await chrome.page(`new Promise((resolve) => {
    const open = indexedDB.open("lalala-v3-draft");
    open.onsuccess = () => {
      const req = open.result.transaction("items").objectStore("items").count();
      req.onsuccess = () => { resolve({ stored: req.result, words: localStorage.getItem("lalala:v3:draft:text"), field: ${FIELD}.value }); open.result.close(); };
    };
    open.onerror = () => resolve(null);
  })`);
  check(after && after.stored === 0 && after.words === null && after.field === "", `a send clears the draft here and on disk (${JSON.stringify(after)})`);
  await chrome.navigate(server.url);
  await onChat();
  await sleep(800);
  {
    const d = await draft();
    check(d.text === "" && !d.filled && d.images === 0 && d.files.length === 0, `after the send, a reload shows an empty composer (${show(d)})`);
  }
  check(exceptions.length === 0, `no page errors${exceptions.length ? ` (${exceptions.slice(0, 3).join(" | ")})` : ""}`);
} catch (error) {
  failures.push(String(error?.stack ?? error));
  console.log(`  FAIL ${error?.stack ?? error}`);
} finally {
  await chrome.close();
  server.stop();
  NodeFS.rmSync(tmp, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nok: the draft holds");

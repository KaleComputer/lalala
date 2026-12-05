// lalala v3's small-browser budgets, measured: the Chat shell's script (an app build, gzipped), the
// warm time until the composer takes typing at phone size (393 × 852), Chat's JS heap at rest, no
// Canvas, Settings or speech module on Chat's first load, the Canvas tab freeing its card layers
// when left, and none of look.md's forbidden effects in v3's CSS.
// Starts its own lalala (temp cards and state, its own port) and a headless, muted Chrome.
// Run: node scripts/v3/perf.browser.mjs             (checks the budgets, exits 1 on a miss)
//      node scripts/v3/perf.browser.mjs --baseline  (records today's numbers, checks nothing)
// Numbers go to $LALALA_V3_PERF (default /tmp/lalala-v3-perf.json), under "baseline" or "v3".
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { NOT_ON_CHAT, forbiddenCss, launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const baseline = process.argv.includes("--baseline");
const OUT = process.env.LALALA_V3_PERF ?? "/tmp/lalala-v3-perf.json";
const BUDGET = { chatJsGzipKb: 120, typeableMs: 1000, heapMb: 80 };

/** The app's build: what Chat loads before anything is tapped, gzipped, and what it is made of. */
async function bundle() {
  const { build } = await import("vite");
  // A build sets NODE_ENV and friends; the test server after it must start as the app does.
  const env = { ...process.env };
  const outDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-v3-build-"));
  const cards = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-v3-cards-"));
  process.env.LALALA_CARDS_DIR = cards;
  process.env.LALALA_STATE_DIR = NodePath.join(cards, "state");
  const chunks = new Map();
  try {
    await build({
      root,
      configFile: NodePath.join(root, "vite.config.mjs"),
      logLevel: "silent",
      build: { outDir, emptyOutDir: true, write: false },
      plugins: [
        {
          name: "v3-chunks",
          generateBundle(_, output) {
            for (const chunk of Object.values(output)) {
              if (chunk.type !== "chunk") continue;
              chunks.set(chunk.fileName, {
                code: chunk.code,
                imports: chunk.imports,
                facade: chunk.facadeModuleId ?? null,
                isEntry: chunk.isEntry,
                modules: chunk.moduleIds ?? Object.keys(chunk.modules ?? {}),
              });
            }
          },
        },
      ],
    });
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    NodeFS.rmSync(outDir, { recursive: true, force: true });
    NodeFS.rmSync(cards, { recursive: true, force: true });
  }
  const byFacade = (suffix) => [...chunks].find(([, chunk]) => chunk.facade?.endsWith(suffix))?.[0];
  // The page's entry, then the app's host it imports (src/main.tsx picks the host at run time).
  const starts = [byFacade("/src/main.tsx"), byFacade("/src/app/main.tsx")].filter(Boolean);
  const initial = new Set();
  const walk = (name) => {
    if (initial.has(name) || !chunks.has(name)) return;
    initial.add(name);
    for (const next of chunks.get(name).imports) walk(next);
  };
  for (const start of starts) walk(start);
  const files = [...initial].map((name) => {
    const chunk = chunks.get(name);
    return {
      file: name,
      kb: +(Buffer.byteLength(chunk.code) / 1024).toFixed(1),
      gzipKb: +(NodeZlib.gzipSync(chunk.code, { level: 9 }).length / 1024).toFixed(1),
    };
  });
  const modules = [...initial].flatMap((name) => chunks.get(name).modules.map((id) => id.replace(root, "")));
  const forbidden = modules.filter((id) => NOT_ON_CHAT.some((pattern) => pattern.test(id)));
  return {
    initialJsGzipKb: +files.reduce((sum, file) => sum + file.gzipKb, 0).toFixed(1),
    initialJsKb: +files.reduce((sum, file) => sum + file.kb, 0).toFixed(1),
    files,
    initialModules: modules.length,
    canvasSpeechSettingsModulesInInitial: forbidden,
  };
}

/** The page, at phone size: warm time to a typeable first screen, its heap at rest, what it loaded. */
async function browser(url) {
  const chrome = await launchChrome();
  try {
    await chrome.size(393, 852, true);
    // Marks the moment the first screen takes typing: v3's composer, or today's canvas once its
    // boot screen is gone (the bar's keyboard opens from there).
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const ready = () => {
          const boot = document.getElementById("lala-boot");
          const bootGone = boot === null || boot.classList.contains("is-done") || getComputedStyle(boot).pointerEvents === "none";
          const v3 = document.querySelector("[data-v3-composer] textarea");
          if (v3) return bootGone && !v3.disabled;
          return boot === null && !!document.querySelector("[data-lalala-dock]");
        };
        const tick = () => {
          if (ready()) { window.__typeableAt = performance.now(); return; }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })();`,
    });
    // Cold: Vite transforms and the browser caches; then three warm loads, the median counts.
    await chrome.navigate(url);
    await chrome.until("typeof window.__typeableAt === 'number'", "the first screen (cold)", 90_000);
    const warm = [];
    for (let i = 0; i < 3; i += 1) {
      await chrome.navigate(url);
      await chrome.until("typeof window.__typeableAt === 'number'", "the first screen (warm)", 30_000);
      warm.push(Math.round(await chrome.page("window.__typeableAt")));
    }
    warm.sort((a, b) => a - b);
    // At rest: a few quiet seconds, then a full collection.
    await sleep(5_000);
    await chrome.cdp("HeapProfiler.enable");
    await chrome.cdp("HeapProfiler.collectGarbage");
    await sleep(500);
    const { usedSize } = await chrome.cdp("Runtime.getHeapUsage");
    await chrome.cdp("Performance.enable");
    const { metrics } = await chrome.cdp("Performance.getMetrics");
    const jsHeap = metrics.find((metric) => metric.name === "JSHeapUsedSize")?.value ?? 0;
    // Everything the page holds, workers (speech models) included, where the browser can say.
    const pageMemory = await chrome.page(
      `crossOriginIsolated && performance.measureUserAgentSpecificMemory ? Promise.race([performance.measureUserAgentSpecificMemory().then((m) => m.bytes), new Promise((r) => setTimeout(() => r(null), 25000))]) : null`,
    );
    const loaded = await chrome.page(
      `performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname)`,
    );
    const forbidden = loaded.filter((path) => NOT_ON_CHAT.some((pattern) => pattern.test(path)));
    const scripts = loaded.filter((path) => /\.(m?[jt]sx?)$/.test(path) || path.includes("/@fs/") || path.includes("/node_modules/"));

    // Leaving Canvas frees its card layers (v3 only: today's canvas is the page).
    let canvasFreed = null;
    const v3 = await chrome.page(`!!document.querySelector("[data-v3-tab='canvas']")`);
    if (v3) {
      await chrome.click("[data-v3-tab='canvas']");
      await chrome.until(
        `!!document.querySelector("[data-lalala-canvas-stage]") && !!document.querySelector("[data-lalala-card]")`,
        "the canvas and its card",
        60_000,
      );
      await chrome.click("[data-v3-tab='chat']");
      await sleep(400);
      canvasFreed = await chrome.page(
        `!document.querySelector("[data-lalala-canvas-stage]") && !document.querySelector("[data-lalala-card]")`,
      );
    }
    return {
      viewport: "393x852 (mobile, dpr 3)",
      warmTypeableMs: warm[1],
      warmTypeableRunsMs: warm,
      heapAtRestMb: +(Math.max(usedSize, jsHeap) / 1024 / 1024).toFixed(1),
      pageMemoryMb: pageMemory === null ? null : +(pageMemory / 1024 / 1024).toFixed(1),
      modulesOnFirstLoad: scripts.length,
      canvasSpeechSettingsModulesLoaded: forbidden,
      canvasFreedOnLeave: canvasFreed,
    };
  } finally {
    await chrome.close();
  }
}

const css = forbiddenCss(root);
const built = process.env.V3_SKIP_BUILD ? { initialJsGzipKb: 0, initialJsKb: 0, files: [], initialModules: 0, canvasSpeechSettingsModulesInInitial: [] } : await bundle();
const server = await startServer(root);
let page;
try {
  page = await browser(server.url);
} finally {
  server.stop();
}

const result = { at: new Date().toISOString(), ...built, ...page, forbiddenCss: css };
const all = NodeFS.existsSync(OUT) ? JSON.parse(NodeFS.readFileSync(OUT, "utf8")) : {};
all[baseline ? "baseline" : "v3"] = result;
all.budget = BUDGET;
NodeFS.writeFileSync(OUT, `${JSON.stringify(all, null, 2)}\n`);

const summary = {
  initialJsGzipKb: result.initialJsGzipKb,
  warmTypeableMs: result.warmTypeableMs,
  heapAtRestMb: result.heapAtRestMb,
  pageMemoryMb: result.pageMemoryMb,
  modulesOnFirstLoad: result.modulesOnFirstLoad,
  canvasSpeechSettingsModulesLoaded: result.canvasSpeechSettingsModulesLoaded.length,
  canvasSpeechSettingsModulesInInitial: result.canvasSpeechSettingsModulesInInitial.length,
  canvasFreedOnLeave: result.canvasFreedOnLeave,
  forbiddenCss: css.length,
};
console.log(JSON.stringify(summary, null, 2));
if (baseline) {
  console.log(`baseline recorded in ${OUT}`);
  process.exit(0);
}

const misses = [];
if (result.initialJsGzipKb > BUDGET.chatJsGzipKb) misses.push(`Chat's script is ${result.initialJsGzipKb} kB gzipped (budget ${BUDGET.chatJsGzipKb})`);
if (result.warmTypeableMs >= BUDGET.typeableMs) misses.push(`typeable after ${result.warmTypeableMs} ms warm (budget < ${BUDGET.typeableMs})`);
if (result.heapAtRestMb > BUDGET.heapMb) misses.push(`heap at rest ${result.heapAtRestMb} MB (budget ${BUDGET.heapMb})`);
if (result.canvasSpeechSettingsModulesLoaded.length > 0) misses.push(`Chat loaded ${result.canvasSpeechSettingsModulesLoaded.join(", ")}`);
if (result.canvasSpeechSettingsModulesInInitial.length > 0) misses.push(`Chat's build holds ${result.canvasSpeechSettingsModulesInInitial.join(", ")}`);
if (result.canvasFreedOnLeave !== true) misses.push("leaving Canvas kept its stage or cards in the page");
if (css.length > 0) misses.push(`forbidden CSS:\n  ${css.join("\n  ")}`);
if (misses.length > 0) {
  console.error(`v3 budgets missed:\n- ${misses.join("\n- ")}`);
  process.exit(1);
}
console.log(`ok: v3 Chat meets its small-browser budgets (${OUT})`);

// POST /__lalala/catch-up { paths, since, list, reacts } → { updates, reload }: what a page needs to run
// today's cards without a reload, after it missed hot updates (src/voice/hmrReconnect.ts). `paths`
// are the card modules it runs, `since` when it last had every change (this server's clock).
//
// Vite sends an update only for a module this server has served. A restarted server has served none,
// so an open page's cards would never update again: they are read here first, which also makes Vite
// tell about their next changes. `list`: only the entry (index.tsx), which names the cards there are. `reacts`:
// the versions of React it runs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { reactVersion } from "./devVersion.mjs";

const ROUTE = "/__lalala/catch-up";
const MAX_BODY = 1024 * 1024;

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });

/** A copied file keeps its old mtime, so the time it was put there counts too. */
const changedAt = (file) => {
  const stat = NodeFS.statSync(file, { throwIfNoEntry: false });
  return stat ? Math.max(stat.mtimeMs, stat.ctimeMs) : null;
};

/** Whether Vite wants `?import` on it: neither script nor stylesheet. */
const notCode = (url) => !/\.(?:[cm]?[jt]sx?|css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:\?|$)/.test(url);

/** The modules that take `module`'s new version, as Vite's own updates name them; null when none does. */
export function boundariesOf(module, seen = new Set()) {
  if (seen.has(module)) return [];
  seen.add(module);
  if (module.isSelfAccepting) return [{ path: module.url, acceptedPath: module.url }];
  // Not read by Vite yet, so no page runs it (as Vite's own updates have it).
  if (module.isSelfAccepting === undefined) return [];
  if (module.importers.size === 0) return null;
  const found = [];
  for (const importer of module.importers) {
    if (importer.acceptedHmrDeps.has(module)) {
      found.push({ path: importer.url, acceptedPath: module.url });
      continue;
    }
    const above = boundariesOf(importer, seen);
    if (above === null) return null;
    found.push(...above);
  }
  return found;
}

export function catchUpPlugin({ dir }) {
  const prefix = `/@fs${dir}/`;
  const inDir = (file) => typeof file === "string" && file.startsWith(dir + NodePath.sep);
  return {
    name: "lalala-catch-up",
    apply: "serve",
    configureServer(server) {
      const environment = server.environments.client;
      const graph = environment.moduleGraph;

      /** Reads the page's cards as Vite serves them, and the cards' own files each one imports. */
      const read = async (paths) => {
        const modules = new Set();
        const visit = async (url) => {
          // A card that doesn't build or is gone stays as the page has it.
          await environment.transformRequest(url).catch(() => null);
          const module = await graph.getModuleByUrl(url);
          if (!module || modules.has(module) || !inDir(module.file)) return;
          modules.add(module);
          // A card fetched on first sight is in `paths` once the page has it; if not, it comes fresh.
          await Promise.all([...(module.staticImportedUrls ?? [])].map(visit));
        };
        await Promise.all(paths.map(visit));
        return modules;
      };

      const catchUp = async ({ paths, since, list, reacts = [] }) => {
        const own = paths.filter((path) => typeof path === "string" && path.startsWith(prefix));
        const entry = (path) => /^index\.[jt]sx?$/.test(path.slice(prefix.length).split("?")[0]);
        const modules = await read(list ? own.filter(entry) : own);
        // Its packages were bundled anew: a card would bring a second React and break. Only a reload helps.
        const react = reactVersion(server);
        if (react !== null && reacts.some((version) => version !== react)) return { updates: [], reload: true };
        const changed = [...modules].filter((module) => {
          if (list && !entry(module.url)) return false;
          const at = changedAt(module.file);
          return at !== null && at > since;
        });
        const timestamp = Date.now();
        const seen = new Set();
        const updates = new Map();
        let reload = false;
        for (const module of changed) {
          graph.invalidateModule(module, seen, timestamp, true);
          const boundaries = boundariesOf(module);
          if (boundaries === null) reload = true;
          for (const { path, acceptedPath } of boundaries ?? [])
            updates.set(`${path} ${acceptedPath}`, {
              type: "js-update",
              path,
              acceptedPath,
              timestamp,
              explicitImportRequired: notCode(acceptedPath),
            });
        }
        return { updates: [...updates.values()], reload };
      };

      server.middlewares.use(async (req, res, next) => {
        if ((req.url ?? "").split("?")[0] !== ROUTE) return next();
        const reply = (status, body) => {
          res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(JSON.stringify(body));
        };
        if (req.method !== "POST") return reply(405, { error: "POST only" });
        let ask;
        try {
          ask = JSON.parse(await readBody(req));
          if (!Array.isArray(ask?.paths) || !Number.isFinite(ask.since)) throw new Error("no paths or since");
        } catch {
          return reply(400, { error: 'body must be JSON: {"paths": […], "since": <ms>}' });
        }
        try {
          reply(200, await catchUp(ask));
        } catch (error) {
          server.config.logger.error(`[catch-up] ${error?.message ?? error}`);
          reply(500, { error: "the cards couldn't be read" });
        }
      });
    },
  };
}

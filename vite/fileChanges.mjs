// Vite hears about an edit only when the system reports it. On macOS every report goes through one
// service (fseventsd), and when that is overloaded reports come minutes late or never: a finished
// card stayed off the canvas for 20 minutes (30 Dec 2026). So the files the page has loaded are also
// looked at here, once a second, and a change nobody reported is passed on as the watcher's own.
// Only loaded files, never a folder: a few hundred stats, no matter how big the cards folder is.
// New and deleted files still come from the watcher alone, and so does an edit that keeps the file,
// its size and its time all the same.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** Another version of a file has another one of these: edited, replaced, or copied with its old time. */
const mark = (stat) => `${stat.mtimeMs}:${stat.size}:${stat.ino}`;

/** null for a file that can't be read right now (gone, being replaced, no access). */
const versionNow = (file) => {
  try {
    return mark(NodeFS.statSync(file));
  } catch {
    return null;
  }
};

const watched = (file) => NodePath.isAbsolute(file) && !file.includes("/node_modules/");

export function fileChangesPlugin({ every = 1000 } = {}) {
  /** file -> the version the page has, or was told about. A new map for each server (a restart makes one). */
  let told = new Map();
  return {
    name: "lalala-file-changes",
    apply: "serve",
    enforce: "pre",
    // Before the file is read, so an edit right after that is one too. Never for a file known here:
    // an edit not passed on yet would then count as told.
    load: {
      order: "pre",
      handler(id) {
        const file = id.split("?")[0];
        if (!watched(file) || told.has(file)) return null;
        const version = versionNow(file);
        if (version !== null) told.set(file, version);
        return null;
      },
    },
    configureServer({ watcher, environments, config }) {
      const known = (told = new Map());
      /** file -> the version passed on here: its report, when it comes after all, would only update twice. */
      const passedOn = new Map();
      const emit = watcher.emit;
      watcher.emit = function (event, file, ...rest) {
        if (event === "change" && typeof file === "string") {
          const path = NodePath.resolve(config.root, file);
          const version = versionNow(path);
          if (version !== null) {
            if (passedOn.get(path) === version) return false;
            known.set(path, version);
          }
        }
        return emit.call(this, event, file, ...rest);
      };

      let closed = false;
      let timer;
      const lookAt = async (file) => {
        const stat = await NodeFS.promises.stat(file).catch(() => null);
        if (stat === null || closed) return;
        const version = mark(stat);
        const before = known.get(file);
        known.set(file, version);
        if (before === undefined || before === version) return;
        passedOn.set(file, version);
        emit.call(watcher, "change", file);
      };
      const look = async () => {
        const files = new Set();
        for (const environment of Object.values(environments))
          for (const file of environment.moduleGraph?.fileToModulesMap.keys() ?? []) if (watched(file)) files.add(file);
        for (const result of await Promise.allSettled([...files].map(lookAt)))
          if (result.status === "rejected") config.logger.error(`[file-changes] ${result.reason?.message ?? result.reason}`);
        if (!closed) timer = setTimeout(look, every);
      };
      timer = setTimeout(look, every);

      // The watcher is closed on a close and on a restart alike; server.close() is not called for a restart.
      const close = watcher.close;
      watcher.close = function (...args) {
        closed = true;
        clearTimeout(timer);
        return close.apply(this, args);
      };
    },
  };
}

// Vite hears about an edit only when the system reports it. On macOS every report goes through one
// service (fseventsd), and when that is overloaded reports come minutes late or never: a finished
// card stayed off the canvas for 20 minutes (30 Dec 2026). So the files the page has loaded are also
// looked at here, once a second, and a change nobody reported is passed on as the watcher's own.
// Only loaded files, never a folder: a few hundred stats, no matter how big the cards folder is.
// New and deleted files still come from the watcher alone.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export function fileChangesPlugin({ every = 1000 } = {}) {
  return {
    name: "lalala-file-changes",
    apply: "serve",
    configureServer(server) {
      /** file -> the version (mtime) the page was told about, or had when it was first seen here. */
      const told = new Map();
      const versionOf = async (file) => (await NodeFS.promises.stat(file).catch(() => null))?.mtimeMs ?? null;

      // The report that comes after all, for a version already passed on, would only update twice.
      const passedOn = new Map();
      const emit = server.watcher.emit;
      server.watcher.emit = function (event, file, ...rest) {
        if (event === "change" && typeof file === "string") {
          const path = NodePath.resolve(server.config.root, file);
          const version = NodeFS.statSync(path, { throwIfNoEntry: false })?.mtimeMs;
          if (version !== undefined && passedOn.get(path) === version) return false;
          if (version !== undefined) told.set(path, version);
        }
        return emit.call(this, event, file, ...rest);
      };

      let closed = false;
      let timer;
      const look = async () => {
        const files = new Set();
        for (const environment of Object.values(server.environments))
          for (const file of environment.moduleGraph?.fileToModulesMap.keys() ?? [])
            if (NodePath.isAbsolute(file) && !file.includes("/node_modules/")) files.add(file);
        for (const file of told.keys()) if (!files.has(file)) told.delete(file);
        await Promise.all(
          [...files].map(async (file) => {
            const version = await versionOf(file);
            if (version === null || closed) return;
            const before = told.get(file);
            told.set(file, version);
            if (before === undefined || before === version) return;
            passedOn.set(file, version);
            emit.call(server.watcher, "change", file);
          }),
        );
        if (!closed) timer = setTimeout(() => void look(), every);
      };
      timer = setTimeout(() => void look(), every);
      const close = server.close;
      server.close = async function () {
        closed = true;
        clearTimeout(timer);
        return close.call(this);
      };
    },
  };
}

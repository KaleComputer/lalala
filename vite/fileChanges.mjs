// Vite hears about an edit only when the system reports it. On macOS every report goes through one
// service (fseventsd), and when that is overloaded reports come minutes late or never: a finished
// card stayed off the canvas for 20 minutes (30 Dec 2026). So the files the page has loaded are also
// looked at here, once a second, and a change nobody reported is passed on as the watcher's own.
// Only loaded files, never a folder: about 1 ms for 1500 files, no matter how big the cards folder is.
// New and deleted files still come from the watcher alone, and so does an edit that keeps the file,
// its size and its time all the same.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** version: another one when a file was edited, replaced, or copied with its old time. state: any write at all. */
const lookAt = (file) => {
  try {
    const { mtimeMs, size, ino, ctimeMs } = NodeFS.statSync(file);
    const version = `${mtimeMs}:${size}:${ino}`;
    return { version, state: `${version}:${ctimeMs}` };
  } catch {
    return null; // gone, being replaced, no access
  }
};

const ours = (file) => NodePath.isAbsolute(file) && !file.includes("/node_modules/");

export function fileChangesPlugin({ every = 1000 } = {}) {
  /** environment -> its server's part: a restart makes the new server while the old one still serves, and may fail. */
  const parts = new WeakMap();
  return {
    name: "lalala-file-changes",
    apply: "serve",
    enforce: "pre",
    // Before the file is read, so an edit right after that is one too.
    load: {
      order: "pre",
      handler(id) {
        parts.get(this.environment)?.loading(id.split("?")[0]);
        return null;
      },
    },
    configureServer({ watcher, environments, config }) {
      /** file -> the version the page has, or was told about. */
      const known = new Map();
      /** file -> its state when a change was passed on here: the report that comes after all would only update twice. */
      const passedOn = new Map();
      let closed = false;
      let timer = null;

      const emit = watcher.emit;
      watcher.emit = function (event, file, ...rest) {
        if (typeof file === "string" && (event === "change" || event === "add" || event === "unlink")) {
          const path = NodePath.resolve(config.root, file);
          const now = lookAt(path);
          if (event === "change" && now && passedOn.get(path) === now.state) return false;
          passedOn.delete(path);
          if (!now) known.delete(path);
          else if (known.has(path)) known.set(path, now.version);
        }
        return emit.call(this, event, file, ...rest);
      };

      // One go without a pause, so no report can come between looking at a file and passing it on.
      const look = () => {
        const files = new Set();
        for (const environment of Object.values(environments))
          for (const file of environment.moduleGraph?.fileToModulesMap.keys() ?? []) if (ours(file)) files.add(file);
        for (const file of files) {
          const now = lookAt(file);
          if (!now) continue;
          const before = known.get(file);
          known.set(file, now.version);
          if (before === undefined || before === now.version) continue;
          passedOn.set(file, now.state);
          try {
            emit.call(watcher, "change", file);
          } catch (error) {
            config.logger.error(`[file-changes] ${error?.message ?? error}`);
          }
        }
        if (!closed) timer = setTimeout(look, every);
      };

      const part = {
        loading(file) {
          // Never for a file known here: an edit not passed on yet would then count as told.
          if (!ours(file) || known.has(file)) return;
          const now = lookAt(file);
          if (now) known.set(file, now.version);
        },
      };
      for (const environment of Object.values(environments)) parts.set(environment, part);

      // The watcher is closed on a close and on a restart alike; server.close() is not called for a restart.
      const close = watcher.close;
      watcher.close = function (...args) {
        closed = true;
        clearTimeout(timer);
        return close.apply(this, args);
      };

      // Vite calls this once every plugin has started: a server whose start failed halfway, which nobody
      // closes, never looks.
      return () => {
        if (!closed) timer = setTimeout(look, every);
      };
    },
  };
}

// Media follows the user (src/voice/mediaRoute.ts). The brain shows a picture one way, as a markdown
// image in its reply; when the user last wrote from another channel (a `[telegram]` message), this
// server sends each new reply's local pictures there through the user's own command
// (LALALA_MEDIA_COMMAND in .env, words split on spaces, given the file and its caption: say
// `~/.local/bin/notify-telegram --photo`), so nothing from a page decides what runs on this machine.
// Replies the user answered from this app stay in the chat only. Without the command, pictures
// always stay in the chat.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { channelAt, replyImages } from "../src/voice/mediaRoute.ts";

const home = (word) => (word === "~" || word.startsWith("~/") ? `${NodeOS.homedir()}${word.slice(1)}` : word);

/** The user's media command as words, or null when unset. */
export function mediaCommand(raw = process.env.LALALA_MEDIA_COMMAND) {
  const words = (raw ?? "").trim().split(/\s+/).filter(Boolean).map(home);
  return words.length > 0 ? words : null;
}

/** A local picture path as a file on this computer (`~/`, `file://`, relative to the workspace). */
export function localFile(path, workspaceRoot) {
  let file = path.trim();
  if (/^file:\/\//i.test(file)) {
    try {
      file = decodeURIComponent(file.slice("file://".length));
    } catch {
      file = file.slice("file://".length);
    }
  }
  file = home(file);
  return NodePath.isAbsolute(file) ? file : NodePath.resolve(workspaceRoot || process.cwd(), file);
}

/**
 * `take(rows)` after the brain's rows change: each finished top-level reply that holds pictures
 * and finished after this server started is routed once. `run(file, args)` runs the command
 * (execFile by default; the checks pass their own).
 */
export function createMediaSend({
  command = mediaCommand(),
  workspaceRoot,
  startedAt = Date.now(),
  run = (file, args) =>
    NodeChildProcess.execFile(file, args, { timeout: 60_000 }, (error) => {
      if (error) console.warn(`[lalala] media: ${file} failed (${error.code ?? error.message})`);
    }),
} = {}) {
  const done = new Set();
  // Pictures of a reply that was cut off: the brain writes it again in the same run (cutReply.ts).
  const sentFromCut = new Set();
  return {
    configured: command !== null,
    /** Where the user last wrote from (`GET /__lalala/t3/channel`). */
    channel: (rows) => channelAt(rows),
    take(rows) {
      const list = [...rows];
      for (const { item } of list) {
        if (item.type !== "assistant_message" || item.parentItemId !== null || item.streaming) continue;
        if (done.has(item.id)) continue;
        const finished = Date.parse(item.updatedAt ?? "") || 0;
        if (finished < startedAt) {
          done.add(item.id);
          continue;
        }
        const pictures = replyImages(item.text ?? "");
        done.add(item.id);
        if (pictures.length === 0 || command === null) continue;
        const at = Date.parse(item.startedAt ?? item.updatedAt ?? "") || finished;
        if (channelAt(list, at) !== "telegram") continue;
        const [file, ...flags] = command;
        for (const picture of pictures) {
          const path = localFile(picture.path, workspaceRoot);
          const key = `${item.runId}|${path}`;
          if (item.runId && sentFromCut.has(key)) continue;
          if (item.cut) sentFromCut.add(key);
          run(file, [...flags, path, picture.alt || "picture"]);
        }
      }
    },
  };
}

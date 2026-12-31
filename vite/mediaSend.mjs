// Media follows the user (src/voice/mediaRoute.ts). The brain shows a picture one way, as a markdown
// image in its reply; when the user last wrote from another channel (a `[telegram]` message), this
// server sends each new reply's local pictures there through the user's own command
// (LALALA_MEDIA_COMMAND in .env, words split on spaces, given the file and its caption: say
// `~/.local/bin/notify-telegram --photo`), so nothing from a page decides what runs on this machine.
// Replies the user answered from this app stay in the chat only. Without the command, pictures
// always stay in the chat.
//
// Several pictures in one reply go out as one album, so the user can swipe through them in the reply's
// order (LALALA_MEDIA_ALBUM_COMMAND, given file and caption, file and caption, …; Telegram takes 2 to 10
// per album, more are split). One command runs at a time: on 31 Dec two pictures of one reply went out
// side by side, the second one first, the other failed, and nobody sent it again. An album that fails
// goes picture by picture, and a picture that fails is tried once more: one that comes twice is better
// than one that never comes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { channelAt, replyImages } from "../src/voice/mediaRoute.ts";

const home = (word) => (word === "~" || word.startsWith("~/") ? `${NodeOS.homedir()}${word.slice(1)}` : word);

/** The user's media command as words, or null when unset. */
export function mediaCommand(raw = process.env.LALALA_MEDIA_COMMAND) {
  const words = (raw ?? "").trim().split(/\s+/).filter(Boolean).map(home);
  return words.length > 0 ? words : null;
}

/** The user's album command as words, or null when unset (pictures then go one by one, in order). */
export const albumCommand = (raw = process.env.LALALA_MEDIA_ALBUM_COMMAND) => mediaCommand(raw ?? "");

/** Telegram's limit: 2 to 10 pictures in an album. */
export const ALBUM_MAX = 10;

/** Pictures in albums of at most ten, in order, and never one left alone after a full album. */
export function albums(pictures) {
  const groups = [];
  let at = 0;
  while (at < pictures.length) {
    const left = pictures.length - at;
    const size = left === ALBUM_MAX + 1 ? ALBUM_MAX - 1 : Math.min(left, ALBUM_MAX);
    groups.push(pictures.slice(at, at + size));
    at += size;
  }
  return groups;
}

/** Runs a command to its end: `{ ok }`, with why when it failed. Long enough for ten big pictures. */
const runCommand = (file, args) =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(file, args, { timeout: 200_000 }, (error, _stdout, stderr) => {
      if (!error) return resolve({ ok: true });
      const why = String(stderr ?? "").trim().replace(/\s+/g, " ").slice(0, 300);
      resolve({ ok: false, reason: `${error.killed ? "timeout" : (error.code ?? error.message)}${why ? `: ${why}` : ""}` });
    });
  });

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
 * and finished after this server started is routed once. `run(file, args)` runs a command and
 * resolves to `{ ok, reason }` (execFile by default; the checks pass their own).
 */
export function createMediaSend({
  command = mediaCommand(),
  album = albumCommand(),
  workspaceRoot,
  startedAt = Date.now(),
  run = runCommand,
  exists = NodeFS.existsSync,
  retryMs = 3_000,
  warn = (line) => console.warn(line),
} = {}) {
  const done = new Set();
  // Pictures of a reply that was cut off: the brain writes it again in the same run (cutReply.ts).
  const sentFromCut = new Set();
  // Replies' pictures wait here: one command at a time, so they arrive in the order they were written.
  const waiting = [];
  let sending = false;

  /** One run of a command; a failure is logged with its reason. True when it went out. */
  async function attempt([file, ...flags], pictures, next) {
    let result;
    try {
      result = await run(file, [...flags, ...pictures.flatMap(({ path, caption }) => [path, caption])]);
    } catch (error) {
      result = { ok: false, reason: error?.message };
    }
    if (result?.ok !== false) return true;
    const names = pictures.map(({ path }) => NodePath.basename(path)).join(", ");
    warn(`[lalala] ${new Date().toISOString()} media: ${file} failed for ${names} (${result.reason ?? "no reason"}), ${next}`);
    return false;
  }

  async function sendOne(picture) {
    if (await attempt(command, [picture], "trying once more")) return;
    await new Promise((resolve) => setTimeout(resolve, retryMs));
    await attempt(command, [picture], "given up: it is in the chat only");
  }

  async function sendReply(pictures) {
    if (album === null || pictures.length === 1) {
      for (const picture of pictures) await sendOne(picture);
      return;
    }
    // One missing file would sink the whole album: it is tried on its own, after the others.
    const there = pictures.filter(({ path }) => exists(path));
    for (const group of albums(there)) {
      if (group.length > 1 && (await attempt(album, group, "sending them one by one"))) continue;
      for (const picture of group) await sendOne(picture);
    }
    for (const picture of pictures) if (!there.includes(picture)) await sendOne(picture);
  }

  async function drain() {
    if (sending) return;
    sending = true;
    try {
      while (waiting.length > 0) await sendReply(waiting.shift());
    } finally {
      sending = false;
    }
  }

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
        const fresh = [];
        for (const picture of pictures) {
          const path = localFile(picture.path, workspaceRoot);
          const key = `${item.runId}|${path}`;
          if (item.runId && sentFromCut.has(key)) continue;
          if (item.cut) sentFromCut.add(key);
          fresh.push({ path, caption: picture.alt || "picture" });
        }
        if (fresh.length > 0) waiting.push(fresh);
      }
      void drain();
    },
  };
}

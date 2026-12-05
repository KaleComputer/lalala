// Local audio file route (`/__lalala/audio?path=...`) for inline chat audio players.
// Strictly allows recognized audio extensions inside safe local roots (user home, temp dir,
// workspace or cards folder) and supports HTTP Range requests (`206 Partial Content`) so
// Safari/iOS and Chrome can scrub without loading whole files into memory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const AUDIO_MIME = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".webm": "audio/webm",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
  ".caf": "audio/x-caf",
};

const MAX_AUDIO_FILE_BYTES = 128 * 1024 * 1024;

function real(dir) {
  try {
    return NodeFS.realpathSync(dir);
  } catch {
    return NodePath.resolve(dir);
  }
}

function isInside(root, file) {
  const rel = NodePath.relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !NodePath.isAbsolute(rel);
}

/**
 * Resolves and validates a requested local audio path.
 * Returns `{ file, mime, size, mtimeMs }` on success, or `{ status, error }`.
 */
export function resolveAudioFile(rawPath, { workspaceRoot, cardsDir, allowedRoots } = {}) {
  if (typeof rawPath !== "string" || rawPath.trim() === "" || rawPath.includes("\0")) {
    return { status: 400, error: "missing audio path" };
  }
  let target = rawPath.trim();
  if (target.startsWith("file://")) target = target.slice("file://".length);
  if (target === "~" || target.startsWith("~/")) {
    target = NodePath.join(NodeOS.homedir(), target.slice(2));
  } else if (!NodePath.isAbsolute(target)) {
    target = NodePath.resolve(workspaceRoot || process.cwd(), target);
  }

  let resolved;
  try {
    resolved = NodeFS.realpathSync(target);
  } catch {
    return { status: 404, error: "audio file not found" };
  }

  const ext = NodePath.extname(resolved).toLowerCase();
  const mime = AUDIO_MIME[ext];
  if (!mime) return { status: 403, error: "unsupported audio type" };

  const roots = (
    allowedRoots ?? [
      NodeOS.homedir(),
      NodeOS.tmpdir(),
      "/tmp",
      ...(workspaceRoot ? [workspaceRoot] : []),
      ...(cardsDir ? [cardsDir] : []),
    ]
  ).map(real);

  if (!roots.some((root) => isInside(root, resolved))) {
    return { status: 403, error: "audio path outside allowed roots" };
  }

  let stat;
  try {
    stat = NodeFS.statSync(resolved);
  } catch {
    return { status: 404, error: "audio file not found" };
  }
  if (!stat.isFile()) return { status: 404, error: "audio file not found" };
  if (stat.size <= 0 || stat.size > MAX_AUDIO_FILE_BYTES) {
    return { status: 413, error: "audio file too large or empty" };
  }

  return { file: resolved, mime, size: stat.size, mtimeMs: stat.mtimeMs };
}

/** Parses a single HTTP `bytes=start-end` range header against `total` bytes. */
export function parseByteRange(header, total) {
  if (typeof header !== "string") return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return { invalid: true };
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return { invalid: true };
  let start;
  let end;
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? total - 1 : Math.min(total - 1, Number(rawEnd));
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= total || end < start) {
    return { invalid: true };
  }
  return { start, end };
}

/** Streams a validated local audio file to a Node HTTP response (supports HEAD and Range). */
export function serveAudioFile(req, res, options = {}) {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "method not allowed" }));
    return;
  }

  const query = (req.url ?? "").split("?")[1] ?? "";
  const rawPath = new URLSearchParams(query).get("path") ?? "";
  const found = resolveAudioFile(rawPath, options);
  if ("error" in found) {
    res.writeHead(found.status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: found.error }));
    return;
  }

  const { file, mime, size, mtimeMs } = found;
  const etag = `"${size}-${Math.trunc(mtimeMs)}"`;
  const range = parseByteRange(req.headers?.range, size);

  if (range?.invalid) {
    res.writeHead(416, {
      "content-range": `bytes */${size}`,
      "accept-ranges": "bytes",
      "cache-control": "no-cache",
    });
    res.end();
    return;
  }

  if (range) {
    const length = range.end - range.start + 1;
    res.writeHead(206, {
      "content-type": mime,
      "content-length": String(length),
      "content-range": `bytes ${range.start}-${range.end}/${size}`,
      "accept-ranges": "bytes",
      etag,
      "cache-control": "no-cache",
    });
    if (method === "HEAD") {
      res.end();
      return;
    }
    const stream = NodeFS.createReadStream(file, { start: range.start, end: range.end });
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    res.on("close", () => stream.destroy());
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    "content-type": mime,
    "content-length": String(size),
    "accept-ranges": "bytes",
    etag,
    "cache-control": "no-cache",
  });
  if (method === "HEAD") {
    res.end();
    return;
  }
  const stream = NodeFS.createReadStream(file);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

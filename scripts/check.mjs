#!/usr/bin/env node
// `npm run check`: what has to hold before main is pushed, since a push to main is a lalala.talk
// deploy (Vercel builds site/ → `vite build --mode site`). The .githooks/pre-push hook runs it.
//   1. No tracked file is private: no cards/, .env or brain.user.md, no secret-looking token, no
//      home-folder path (vite/leakGuard.mjs's rules; this repo is public on GitHub).
//   2. The site typechecks (Vercel's build starts with it; a failure there ships nothing, silently).
//   3. The site builds, with the leak guard on, into a temp folder (site/out stays untouched).
//   Before 2 and 3: barge-in on recorded speech (scripts/barge-in), which broke silently too often,
//   tidy's packing (scripts/tidy), long utterances in pieces (scripts/stt-pieces) and which hot
//   updates count as app updates (scripts/live-update), and the user's words close together going as one
//   message (scripts/coalesce).
import { execFileSync } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { TEXT_FILE, envValues, findLeaks } from "../vite/leakGuard.mjs";

const root = NodePath.resolve(import.meta.dirname, "..");
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const step = (name) => console.log(`\n· ${name}`);

// Paths that never belong in this repo, whatever they hold.
const PRIVATE_PATH = /(^|\/)(cards\/|\.env$|\.env\.local$|\.lalala\/|brain\.user\.md$|brain\.turn\.md$)/;
// Files allowed to mention a home path or a token pattern: this guard's own rules and docs.
const SELF = new Set(["vite/leakGuard.mjs", "scripts/check.mjs"]);

step("tracked files hold nothing private");
const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root })
  .toString()
  .split("\0")
  .filter(Boolean);
const env = envValues(root);
const problems = [];
for (const file of files) {
  if (PRIVATE_PATH.test(file)) problems.push(`${file}: private path`);
  if (SELF.has(file) || !TEXT_FILE.test(file)) continue;
  const full = NodePath.join(root, file);
  if (!NodeFS.existsSync(full) || NodeFS.statSync(full).size > 8_000_000) continue;
  for (const leak of findLeaks(NodeFS.readFileSync(full, "utf8"), env)) problems.push(`${file}: ${leak}`);
}
if (problems.length > 0) {
  console.error(`private things in the repo, fix before pushing:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`  ${files.length} files clean`);

step("barge-in holds for Tim, never for noise or echo (scripts/barge-in)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/barge-in/check.test.mjs"]);

step("no deaf gap after a reply: Tim's answer in its echo tail is his turn (scripts/reply-tail)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/reply-tail/check.test.mjs"]);

step("duplex turn-policy ONNX + UMAI filled-pause hold-the-floor hold (scripts/duplex-turn)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/duplex-turn/check.test.mjs"]);

step("local turn detector: capable Macs only, the fixed wait exactly otherwise, Whisper features as transformers (scripts/turn-detector)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/turn-detector/check.test.mjs"]);

step("tidy packs every group about square (scripts/tidy)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/tidy/check.test.mjs"]);

step("long utterances reach Parakeet in pieces, stitched whole (scripts/stt-pieces)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/stt-pieces/check.test.mjs"]);

step("every held word is journaled on disk until its thread takes it (scripts/transcripts)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/transcripts/check.test.mjs"]);

step("an edit reaches the page when the system never reports it (scripts/file-changes)");
run(process.execPath, ["--test", "scripts/file-changes/check.test.mjs"]);

step("held words never go on their own after a reload or a restored tab: Send or Drop decides (scripts/held-session)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/held-session/check.test.mjs"]);

step("words close together go as one message, followed-up replies never play (scripts/coalesce)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/coalesce/check.test.mjs"]);

step("follow-ups leave written replies intact (scripts/preserve-replies)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/preserve-replies/check.test.mjs"]);

step("a reply cut off by an outside message and written again shows and plays once (scripts/cut-reply)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/cut-reply/check.test.mjs"]);

step("several pictures in one reply go to Telegram as one album, in order, none lost (scripts/media-album)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/media-album/check.test.mjs"]);

step("spoken words go into the running turn at once, typed and worker words wait, nothing twice (scripts/voice-preempt)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/voice-preempt/check.test.mjs"]);

step("a waiting message steers into the running turn once, the rest stay queued in order (scripts/steer)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/steer/check.test.mjs"]);

step("rapid steering, interrupted replies and provider recovery (scripts/rapid-steer)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/rapid-steer/check.test.mjs"]);

step("one thing at a time: one listed item per reply, outside results one by one (scripts/one-thing)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/one-thing/check.test.mjs"]);

step("a result the user waits for always reaches them, and the brain is told what hasn't (scripts/results-reach)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/results-reach/check.test.mjs"]);

step("topics: tags, numbers, the Done fold, results attaching themselves, never spoken (scripts/topics)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/topics/check.test.mjs"]);

step("a silent T3 socket is dropped and reconnected, a send into it never waits forever (scripts/dead-socket)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/dead-socket/check.test.mjs"]);

step("a thread open in the chat: the brain's [open thread: …] opens it once, never shown or spoken; \"back to brain\" closes it (scripts/open-thread)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/open-thread/check.test.mjs"]);

step("a card's send with { call: false } never starts a call (scripts/send-typed)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/send-typed/check.test.mjs"]);

step("card and data edits never count as app updates (scripts/live-update)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/live-update/check.test.mjs"]);

step("an open page gets the cards it missed through a server restart (scripts/restart)");
run(process.execPath, ["--test", "scripts/restart/check.test.mjs"]);

step("TTS pronunciation regressions stay fixed (scripts/pron)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/pron/check.test.mjs"]);

step("streaming sentence splitting never strands a trailing word (scripts/speech-text)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/speech-text/check.test.mjs"]);

step("a call's voice models fit into an iPhone page, and a missing voice is said on the screen (scripts/phone-memory)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/phone-memory/check.test.mjs"]);

step("audio route changes rebuild the AudioContext cleanly (scripts/audio-route)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/audio-route/check.test.mjs"]);

step("game-style image zoom LOD and thumbnail guard hold (scripts/media-lod)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/media-lod/check.test.mjs"]);

step("settle action and canvas follow helpers hold (scripts/settle-follow)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/settle-follow/check.test.mjs"]);

step("live compaction turn items and /compact context hold (scripts/compaction)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/compaction/check.test.mjs"]);

step("live agent progress projection, timestamps, and bridge state hold (scripts/agents-monitor)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/agents-monitor/check.test.mjs"]);

step("first-run onboarding starter card and dismissal persistence hold (scripts/starter)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/starter/check.test.mjs"]);

step("built-in card templates registry, dispatch, layout persistence, and docs hold (scripts/templates)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/templates/check.test.mjs"]);

step("v3 chat, fleets, factories and the call's clock hold (scripts/v3)");
run(process.execPath, ["--experimental-strip-types", "--no-warnings", "--test", "scripts/v3/check.test.mjs"]);

step("no speech server is left behind: one per port, test and worktree ones stop with their lalala (scripts/speech-lifecycle)");
run(process.execPath, ["--no-warnings", "--test", "scripts/speech-lifecycle/check.test.mjs"]);

if (!process.argv.includes("--files-only")) {
  step("site typechecks (as on Vercel)");
  const site = NodePath.join(root, "site");
  if (!NodeFS.existsSync(NodePath.join(site, "node_modules"))) run("npm", ["ci", "--no-audit", "--no-fund"], site);
  run("npm", ["run", "--silent", "typecheck"], site);

  step("site builds with the leak guard");
  const out = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-site-"));
  try {
    run("npx", ["vite", "build", "--mode", "site", "--outDir", out, "--emptyOutDir", "--logLevel", "warn"]);
  } finally {
    NodeFS.rmSync(out, { recursive: true, force: true });
  }
}
console.log("\nok: safe to push (a push to main deploys lalala.talk)");

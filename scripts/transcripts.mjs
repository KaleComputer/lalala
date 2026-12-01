#!/usr/bin/env node
// `npm run transcripts [days]`: the user's words the brain's thread never took (vite/transcripts.mjs), newest last,
// and with `--all` everything the computer's speech service heard too. Reads the journal file directly, so it
// works while lalala is down. A word still open is on its way (held on a device) or lost: paste it back.
import * as NodeFS from "node:fs";

const envFile = new URL("../.env", import.meta.url).pathname;
if (NodeFS.existsSync(envFile)) process.loadEnvFile(envFile);
const { readTranscripts, transcriptsFile } = await import("../vite/transcripts.mjs");

const days = Number(process.argv.find((arg) => /^\d+(\.\d+)?$/.test(arg)) ?? 2);
const { open, stt } = readTranscripts(Date.now() - days * 86_400_000);
const time = (at) => new Date(at).toLocaleString();
console.log(`${transcriptsFile()}, last ${days} day(s)`);
if (process.argv.includes("--all")) {
  console.log(`\nheard by the computer's speech service (${stt.length}):`);
  for (const entry of stt) console.log(`  ${time(entry.at)}  ${entry.text}`);
}
console.log(`\nnever delivered to the thread (${open.length}):`);
for (const entry of open) {
  const pending = entry.pending ? " [still a recording on the device; this is its partial]" : "";
  console.log(`  ${time(entry.said ?? entry.at)} (${entry.device ?? "?"})${pending}\n    ${entry.text}`);
}

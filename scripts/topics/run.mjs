#!/usr/bin/env node
// Topics' checks (docs/topics.md): `node scripts/topics/run.mjs`, also part of `npm run check`.
import { execFileSync } from "node:child_process";
import * as NodePath from "node:path";

const root = NodePath.resolve(import.meta.dirname, "../..");
try {
  execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--test", "scripts/topics/check.test.mjs"],
    { cwd: root, stdio: "inherit" },
  );
} catch {
  process.exit(1);
}

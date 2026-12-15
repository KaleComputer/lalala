#!/usr/bin/env bash
# Before/after for the local turn detector in a real lalala page (scripts/turn-detector/e2e.browser.mjs):
# its own test server and a muted headless Chrome with a fake mic of adult speech; never :5780, no sound.
set -euo pipefail
cd "$(dirname "$0")/../.."
exec node --no-warnings scripts/turn-detector/e2e.browser.mjs "$@"

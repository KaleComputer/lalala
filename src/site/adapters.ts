// lalala.talk's side of src/voice/adapters: no server, so layout and settings stay in this browser,
// speech runs in it, and the chat and the call reach the visitor's own T3 Code from the tab (once
// paired), through the same harness as the app's (./harness/paired.ts).
// Imported before the canvas, whose store and bridge read the adapters when they load.
import { installAdapters } from "../voice/adapters";
import { pairedHarness } from "../voice/adapters/harness/paired";
import { browserStorage } from "../voice/adapters/storage/browser";

installAdapters({ storage: browserStorage, harness: pairedHarness });

// The user's own brain rules (gitignored), loaded lazily in app mode on first send or call.
// Never imported by lalala.talk (site mode).
globalThis.__lalalaUserRules = Object.values(
  import.meta.glob<string>("../voice/brain.user.md", { query: "?raw", import: "default", eager: true }),
)[0];
globalThis.__lalalaTurnRules = Object.values(
  import.meta.glob<string>("../voice/brain.turn.md", { query: "?raw", import: "default", eager: true }),
)[0];

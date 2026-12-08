// Speech scripts come from jsDelivr and Parakeet's models from Hugging Face. Inside T3 Code's own
// window (t3code://, View → Use Custom Frontend…) neither works: the page may run scripts from its
// own origin only, and that scheme sends no Origin header, so Hugging Face's CORS answer never
// matches. There the same files come from the build folder's mirror (scripts/t3-frontend.mjs):
// jsDelivr's at the same path, Hugging Face's under /hf/. That host serves a file as JavaScript
// only by its extension, so jsDelivr's `+esm` modules are mirrored as `+esm.mjs`.
const MIRRORS: readonly (readonly [string, string])[] = [
  ["https://cdn.jsdelivr.net/", "/"],
  ["https://huggingface.co/", "/hf/"],
];

export function cdn(url: string): string {
  if (self.location.protocol !== "t3code:") return url;
  const mirror = MIRRORS.find(([remote]) => url.startsWith(remote));
  if (!mirror) return url;
  const local = mirror[1] + url.slice(mirror[0].length).replace(/\/\+esm$/, "/+esm.mjs");
  return new URL(local, self.location.href).href;
}

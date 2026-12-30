// GET /__lalala/dev-version → { boot, seq, token, now }: seq counts source changes since this server
// started, now is its clock, and token is the code Vite's socket asks for (new with every start; the
// same one /@vite/client carries), so a page from before a restart can connect again. react is the
// version of the bundled packages: a page that runs another one has to reload.
// A page that reconnects its HMR socket after the phone was locked (src/voice/hmrReconnect.ts)
// compares it with what it saw before, so it knows whether hot updates went by while it slept.
import * as NodePath from "node:path";

const ROUTE = "/__lalala/dev-version";

/** The ?v= this server serves React under; null until its packages are bundled. */
export const reactVersion = (server) =>
  server.environments?.client?.depsOptimizer?.metadata.optimized.react?.browserHash ?? null;

export function devVersionPlugin() {
  const boot = `${process.pid}-${Date.now()}`;
  let seq = 0;
  return {
    name: "lalala-dev-version",
    enforce: "pre",
    configureServer(server) {
      const src = NodePath.join(server.config.root, "src") + NodePath.sep;
      const html = NodePath.join(server.config.root, "index.html");
      const bump = (file) => {
        if ((file.startsWith(src) || file === html) && !file.endsWith(".mirror-tmp")) seq += 1;
      };
      for (const event of ["add", "change", "unlink"]) server.watcher.on(event, bump);
      // Through the page's live connection itself: no answer, and the page connects again.
      server.ws.on("lalala:still-here", (_data, client) => client.send("lalala:still-here"));
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? "").split("?")[0] !== ROUTE) return next();
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ boot, seq, token: server.config.webSocketToken, now: Date.now(), react: reactVersion(server) }));
      });
    },
  };
}

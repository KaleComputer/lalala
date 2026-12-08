// This computer's T3 Code at the app's own `/__t3`, passed through as it is (HTTP and its /ws
// socket): the page talks to T3 itself with its own session, the same harness as lalala.talk's,
// and a phone that reaches only this server (a tunnel) reaches T3 through it. Nothing is read,
// kept or changed on the way.
import * as NodeHttp from "node:http";

export const T3_PREFIX = "/__t3";

const inside = (url) => url === T3_PREFIX || url.startsWith(`${T3_PREFIX}/`) || url.startsWith(`${T3_PREFIX}?`);
const upstreamPath = (url) => url.slice(T3_PREFIX.length).replace(/^(?!\/)/, "/");

/** `target()`: this computer's T3 origin (vite/t3client.mjs's localOrigin), read per request. */
export function t3ProxyPlugin({ target }) {
  const base = () => new URL(target());
  const headersFor = (req, url) => {
    const headers = { ...req.headers, host: url.host };
    // T3 sees the request as its own: no forwarding hints about the page's address.
    delete headers["x-forwarded-for"];
    return headers;
  };
  return {
    name: "lalala:t3-proxy",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (!inside(url)) return next();
        let to;
        try {
          to = base();
        } catch {
          res.writeHead(502, { "content-type": "text/plain" });
          return res.end("T3 Code is not running on this computer");
        }
        const upstream = NodeHttp.request(
          { hostname: to.hostname, port: to.port, method: req.method, path: upstreamPath(url), headers: headersFor(req, to) },
          (answer) => {
            res.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(res);
          },
        );
        upstream.on("error", () => {
          if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
          res.end();
        });
        req.pipe(upstream);
      });
      server.httpServer?.on("upgrade", (req, socket, head) => {
        const url = req.url ?? "";
        if (!inside(url)) return;
        let to;
        try {
          to = base();
        } catch {
          return socket.destroy();
        }
        const upstream = NodeHttp.request({
          hostname: to.hostname,
          port: to.port,
          method: req.method,
          path: upstreamPath(url),
          headers: headersFor(req, to),
        });
        upstream.on("upgrade", (answer, upSocket, upHead) => {
          const lines = [`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}`];
          for (let i = 0; i < answer.rawHeaders.length; i += 2) lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
          socket.write(`${lines.join("\r\n")}\r\n\r\n`);
          if (upHead.length > 0) socket.write(upHead);
          if (head.length > 0) upSocket.write(head);
          upSocket.pipe(socket).pipe(upSocket);
          const close = () => {
            upSocket.destroy();
            socket.destroy();
          };
          upSocket.on("error", close);
          socket.on("error", close);
          upSocket.on("close", close);
          socket.on("close", close);
        });
        upstream.on("response", (answer) => {
          socket.end(`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\n\r\n`);
        });
        upstream.on("error", () => socket.destroy());
        upstream.end();
      });
    },
  };
}

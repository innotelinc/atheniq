// The socket peer and nothing else.
//
// `next start` never shows a route handler who connected: the only address it
// carries is x-forwarded-for, which the caller writes. That is fine for logging
// and useless for a trust decision, because the whole point of the SSO route is
// to believe headers only when they came from the proxy on this machine.
//
// Node's http server does know the peer, so this wrapper stamps it on the
// request as x-peer-address (overwriting anything the caller sent) and hands the
// request to Next. The SSO route reads that header and refuses every address it
// was not told to trust.
//
// Everything else is stock `next start`: same handler, same PORT and HOSTNAME,
// so the container health check and the compose file are unchanged.
import http from "node:http";
import next from "next";

const port = Number(process.env.PORT || 3100);
const hostname = process.env.HOSTNAME || "0.0.0.0";
const dev = process.env.NODE_ENV !== "production";

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

await app.prepare();

const server = http.createServer((req, res) => {
  req.headers["x-peer-address"] = req.socket.remoteAddress || "";
  handle(req, res);
});

server.listen(port, hostname, () => {
  console.log(`> console ready on http://${hostname}:${port}`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

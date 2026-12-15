"use strict";
/** Start the Flashscore Scraper API (port of run.py).
 *
 *     npm start             # http://localhost:8000
 *     PORT=9000 npm start   # another port
 *
 * Then:  curl "http://localhost:8000/matches?sport=football"
 */

const http = require("http");
const { config } = require("./src/config");
const { handle } = require("./src/routes");

function queryOf(url) {
  const query = {};
  for (const [key, value] of url.searchParams.entries()) {
    query[key] = value; // last occurrence wins, like bottle's .getunicode()
  }
  return query;
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "bad request url" }));
    return;
  }
  const ctx = {
    host: req.headers.host || `localhost:${config.PORT}`,
    scheme: req.headers["x-forwarded-proto"] || "http",
  };
  let out;
  try {
    out = await handle(req.method, url.pathname, queryOf(url), ctx);
  } catch (e) {
    out = { status: 500, body: { error: `internal error: ${e.message}` } };
  }
  if (out == null) {
    out = { status: 404, body: { error: `no such endpoint: ${url.pathname}` } };
  }
  const body = JSON.stringify(out.body);
  res.writeHead(out.status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
});

server.listen(config.PORT, "0.0.0.0", () => {
  console.log(`Flashscore Scraper listening on http://localhost:${config.PORT}/`);
  console.log(`Try:  curl "http://localhost:${config.PORT}/matches?sport=football"`);
});

process.on("SIGINT", () => {
  server.close(() => process.exit(0));
});

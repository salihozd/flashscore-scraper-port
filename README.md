# ⚽ Flashscore Scraper — Node.js Port

> **This repository is an unofficial Node.js port of
> [omkarcloud/flashscore-scraper](https://github.com/omkarcloud/flashscore-scraper).**
> All credit and copyright for the original Python project belong to
> [Omkar Cloud](https://www.omkar.cloud) (MIT). This port keeps the same 50
> endpoints, the same JSON output shape and the same error semantics, and
> makes the scraper run on Node 18+.

Flashscore Scraper is a free, open-source tool that pulls **unlimited live
scores and detailed sports data** from [flashscore.com](https://www.flashscore.com)
— no API key, no browser, no proxies required.

## 🚀 Quick Start

```bash
npm install
npm start                      # http://localhost:8000
```

```bash
curl "http://localhost:8000/matches?sport=football"
curl "http://localhost:8000/matches/details?match=GCxZ2uHc"
curl "http://localhost:8000/tournaments/standings?tournament=/football/spain/laliga/"
```

Every endpoint is also served under the `/flashscore` prefix
(`/flashscore/matches` = `/matches`), so code generated against the RapidAPI
playground runs unchanged once the host is swapped to your local server.

| Environment variable | Default | Description |
|---|---|---|
| `PORT` | `8000` | Port the API listens on |
| `FLASHSCORE_PROXY` | — | `http://user:pass@host:port` proxy (rarely needed) |

## ✨ What You Get

| Area | Endpoints |
|---|---|
| Live scores | `/matches`, `/matches/live`, `/matches/live-updates` — 37 sports, day offsets, timezone support |
| Match detail | `/matches/details`, `summary`, `statistics`, `lineups`, `commentary`, `h2h`, `report` |
| Odds | `/matches/odds` — 20+ bookmakers, opening and current prices per market |
| Competitions | `/tournaments/standings`, `results`, `fixtures`, `draw`, `top-scorers`, `archive`, `seasons` |
| Teams | `/teams/details`, `squad`, `results`, `fixtures`, `transfers`, `standings` |
| Players | `/players/details`, `career`, `transfers`, `injuries` |
| Rankings & news | `/rankings`, `/rankings/data`, `/news`, `/news/article` |
| Catalogue & search | `/sports`, `/countries`, `/tournaments`, `/search`, `/resolve` |

For the full parameter documentation, see the original project's
[README](https://github.com/omkarcloud/flashscore-scraper) and its
[playground](https://best-flashscore-scraper-free-1000-calls.p.rapidapi.com) —
parameter names and behavior are identical here.

## 🏗️ Port Architecture

The original Python codebase (~6.5k lines) was translated to JavaScript with
behavior preserved one-for-one:

| Original (Python) | This port (Node.js) |
|---|---|
| Bottle + Cheroot | `node:http` (`server.js`) |
| curl_cffi (Chrome TLS impersonation) | `undici` — verified live: Flashscore runs no bot protection |
| BeautifulSoup + lxml | `cheerio` |
| marshmallow schemas | `src/schemas.js` + `src/route_schemas.js` |
| ThreadPoolExecutor | Promise-based `runParallel` (deadlock-free nested fan-out) |
| `x-fsign` feed token | single-flight automatic rotation (`src/fetch.js`) |

```
server.js              HTTP server
src/
  fetch.js             transport: feed / GraphQL / search / pages + retry
  parsers.js           "~¬÷" wire format + scalar normalization
  match_rows.js        match row parsing
  html.js              cheerio HTML helpers
  refs.js              ID / link resolution + reference tables
  lookup.js            cached page-based id resolution
  routes.js            50 endpoints + error mapping (400/404/502)
  matches.js           match endpoints (largest module)
  tournaments.js       competition endpoints
  teams.js             team endpoints
  players.js           player endpoints
  misc.js              rankings / news endpoints
  discovery.js         catalogue / search
test/smoke_fetch.js    live smoke test for the transport layer
```

The Python sources (`*.py`, `flashscore/`, `scraper_utils/`) are kept in this
repository as **reference documentation** for the port; the Node app does
not use them.

## ⚠️ Differences from the Original

1. **No TLS fingerprint impersonation** — the Python original's curl_cffi
   `impersonate=chrome` was not ported; live testing showed Flashscore does
   not require it. If you ever start seeing 403/429 responses, set
   `FLASHSCORE_PROXY`.
2. **No response cache** — the in-process response cache of the Python
   version was not ported; id contexts (`src/lookup.js`) are cached with a
   300-second TTL. Cache at the CDN / reverse-proxy layer for heavy traffic.
3. The port is **not kept in sync** with the upstream repository — new
   upstream features must be ported manually.

## 🚢 Deployment

See **[DEPLOYING.md](DEPLOYING.md)** for Codex Sites instructions, a Docker
recipe (Cloud Run / Fly.io / Railway) and CORS notes.

## 📄 License & Credits

- Original project: **[omkarcloud/flashscore-scraper](https://github.com/omkarcloud/flashscore-scraper)**
  by [Omkar Cloud](https://www.omkar.cloud) 🙏
- This port is distributed under the same **MIT** license (see [LICENSE](LICENSE)).
- Flashscore is a trademark of LiveSport Media s.r.o.; this project is not
  affiliated with Flashscore. Review the site's terms of use before relying
  on its data.


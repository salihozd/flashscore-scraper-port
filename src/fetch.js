"use strict";
/** Flashscore transport (port of flashscore/fetch.py): plain fetch with
 * browser-like headers. No browser, no cookies, no proxy needed (the Python
 * original used curl_cffi for Chrome TLS impersonation; Flashscore runs no
 * bot protection, so plain HTTPS works).
 *
 * Four upstream surfaces, all open:
 *   FEED   https://global.flashscore.ninja/2/x/feed/<name>  (needs x-fsign)
 *   GQL    https://2.ds.lsapp.eu/pq_graphql?_hash=<hash>&...  (persisted queries)
 *   SEARCH https://s.livesport.services/api/v2/search/
 *   HTML   https://www.flashscore.com/...  (server-rendered pages)
 */

const undici = require("undici");
const { config, flashscoreProxy, siteAcceptLanguage } = require("./config");
const { UpstreamError, Blocked, BadRequest, NotFound } = require("./errors");

const SITE = "https://www.flashscore.com";
const FEED = "https://global.flashscore.ninja/2/x/feed/";
const GQL = "https://2.ds.lsapp.eu/pq_graphql";
const ODDS_GQL = "https://global.ds.lsapp.eu/odds/pq_graphql";
const SEARCH = "https://s.livesport.services/api/v2/search/";

// Bodies that mean "this entity has no data for this tab" rather than an error.
const EMPTY_BODIES = ["", "0", "A1÷¬~"];

const FEED_HEADERS = {
  accept: "*/*",
  "accept-language": siteAcceptLanguage(),
  referer: SITE + "/",
  origin: SITE,
};
const JSON_HEADERS = {
  accept: "*/*",
  "accept-language": siteAcceptLanguage(),
  referer: SITE + "/",
  origin: SITE,
};
const PAGE_HEADERS = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "accept-language": siteAcceptLanguage(),
  "upgrade-insecure-requests": "1",
};

class FlashscoreUpstreamError extends UpstreamError {}
class FlashscoreBlocked extends Blocked {}
class FlashscoreBadRequest extends BadRequest {}
class FlashscoreNotFound extends NotFound {}

function _name(e) {
  return (e && e.name) || "Error";
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- dispatcher ------------------------------------------------------------------
// One keep-alive dispatcher (an Agent, or a ProxyAgent behind
// FLASHSCORE_PROXY), recreated after FLASHSCORE_REQUESTS_PER_EXIT requests
// (0 = never). A failure drops it so a poisoned connection dies.

let _dispatcher = null;
let _used = 0;

function _dropDispatcher() {
  const d = _dispatcher;
  _dispatcher = null;
  if (d) {
    try { d.close(); } catch { /* let it go */ }
  }
}

function _getDispatcher() {
  if (_dispatcher == null) {
    const proxy = flashscoreProxy();
    _dispatcher = proxy
      ? new undici.ProxyAgent({ uri: proxy })
      : new undici.Agent({ connections: 64, keepAliveTimeout: 30_000 });
    _used = 0;
  }
  _used += 1;
  if (config.FLASHSCORE_REQUESTS_PER_EXIT && _used >= config.FLASHSCORE_REQUESTS_PER_EXIT) {
    _dropDispatcher();
  }
  return _dispatcher;
}

function _buildUrl(url, params) {
  if (!params) return url;
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null) continue;
    search.append(k, typeof v === "boolean" ? String(v) : String(v));
  }
  const qs = search.toString();
  return qs ? `${url}?${qs}` : url;
}

async function _get(url, { params = null, headers, timeout, label }) {
  _getDispatcher();
  const target = _buildUrl(url, params);
  try {
    const resp = await undici.fetch(target, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(timeout * 1000),
      dispatcher: _dispatcher,
    });
    const text = await resp.text();
    return { status: resp.status, url: resp.url || target, text };
  } catch (e) {
    throw new FlashscoreUpstreamError(`request failed: ${_name(e)}: ${e.message}`);
  } finally {
    if (config.FLASHSCORE_REQUESTS_PER_EXIT && _used >= config.FLASHSCORE_REQUESTS_PER_EXIT) {
      _dropDispatcher();
    }
  }
}

function _classify(resp, label) {
  const status = resp.status;
  if (status === 204) return;   // "nothing changed" — the live diff feeds
  if (status === 404) throw new FlashscoreNotFound(`${label} not found`);
  if (status === 401 || status === 403 || status === 429) {
    throw new FlashscoreBlocked(`HTTP ${status} on ${label}`);
  }
  if (status === 400) throw new FlashscoreBadRequest(`upstream rejected ${label}`);
  if (status >= 500 || status !== 200) {
    throw new FlashscoreUpstreamError(`HTTP ${status} on ${label}`);
  }
}

/** Shared retry policy: transport errors drop the dispatcher and back off.
 * `onUnauthorized` runs once before the final attempt of a Blocked loop. */
async function _retrying(fn, { onUnauthorized = null } = {}) {
  let last = null;
  let refreshed = false;
  for (let attempt = 1; attempt <= config.MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof FlashscoreBlocked) {
        last = e;
        _dropDispatcher();
        if (onUnauthorized && !refreshed) {
          refreshed = true;
          await onUnauthorized();
        }
      } else if (e instanceof FlashscoreUpstreamError) {
        last = e;
        _dropDispatcher();
      } else {
        throw e;
      }
    }
    if (attempt < config.MAX_RETRIES) {
      await sleep(config.RETRY_BACKOFF * attempt * 1000);
    }
  }
  throw last;
}

// ---- feed signature ---------------------------------------------------------------
// The feed host answers 401 without `x-fsign`. The token is a build constant
// printed in every page; a 401 re-reads it from the homepage. One refresh per
// 401 wave (single-flight) and at most one per SIGN_REFRESH_INTERVAL seconds.

const SIGN_RE = /feed_sign\s*[:=]\s*["']([A-Za-z0-9_-]{4,32})["']/;
const SIGN_REFRESH_INTERVAL = 30;

let _sign = config.FLASHSCORE_FEED_SIGN;
let _signRefreshedAt = 0;
let _signRefreshing = null;

async function _mintSign() {
  const resp = await _get(SITE + "/", { headers: PAGE_HEADERS, timeout: config.PAGE_TIMEOUT, label: "homepage" });
  _classify(resp, "homepage");
  const match = SIGN_RE.exec(resp.text || "");
  if (!match) throw new FlashscoreUpstreamError("feed_sign not found on the homepage");
  return match[1];
}

/** The current x-fsign value (the seed until a 401 ever rotates it). */
function feedSign() {
  return _sign;
}

async function _refreshSign() {
  const now = Date.now() / 1000;
  if (_signRefreshing) return _signRefreshing;
  if (now - _signRefreshedAt < SIGN_REFRESH_INTERVAL) return Promise.resolve(null);
  _signRefreshedAt = now;
  _signRefreshing = _mintSign()
    .then((fresh) => {
      if (fresh === _sign) return null;
      console.log(`flashscore: feed_sign rotated ${_sign} -> ${fresh}`);
      _sign = fresh;
      return fresh;
    })
    .catch((e) => {
      console.log(`flashscore: feed_sign refresh failed: ${_name(e)}: ${e.message}`);
      return null;
    })
    .finally(() => { _signRefreshing = null; });
  return _signRefreshing;
}

// ---- requests --------------------------------------------------------------------

/** GET one /x/feed/<name> -> its raw text. Returns "" for the upstream's
 * several ways of saying "nothing here". With optional=true a 404 also
 * returns "" (tabs that do not exist for a sport must not 404 the route). */
async function getFeed(name, { optional = false } = {}) {
  const url = FEED + name;
  const once = async () => {
    const headers = { ...FEED_HEADERS, "x-fsign": feedSign() };
    const resp = await _get(url, { headers, timeout: config.FEED_TIMEOUT, label: `feed ${name}` });
    return resp.text;
  };

  let text;
  try {
    text = await _retrying(once, { onUnauthorized: () => _refreshSign() });
  } catch (e) {
    if (e instanceof FlashscoreNotFound && optional) return "";
    throw e;
  }
  text = (text || "").trim();
  return EMPTY_BODIES.includes(text) ? "" : text;
}

function _jsonOf(text, label) {
  const body = text || "";
  const trimmed = body.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    // Varnish answers rejected persisted-query params with an HTML body —
    // treat HTML as a param error, not a block, so it is never retried.
    throw new FlashscoreBadRequest(`${label} returned HTML, not JSON ` +
      "(persisted-query parameters rejected)");
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new FlashscoreUpstreamError(`could not parse JSON from ${label}`);
  }
}

/** GET one persisted query. `params` is an explicit object — the upstream
 * rejects unknown keys with a 400 HTML page. */
async function getGraphql(hashName, params, { odds = false } = {}) {
  const url = odds ? ODDS_GQL : GQL;
  const query = { _hash: hashName, ...params };

  const once = async () => {
    const resp = await _get(url, { params: query, headers: JSON_HEADERS,
                                   timeout: config.JSON_TIMEOUT, label: `graphql ${hashName}` });
    return _jsonOf(resp.text, `graphql ${hashName}`);
  };

  const payload = await _retrying(once);
  if (payload && typeof payload === "object" && !Array.isArray(payload) &&
      payload.errors && !payload.data) {
    const message = (payload.errors[0] || {}).message;
    throw new FlashscoreBadRequest(message || `graphql ${hashName} failed`);
  }
  return (payload || {}).data || {};
}

/** Like getGraphql but a rejected/absent query yields {}. */
async function getGraphqlOptional(hashName, params, { odds = false } = {}) {
  try {
    return await getGraphql(hashName, params, { odds });
  } catch (e) {
    if (e instanceof FlashscoreBadRequest || e instanceof FlashscoreNotFound) return {};
    throw e;
  }
}

/** GET the autocomplete service -> a list of entity objects. */
async function getSearch(query, { typeIds, sportIds = null, languageId = 1 }) {
  const params = {
    q: query,
    "lang-id": languageId,
    "type-ids": typeIds.map(String).join(","),
    "project-id": 2,
    "project-type-id": 1,
  };
  if (sportIds && sportIds.length) {
    params["sport-ids"] = sportIds.map(String).join(",");
  }
  const once = async () => {
    const resp = await _get(SEARCH, { params, headers: JSON_HEADERS,
                                      timeout: config.JSON_TIMEOUT, label: "search" });
    return _jsonOf(resp.text, "search");
  };
  const payload = await _retrying(once);
  return Array.isArray(payload) ? payload : [];
}

/** GET one flashscore.com page -> HTML text. `expect` is a fragment the FINAL
 * url must still contain — the site answers some unknown ids with a 200
 * redirect to a landing page rather than a 404. */
async function getPage(path, { expect = null, optional = false } = {}) {
  const url = SITE + path;
  const once = async () => {
    const resp = await _get(url, { headers: PAGE_HEADERS, timeout: config.PAGE_TIMEOUT, label: path });
    const final = resp.url || "";
    if (expect && !final.includes(expect)) {
      throw new FlashscoreNotFound(`${path} not found`);
    }
    return resp.text;
  };
  try {
    return await _retrying(once);
  } catch (e) {
    if (e instanceof FlashscoreNotFound && optional) return "";
    throw e;
  }
}

// ---- parallelism ------------------------------------------------------------------

/** Run zero-arg async callables in parallel (at most FANOUT_WORKERS at a
 * time); results align with `fns`. The first failure (in `fns` order)
 * propagates once the callables already started have finished. Nested calls
 * use their own limiter, so a fan-out inside a fan-out cannot deadlock. */
async function runParallel(fns) {
  if (!fns.length) return [];
  if (fns.length === 1) return [await fns[0]()];
  const workers = Math.min(config.FANOUT_WORKERS, fns.length);
  const results = new Array(fns.length);
  const errors = new Array(fns.length);
  let next = 0;
  async function worker() {
    while (next < fns.length) {
      const index = next++;
      try {
        results[index] = await fns[index]();
      } catch (e) {
        errors[index] = e;
        next = fns.length; // stop starting new callables
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  for (const e of errors) {
    if (e) throw e; // the first failure in fns order
  }
  return results;
}

/** Run {key: callable} in parallel -> {key: result}, where a NotFound or
 * BadRequest for one key yields null instead of failing the whole set. */
async function gather(mapping) {
  const keys = Object.keys(mapping);
  const soft = (fn) => async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof FlashscoreNotFound || e instanceof FlashscoreBadRequest) return null;
      throw e;
    }
  };
  const results = await runParallel(keys.map((k) => soft(mapping[k])));
  const out = {};
  keys.forEach((k, i) => { out[k] = results[i]; });
  return out;
}

module.exports = {
  SITE, FEED, GQL, ODDS_GQL, SEARCH, EMPTY_BODIES,
  FEED_HEADERS, JSON_HEADERS, PAGE_HEADERS,
  FlashscoreUpstreamError, FlashscoreBlocked, FlashscoreBadRequest, FlashscoreNotFound,
  sleep, feedSign, getFeed, getGraphql, getGraphqlOptional, getSearch, getPage,
  runParallel, gather,
};



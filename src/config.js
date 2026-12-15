"use strict";
/** Configuration (port of config.py + flashscore/cache_config.py).
 * Everything can be set with an environment variable; defaults work out of
 * the box.
 *
 *   PORT              port the API listens on (default 8000)
 *   FLASHSCORE_PROXY  proxy URL for every request (default: none — direct)
 */

const os = require("os");

const config = {
  PORT: parseInt(process.env.PORT || "8000", 10),

  // Retry policy for transport errors and blocks (every request).
  MAX_RETRIES: 3,
  RETRY_BACKOFF: 2, // seconds, multiplied by the attempt number

  // Rotate the HTTP agent after this many requests. 0 keeps one agent for
  // the life of the process, which is what you want without a proxy.
  FLASHSCORE_REQUESTS_PER_EXIT: 0,

  // Flashscore's feed host answers 401 without the `x-fsign` header. The
  // value is a build constant printed in every page; fetch.js re-reads it
  // from the homepage if it ever stops working.
  FLASHSCORE_FEED_SIGN: "SW9D1eZo",

  FLASHSCORE_PROXY: process.env.FLASHSCORE_PROXY || null,

  // Upstream timeouts (seconds).
  FEED_TIMEOUT: 45,
  JSON_TIMEOUT: 45,
  PAGE_TIMEOUT: 60,

  // Parallel upstream calls for endpoints that stitch several.
  FANOUT_WORKERS: 4,

  // Cache TTLs per endpoint family (seconds). Live surfaces are short, a
  // finished match never changes, catalogues change once a season.
  CACHE: {
    MATCH_LIST: 30,
    LIVE: 15,
    MATCH_DETAIL: 60,
    MATCH_HEAVY: 180,
    MATCH_STATIC: 6 * 3600,
    STANDINGS: 30 * 60,
    FIXTURES: 30 * 60,
    TOURNAMENT: 12 * 3600,
    SEASONS: 7 * 86400,
    STANDINGS_TYPES: 86400,
    DRAW: 3 * 3600,
    TEAM: 12 * 3600,
    SQUAD: 12 * 3600,
    TRANSFERS: 12 * 3600,
    PLAYER: 12 * 3600,
    SPORTS: 5 * 60,
    CATALOGUE: 86400,
    SEARCH: 12 * 3600,
    RESOLVE: 86400,
    NEWS: 30 * 60,
    ARTICLE: 12 * 3600,
    RANKINGS: 12 * 3600,
  },
};

/** The proxy every request goes through, or null for direct egress. */
function flashscoreProxy() {
  return config.FLASHSCORE_PROXY;
}

/** Accept-Language every session announces. */
function siteAcceptLanguage() {
  return "en-US,en;q=0.9";
}

const cpus = Math.max(1, os.cpus().length);
const numThreads = 16;

module.exports = { config, flashscoreProxy, siteAcceptLanguage, cpus, numThreads };

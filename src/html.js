"use strict";
/** HTML helpers (port of the HTML half of flashscore/parsers.py), on cheerio
 * where the Python original used BeautifulSoup + lxml. */

const { load } = require("cheerio");
const P = require("./parsers");

/** A cheerio document of the page (the Python `soup()`). */
function soup(html) {
  return load(html || "");
}

/** The whitespace-collapsed text of one selected element, or null.
 * `sel` may be a cheerio selection or a document + selector pair. */
function textOf(element) {
  if (element == null) return null;
  const text = element.text == null ? String(element) : element.text();
  if (typeof text !== "string" || !text) return P.clean(text);
  // match soup.select_one(...).get_text(" ", strip=True)
  return P.clean(text.replace(/\s+/g, " "));
}

/** The JS object literal assigned right after `marker` in a page, as an
 * object. Brace-matched rather than regex-matched: these blobs embed JSON
 * strings containing braces. */
function jsObject(html, marker) {
  if (!html) return {};
  const start = html.indexOf(marker);
  if (start < 0) return {};
  const openBrace = html.indexOf("{", start);
  if (openBrace < 0) return {};
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = openBrace; index < html.length; index++) {
    const char = html[index];
    if (escaped) { escaped = false; continue; }
    if (char === "\\" && inString) { escaped = true; continue; }
    if (char === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(openBrace, index + 1));
        } catch {
          return {};
        }
      }
    }
  }
  return {};
}

/** The `window.environment = {...}` blob every page ships. */
function pageEnvironment(html) {
  return jsObject(html, "window.environment");
}

const FEED_BLOCK_RE = /cjs\.initialFeeds\[['"]([\w-]+)['"]\]\s*=\s*\{([^]*?)\n\s*\}/g;
const FEED_DATA_RE = /data:\s*`([^]*?)`/;

/** The `cjs.initialFeeds[...] = {data: `…`, allEventsCount: N, seasonId: N}`
 * blocks a league / team page embeds -> {name: {text, total_count, season_id}}. */
function initialFeeds(html) {
  const feeds = {};
  for (const block of String(html || "").matchAll(FEED_BLOCK_RE)) {
    const body = block[2];
    const data = FEED_DATA_RE.exec(body);
    const countMatch = /allEventsCount:\s*(\d+)/.exec(body);
    const seasonMatch = /seasonId:\s*(\d+)/.exec(body);
    feeds[block[1]] = {
      text: data ? data[1] : "",
      total_count: countMatch ? P.toInt(countMatch[1]) : null,
      season_id: seasonMatch ? P.toInt(seasonMatch[1]) : null,
    };
  }
  return feeds;
}

/** The `var league_archive_data = {"seasons":[…]}` blob a competition's
 * archive page ships. */
function archiveSeasons(html) {
  return jsObject(html, "league_archive_data").seasons || [];
}

module.exports = { soup, textOf, jsObject, pageEnvironment, initialFeeds, archiveSeasons };

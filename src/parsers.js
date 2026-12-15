"use strict";
/** Flashscore normalizers (port of flashscore/parsers.py): the site's two
 * wire formats ("~" records / "¬" pairs / "÷" key-value, and the nested
 * TS÷TYPE ... TE÷TYPE token stream) plus the scalar cleaners every endpoint
 * module shares. See the Python original for the full format documentation.
 */

const SITE = "https://www.flashscore.com";
const IMG_BASE = "https://static.flashscore.com/res/image/data/";

const SPLIT_RE = /[¬~]/;
const WS_RE = /\s+/;

// ---- wire format 1: flat records -------------------------------------------------

/** "~"-separated records of "¬"-separated KEY÷VALUE pairs -> [object].
 * Repeated keys inside one record keep the FIRST value. */
function parseRecords(text) {
  const out = [];
  for (const chunk of String(text || "").split("~")) {
    const record = {};
    for (const pair of chunk.split("¬")) {
      const sep = pair.indexOf("÷");
      if (sep === -1) continue;
      const key = pair.slice(0, sep);
      const value = pair.slice(sep + 1);
      if (!(key in record)) record[key] = value;
    }
    if (Object.keys(record).length) out.push(record);
  }
  return out;
}

// ---- wire format 2: nested TS/TE token stream ------------------------------------

/** TS/TE token stream -> a nested {type, props, prop_list, children} tree.
 * `props` maps a name to its LAST value; `prop_list` keeps every value.
 * Unbalanced TE tokens are ignored rather than raising. */
function parseTree(text) {
  const root = { type: "root", props: {}, prop_list: {}, children: [] };
  const stack = [root];
  let pending = null;
  for (const token of String(text || "").split(SPLIT_RE)) {
    const sep = token.indexOf("÷");
    if (sep === -1) continue;
    const key = token.slice(0, sep);
    const value = token.slice(sep + 1);
    const node = stack[stack.length - 1];
    if (key === "TS") {
      const child = { type: value, props: {}, prop_list: {}, children: [] };
      node.children.push(child);
      stack.push(child);
      pending = null;
    } else if (key === "TE") {
      if (stack.length > 1) stack.pop();
      pending = null;
    } else if (key === "PT") {
      pending = value;
    } else if (key === "PV") {
      if (pending !== null) {
        node.props[pending] = value;
        (node.prop_list[pending] = node.prop_list[pending] || []).push(value);
        pending = null;
      }
    } else {
      node.props[key] = value;
      (node.prop_list[key] = node.prop_list[key] || []).push(value);
    }
  }
  return root;
}

/** Depth-first walk returning every node whose type is in `wanted`. */
function iterNodes(node, wanted) {
  const found = [];
  function walk(n) {
    if (wanted.includes(n.type)) found.push(n);
    for (const child of n.children) walk(child);
  }
  walk(node);
  return found;
}

function firstNode(node, wanted) {
  return iterNodes(node, wanted)[0] || null;
}

// ---- scalars ---------------------------------------------------------------------

/** Collapse whitespace; "", "-", "?", "N/A" and dashes become null. */
function clean(value) {
  if (value == null) return null;
  const text = String(value).replace(/\xa0/g, " ").replace(WS_RE, " ").trim();
  if (["", "-", "–", "—", "?", "N/A", "n/a"].includes(text)) return null;
  return text;
}

/** Like clean() but "0" — the upstream's placeholder for "no entity" — also
 * becomes null. */
function cleanId(value) {
  const text = clean(value);
  return (text == null || text === "0") ? null : text;
}

/** "25" -> 25; "83 186" / "83,186" -> 83186; null otherwise. */
function toInt(value) {
  const text = clean(value);
  if (text == null) return null;
  const match = /-?\d[\d\s,.]*/.exec(text);
  if (!match) return null;
  let digits = match[0].replace(/[\s,]/g, "");
  const parts = digits.split(".");
  if (parts.length === 2 && parts[1].length === 3) digits = parts.join("");
  digits = digits.split(".")[0];
  const n = parseInt(digits, 10);
  return Number.isNaN(n) ? null : n;
}

/** "6.5" / "6,5" / "38%" -> number. */
function toFloat(value) {
  const text = clean(value);
  if (text == null) return null;
  const match = /-?\d+(?:[.,]\d+)?/.exec(text);
  if (!match) return null;
  const n = parseFloat(match[0].replace(",", "."));
  return Number.isNaN(n) ? null : n;
}

/** The feed's truthiness: "1"/"y"/"true" -> true, "0"/""/absent -> false. */
function toBool(value) {
  if (value == null) return false;
  return ["1", "y", "yes", "true"].includes(String(value).trim().toLowerCase());
}

/** A unix timestamp (seconds) -> ISO-8601 UTC, or null for 0/absent. */
function timestamp(value) {
  const seconds = toInt(value);
  if (!seconds) return null;
  const d = new Date(seconds * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace(/\.\d+Z$/, "Z");
}

/** Same input as timestamp() -> the YYYY-MM-DD part only. */
function dateOf(value) {
  const iso = timestamp(value);
  return iso ? iso.slice(0, 10) : null;
}

/** "19.06.2002" / "2002-06-19" -> ISO date. */
function parseDate(text) {
  text = clean(text);
  if (!text) return null;
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return iso[0];
  const dot = /(\d{1,2})[./](\d{1,2})[./](\d{4})/.exec(text);
  if (dot) {
    const [, day, month, year] = dot;
    return `${year}-${String(parseInt(month, 10)).padStart(2, "0")}-${String(parseInt(day, 10)).padStart(2, "0")}`;
  }
  return null;
}

// ---- money / links / images -----------------------------------------------------------

/** Flashscore prints compact euros: "€85.1m", "€3.0m", "€500k" ->
 * {amount, currency} in whole units, or null. */
function money(text) {
  text = clean(text);
  if (!text) return null;
  const match = /([€£$])\s*(-?[\d.,]+)\s*(bn|m|k)?/i.exec(text);
  if (!match) return null;
  const [, symbol, number, scale] = match;
  let amount = parseFloat(number.replace(/,/g, ""));
  if (Number.isNaN(amount)) return null;
  amount *= { bn: 1e9, m: 1e6, k: 1e3 }[(scale || "").toLowerCase()] || 1;
  const currency = { "€": "EUR", "£": "GBP", "$": "USD" }[symbol] || "EUR";
  return { amount: Math.round(amount), currency };
}

/** A site-relative path -> an absolute flashscore.com URL (canonical
 * trailing-slash form). */
function link(path) {
  path = clean(path);
  if (!path) return null;
  if (!path.startsWith("http://") && !path.startsWith("https://")) {
    path = SITE + (path.startsWith("/") ? "" : "/") + path;
  }
  if (path.includes("?") || path.includes("#") ||
      path.split("/").pop().includes(".")) {
    return path; // a query, a fragment or a file — leave it alone
  }
  return path.endsWith("/") ? path : path + "/";
}

/** An image token from a feed ("A7kHoxZA-ttfpEDUq.png") -> absolute URL.
 * Gender words and flag tokens are not URLs and become null. */
function image(path) {
  path = clean(path);
  if (!path) return null;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (!/\.(png|jpg|jpeg|webp|svg)$/.test(path)) return null;
  if (path.startsWith("/")) return SITE + path;
  return IMG_BASE + path;
}

function matchLink(matchId) {
  return matchId ? `${SITE}/match/${matchId}/` : null;
}

/** Flashscore serves a team page ONLY at /team/<slug>/<id>/ and 404s any other
 * spelling, so a link is emitted only when the slug is known. */
function teamLink(teamId, slug = null) {
  if (!teamId || !slug) return null;
  return `${SITE}/team/${slug}/${teamId}/`;
}

/** Same rule as teamLink: no slug, no link. */
function playerLink(playerId, slug = null) {
  if (!playerId || !slug) return null;
  return `${SITE}/player/${slug}/${playerId}/`;
}

// ---- entity refs -------------------------------------------------------------------------

/** {id, name, short_name, link, logo} — the one team shape used everywhere. */
function teamRef(teamId, name = null, { slug = null, logo = null, shortName = null, linkPath = null } = {}) {
  teamId = clean(teamId);
  name = clean(name);
  if (!teamId && !name) return null;
  return {
    id: teamId,
    name,
    short_name: clean(shortName),
    link: linkPath ? link(linkPath) : teamLink(teamId, slug),
    logo: image(logo),
  };
}

function playerRef(playerId, name = null, { slug = null, imagePath = null, linkPath = null } = {}) {
  playerId = clean(playerId);
  name = clean(name);
  if (!playerId && !name) return null;
  return {
    id: playerId,
    name,
    link: linkPath ? link(linkPath) : playerLink(playerId, slug),
    image: image(imagePath),
  };
}

function countryRef(countryId, name = null) {
  countryId = toInt(countryId);
  name = clean(name);
  if (countryId == null && !name) return null;
  return { id: countryId, name };
}

/** A competition header record (the `Z*` keys) -> the competition shape.
 * `ZA` is "COUNTRY: Name", so the display name is split off its category. */
function competitionRef(header) {
  if (!header) return null;
  const display = clean(header.ZA) || "";
  let category = clean(header.ZAF) || clean(header.ZY);
  let name = display;
  if (display.includes(":")) {
    const [prefix, rest] = display.split(/:(.+)/);
    if (category && prefix.trim().toLowerCase() === category.trim().toLowerCase()) {
      name = rest.trim();
    } else if (!category) {
      category = prefix.trim();
      name = rest.trim();
    } else {
      name = rest.trim();
    }
  }
  return {
    id: cleanId(header.ZE),
    stage_id: cleanId(header.ZC),
    template_id: cleanId(header.ZEE),
    name: clean(name),
    display_name: clean(display),
    category: clean(category),
    link: link(header.ZL),
    logo: image(header.OAJ),
    country: countryRef(header.ZB, header.ZY),
  };
}

module.exports = {
  SITE, IMG_BASE,
  parseRecords, parseTree, iterNodes, firstNode,
  clean, cleanId, toInt, toFloat, toBool, timestamp, dateOf, parseDate,
  money, link, image, matchLink, teamLink, playerLink,
  teamRef, playerRef, countryRef, competitionRef,
};


"use strict";
/** Id resolution for the refs that need more than the caller can type
 * (port of flashscore/lookup.py). All functions are async here — the Python
 * original was synchronous behind a thread pool.
 *
 *   * a TEAM's sport id and slug — read off the entity's own page / feed
 *   * a COMPETITION's (tournament_id, stage_id) pair per season, plus the
 *     NUMERIC season id that tr_/tf_ pagination feeds take
 *
 * Both resolvers return a small object and are cached in-process with a TTL.
 */

const P = require("./parsers");
const H = require("./html");
const { ValueError } = require("./errors");
const F = require("./fetch");

const CACHE_LIMIT = 512;
const CONTEXT_TTL = 300; // seconds

const _slugs = new Map();
const _teams = new Map();
const _tournaments = new Map();

function _now() {
  return Date.now() / 1000;
}

function _recall(store, key, ttl = null) {
  const entry = store.get(key);
  if (!entry) return null;
  if (ttl != null && _now() - entry.stamp > ttl) return null;
  return entry.value;
}

function _remember(store, key, value, ttl = null) {
  const now = _now();
  if (ttl != null) {
    for (const [k, entry] of store.entries()) {
      if (now - entry.stamp > ttl) store.delete(k);
    }
  }
  if (store.size >= CACHE_LIMIT) store.clear();
  store.set(key, { stamp: now, value });
  return value;
}

const _id = (ref) => (ref && typeof ref === "object" ? ref.id : ref);
const _slug = (ref) => (ref && typeof ref === "object" ? (ref.slug || null) : null);

// ---- teams ------------------------------------------------------------------------

const TEAM_SLUG_RE = /\/team\/([a-z0-9-]+)\/([A-Za-z0-9]{6,10})\//g;

/** The URL slug a team page needs. Flashscore 404s a wrong slug, and no feed
 * maps an id to one directly — but the team's own transfer feed (`tetr_`,
 * keyed on the id alone) prints the canonical /team/<slug>/<id>/ path in
 * every row, so it doubles as the resolver. */
async function teamSlug(ref) {
  const teamId = _id(ref);
  const slug = _slug(ref);
  if (slug) return slug;
  const cached = _recall(_slugs, teamId);
  if (cached != null) return cached;
  const text = await F.getFeed(`tetr_${teamId}_1_1`, { optional: true });
  for (const match of String(text || "").matchAll(TEAM_SLUG_RE)) {
    if (match[2] === teamId) {
      return _remember(_slugs, teamId, match[1]);
    }
  }
  throw new F.FlashscoreNotFound(`team ${teamId} not found`);
}

/** One team page as HTML, addressed by its canonical /team/<slug>/<id>/. */
async function teamPage(ref, { tab = "" } = {}) {
  const teamId = _id(ref);
  const path = `/team/${await teamSlug(ref)}/${teamId}/${tab}`.replace(/\/+$/, "") + "/";
  return F.getPage(path, { expect: teamId });
}

/** {id, sport_id, name, country, logo, venue, feeds, stages, seasons, slug}
 * for a team, from its page (cached CONTEXT_TTL seconds). */
async function teamContext(ref) {
  const teamId = _id(ref);
  const cached = _recall(_teams, teamId, CONTEXT_TTL);
  if (cached != null) return cached;
  const html = await teamPage(ref);
  const environment = H.pageEnvironment(html);
  const $ = H.soup(html);
  const heading = $("div.container__heading");
  const name = H.textOf($("[class*=heading__name]").first());
  let logo = $("[class*=heading__logo] img").first();
  if (!logo.length) logo = $("[class*=heading] img").first();
  let country = null;
  if (heading.length) {
    let crumbs = heading.find("a").map((i, a) => P.clean($(a).text())).get();
    crumbs = crumbs.filter((c) => c && c !== name);
    country = crumbs.length ? crumbs[crumbs.length - 1] : null;
  }
  const stages = ((environment.stages_group || {}).stages) || [];
  const context = {
    id: teamId,
    sport_id: P.toInt(environment.sport_id),
    name,
    country,
    logo: logo.length ? logo.attr("src") : null,
    venue: _venue($),
    feeds: H.initialFeeds(html),
    stages: stages.map((s) => ({
      id: P.cleanId(s.id), name: P.clean(s.name),
      type: P.clean(s.statsType), country_id: P.toInt(s.countryId),
    })),
    seasons: _seasons(environment),
  };
  if (!context.sport_id) {
    throw new F.FlashscoreNotFound(`team ${teamId} not found`);
  }
  context.slug = await teamSlug(ref);
  return _remember(_teams, teamId, context, CONTEXT_TTL);
}

/** One player page as HTML, addressed by /player/<slug>/<id>/. Unlike teams,
 * nothing upstream maps a player id to its slug, so a bare id cannot reach
 * this page — the full link is required. */
async function playerPage(ref, { tab = "" } = {}) {
  const playerId = _id(ref);
  const slug = _slug(ref);
  if (!slug) {
    throw new ValueError(
      `player must be a full flashscore.com player link for this endpoint ` +
      `(e.g. https://www.flashscore.com/player/mendes-nuno/${playerId}/) — ` +
      "Flashscore rejects a player page whose URL slug is missing or wrong, " +
      "and publishes no id-to-slug lookup. Every player in this API's " +
      "responses carries its `link`.");
  }
  const path = `/player/${slug}/${playerId}/${tab}`.replace(/\/+$/, "") + "/";
  return F.getPage(path, { expect: playerId });
}

/** "Stadium: Estadio Santiago Bernabéu (Madrid) Capacity: 83 186" ->
 * {name, city, capacity}. Absent for most non-football teams. */
function _venue($) {
  for (const block of $("[class*=heading__info]").toArray()) {
    const text = H.textOf($(block)) || "";
    if (!text.includes("Stadium") && !text.includes("Capacity")) continue;
    let name = null;
    let city = null;
    let stadiumPart = text.split("Capacity")[0];
    stadiumPart = stadiumPart.includes(":")
      ? stadiumPart.split(":").slice(1).join(":").trim()
      : stadiumPart;
    if (stadiumPart.includes("(")) {
      name = stadiumPart.slice(0, stadiumPart.indexOf("(")).trim() || null;
      const rest = stadiumPart.slice(stadiumPart.indexOf("(") + 1);
      city = rest.replace(/[)\s]+$/, "").trim() || null;
    } else {
      name = P.clean(stadiumPart);
    }
    let capacity = null;
    if (text.includes("Capacity")) {
      capacity = P.toInt(text.split("Capacity").slice(1).join("Capacity"));
    }
    if (name || capacity) return { name, city, capacity };
  }
  return null;
}

async function teamSport(teamId) {
  return (await teamContext(teamId)).sport_id;
}

// ---- competitions -------------------------------------------------------------------

/** One competition page as HTML. `path` is the league path from refs
 * (/football/spain/laliga/); `tab` adds results/fixtures/archive. */
async function tournamentPage(path, { tab = "" } = {}) {
  const full = path.replace(/\/+$/, "") + "/" + (tab.replace(/^\/+|\/+$/g, "") ? tab.replace(/^\/+|\/+$/g, "") + "/" : "");
  const marker = path.replace(/\/+$/, "").split("/").pop();
  return F.getPage(full, { expect: marker });
}

/** Everything the competition routes need, from one page fetch:
 *   {path, sport_id, country_id, tournament_id, stage_id, template_id,
 *    season_id, season_name, name, seasons, stages, feeds}
 * A ref carrying an explicit <tournament_id>:<stage_id> pair skips the page. */
async function tournamentContext(ref) {
  const path = ref && ref.path;
  if (!path) return idsOnly(ref);
  const cached = _recall(_tournaments, path, CONTEXT_TTL);
  if (cached != null) return cached;
  const html = await tournamentPage(path);
  const environment = H.pageEnvironment(html);
  const feeds = H.initialFeeds(html);
  const stages = (environment.stages_group || {}).stages || [];
  const seasons = _seasons(environment);
  const selected = P.toInt(environment.selected_season_id) || 0;
  const current = (selected >= 0 && selected < seasons.length)
    ? seasons[selected]
    : (seasons.length ? seasons[0] : {});
  let seasonId = null;
  let templateId = null;
  for (const name of ["results", "fixtures"]) {
    const block = feeds[name] || {};
    seasonId = seasonId || block.season_id;
    if (!templateId && block.text) {
      const header = P.parseRecords(block.text).find((r) => "ZEE" in r);
      if (header) templateId = P.cleanId(header.ZEE);
    }
  }
  const $ = H.soup(html);
  const context = {
    path,
    sport_id: P.toInt(environment.sport_id),
    country_id: stages.length ? P.toInt(stages[0].countryId) : null,
    tournament_id: current.tournament_id,
    stage_id: current.stage_id || (stages.length ? P.cleanId(stages[0].id) : null),
    template_id: templateId,
    season_id: seasonId,
    season_name: current.name,
    name: H.textOf($("[class*=heading__name]").first()),
    seasons,
    stages: stages.map((s) => ({
      id: P.cleanId(s.id), name: P.clean(s.name), type: P.clean(s.statsType),
    })),
    feeds,
  };
  if (!context.sport_id) {
    throw new F.FlashscoreNotFound(`competition ${path} not found`);
  }
  return _remember(_tournaments, path, context, CONTEXT_TTL);
}

/** `season_list` entries look like
 * {"id": 0, "name": "2026/2027", "pathname": "/standings/QeI1Oeyi/dWdJXP6U/"}
 * — the pathname is where the (tournament_id, stage_id) pair lives. */
function _seasons(environment) {
  const out = [];
  for (const entry of environment.season_list || []) {
    const parts = String(entry.pathname || "").split("/").filter(Boolean);
    const ids = parts.filter((p) => p.length === 8 && /^[A-Za-z0-9]+$/.test(p));
    out.push({
      name: P.clean(entry.name),
      tournament_id: ids.length > 0 ? ids[0] : null,
      stage_id: ids.length > 1 ? ids[1] : null,
    });
  }
  return out;
}

/** A context holding just the id pair a caller supplied — enough for the
 * feeds keyed on (tournament_id, stage_id) and nothing else. */
function idsOnly(ref) {
  return {
    path: null, sport_id: null, country_id: null,
    tournament_id: ref && ref.tournament_id, stage_id: ref && ref.stage_id,
    template_id: null, season_id: null, season_name: null,
    name: null, seasons: [], stages: [], feeds: {},
  };
}

/** Raise a helpful 400 when a caller passed an id pair to an endpoint that
 * needs the page-derived ids (or vice versa). */
function requirePair(context, what = "this endpoint") {
  if (!context.tournament_id || !context.stage_id) {
    throw new ValueError(`${what} needs a competition link ` +
      "(e.g. /football/spain/laliga/) or a <tournament_id>:<stage_id> pair");
  }
  return context;
}

function requirePaginationIds(context) {
  if (!context.template_id || !context.season_id) {
    throw new ValueError("this endpoint needs a competition LINK " +
      "(e.g. /football/spain/laliga/) — an id pair does not carry the " +
      "template and season numbers its pages are keyed on");
  }
  return context;
}

module.exports = {
  teamSlug, teamPage, teamContext, playerPage, teamSport, _venue,
  tournamentPage, tournamentContext, _seasons, idsOnly,
  requirePair, requirePaginationIds,
};


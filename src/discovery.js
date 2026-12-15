"use strict";
/** Discovery endpoints (port of flashscore/discovery.py) — the catalogue
 * layer the competing Flashscore APIs leave out: what sports exist, what
 * countries and competitions each has, and free-text search over teams,
 * players and competitions.
 *
 * Search runs against s.livesport.services, the same autocomplete the site's
 * own search box uses: plain JSON, no auth, and it returns the ids and slugs
 * every other endpoint here takes.
 */

const L = require("./lookup");
const P = require("./parsers");
const refs = require("./refs");
const F = require("./fetch");
const H = require("./html");
const { ValueError } = require("./errors");

// A country page prints `country_id: 176` rather than a window.environment blob.
const COUNTRY_ID_RE = /country_id['"]?\s*[:=]\s*['"]?(\d+)/;

// Python `sorted(key=...)` on strings: plain codepoint comparison.
function _cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Every sport, with today's scheduled and live counts.
 *
 * The id/slug table is static (probed live: each /<slug>/ page prints its
 * own sportId); `mc_` supplies the counters. */
async function getSports() {
  const text = await F.getFeed("mc_5.5", { optional: true });
  const counts = {};
  for (const record of P.parseRecords(text)) {
    const sportId = P.toInt(record.SA);
    if (sportId == null) {
      continue;
    }
    counts[sportId] = { event_count: P.toInt(record.EC), live_count: P.toInt(record.LC) };
  }
  const sports = [];
  for (const sportId of Object.keys(refs.SPORTS).map(Number).sort((a, b) => a - b)) {
    const entry = refs.sportRef(sportId);
    entry.link = P.link(`/${refs.SPORTS[sportId]}/`);
    Object.assign(entry, counts[sportId] || { event_count: null, live_count: null });
    sports.push(entry);
  }
  return { count: sports.length, sports };
}

/** Every country that has competitions in this sport, from the sport
 * page's own country menu. */
async function getCountries({ sport } = {}) {
  const sportId = refs.resolveSport(sport);
  const slug = refs.sportSlug(sportId);
  // 2026-10-06: /football/ now 200-redirects to the homepage (football is
  // the site's default sport; the page and its country menu are the same),
  // so the final-url check must not demand the slug for it.
  const html = await F.getPage(`/${slug}/`, { expect: slug === "football" ? null : slug });
  const $ = H.soup(html);
  const seen = {};
  for (const anchor of $(`a[href^='/${slug}/']`).toArray()) {
    const el = $(anchor);
    const href = el.attr("href") || "";
    const parts = href.split("/").filter(Boolean);
    if (parts.length !== 2) {              // /<sport>/<country>/ only
      continue;
    }
    const countrySlug = parts[1];
    const name = H.textOf(el);
    if (!name || countrySlug in seen) {
      continue;
    }
    seen[countrySlug] = { name, slug: countrySlug,
                          link: P.link(`/${slug}/${countrySlug}/`) };
  }
  const countries = Object.values(seen).sort((a, b) => _cmp(a.name, b.name));
  return { sport: refs.sportRef(sportId), count: countries.length,
           countries };
}

/** Every competition of one country in one sport, with the ids the
 * tournament endpoints take.
 *
 * The country page's day feed (`c_`) names each competition with its
 * tournament, stage and template ids, so this is a catalogue AND a
 * resolver. */
async function getTournaments({ sport, country } = {}) {
  const sportId = refs.resolveSport(sport);
  const slug = refs.sportSlug(sportId);
  const countrySlug = _countrySlug(country);
  const html = await F.getPage(`/${slug}/${countrySlug}/`, { expect: countrySlug });
  const $ = H.soup(html);
  const fromMenu = {};
  for (const anchor of $(`a[href^='/${slug}/${countrySlug}/']`).toArray()) {
    const el = $(anchor);
    const href = el.attr("href") || "";
    const parts = href.split("/").filter(Boolean);
    if (parts.length !== 3) {
      continue;
    }
    const name = H.textOf(el);
    if (name && !(parts[2] in fromMenu)) {
      fromMenu[parts[2]] = { name, slug: parts[2],
                             link: P.link(`/${slug}/${countrySlug}/${parts[2]}/`) };
    }
  }
  // A country page ships no `window.environment`; its numeric country id is
  // printed as a bare `country_id` assignment instead.
  let countryId = null;
  const match = COUNTRY_ID_RE.exec(html || "");
  if (match) {
    countryId = P.toInt(match[1]);
  }
  if (countryId == null) {
    const environment = H.pageEnvironment(html);
    const stages = ((environment.stages_group || {}).stages) || [];
    if (stages.length) {
      countryId = P.toInt(stages[0].countryId);
    }
  }
  if (countryId) {
    const text = await F.getFeed(`c_${sportId}_${countryId}_5_en_y_1`, { optional: true });
    for (const record of P.parseRecords(text)) {
      if (!("ZA" in record)) {
        continue;
      }
      const competition = P.competitionRef(record);
      const path = String(record.ZL || "").split("/").filter(Boolean);
      const key = path.length >= 3 ? path[2] : null;
      if (key && key in fromMenu) {
        Object.assign(fromMenu[key], {
          id: competition.id, stage_id: competition.stage_id,
          template_id: competition.template_id,
          reference: competition.id && competition.stage_id
            ? `${competition.id}:${competition.stage_id}`
            : null,
          logo: competition.logo,
        });
      } else if (key) {
        competition.slug = key;
        competition.reference = (competition.id && competition.stage_id
          ? `${competition.id}:${competition.stage_id}`
          : null);
        fromMenu[key] = competition;
      }
    }
  }
  const tournaments = Object.values(fromMenu)
    .sort((a, b) => _cmp(a.name || "", b.name || ""));
  return { sport: refs.sportRef(sportId), country: countrySlug,
           country_id: countryId, count: tournaments.length,
           tournaments };
}

/** A country name, slug or flashscore link -> the URL slug. */
function _countrySlug(country) {
  const value = String(country || "").trim();
  if (!value) {
    throw new ValueError("country is required");
  }
  if (value.startsWith("http://") || value.startsWith("https://") || value.startsWith("/")) {
    const parts = value.split("/")
      .filter((p) => p && !p.includes("flashscore") && p !== "http:" && p !== "https:");
    if (parts.length >= 2) {
      return parts[1];           // /<sport>/<country>/
    }
    if (parts.length) {
      return parts[parts.length - 1];
    }
  }
  return value.toLowerCase().replace(/ /g, "-").replace(/_/g, "-");
}

/** Free-text search over teams, players and competitions.
 *
 * Returns the id AND the slug for each hit, which is what makes the rest
 * of the API reachable from a name alone — player endpoints in particular
 * need the slug, and this is the only place it can be looked up. */
async function search({ query, type = null, sport = null, limit = 20 } = {}) {
  let typeIds = Object.values(refs.SEARCH_TYPES);
  if (type) {
    const wanted = String(type).trim().toLowerCase();
    if (!(wanted in refs.SEARCH_TYPES)) {
      throw new ValueError(`type must be one of ${Object.keys(refs.SEARCH_TYPES).sort().join(", ")}`);
    }
    typeIds = [refs.SEARCH_TYPES[wanted]];
    if (wanted === "player") {
      typeIds.push(refs.SEARCH_TYPES["player-in-team"]);
    }
  }
  // The service's own `sport-ids` filter returns nothing for a single id
  // (verified: sport-ids=2 answers an empty list where the unfiltered call
  // returns 20 hits), so the sport is applied to the results instead.
  const wantedSport = sport ? refs.resolveSport(sport) : null;
  let rows = await F.getSearch(query, { typeIds });
  if (wantedSport) {
    rows = rows.filter((r) => P.toInt((r.sport || {}).id) === wantedSport);
  }
  const results = [];
  for (const row of rows.slice(0, Math.max(1, parseInt(limit || 20, 10)))) {
    const kind = refs.SEARCH_TYPE_NAMES[(row.type || {}).id] ?? null;
    const entityId = P.clean(row.id);
    const slug = P.clean(row.url);
    const sportId = P.toInt((row.sport || {}).id);
    results.push({
      id: entityId,
      type: kind === "player_in_team" ? "player" : kind,
      name: P.clean(row.name),
      slug: slug,
      link: _entityLink(kind, entityId, slug),
      sport: refs.sportRef(sportId),
      country: P.countryRef((row.defaultCountry || {}).id,
                            (row.defaultCountry || {}).name),
      gender: P.clean((row.gender || {}).name),
      image: P.image(row.images ? (row.images[0] || {}).path : null),
    });
  }
  return { query: query, count: results.length, results: results };
}

function _entityLink(kind, entityId, slug) {
  if (!entityId) {
    return null;
  }
  if (kind === "team") {
    // A guessed slug would be a dead link (parsers.teamLink).
    return P.teamLink(entityId, slug);
  }
  if (kind === "player" || kind === "player_in_team") {
    return slug ? P.link(`/player/${slug}/${entityId}/`) : null;
  }
  return null;
}

/** Turn any flashscore.com URL into the ids this API takes.
 *
 * Handy as a first call for callers holding a page URL: it says what kind
 * of entity that is, what id it has, and which endpoints accept it. */
async function resolve({ link } = {}) {
  const value = String(link || "").trim();
  if (!value) {
    throw new ValueError("link is required");
  }
  // The URL's own leading segment says what kind of page it is; trying the
  // resolvers in turn would let a player link match the team resolver,
  // since both are /<segment>/<slug>/<id>/.
  const segments = value.split("?")[0].split("/")
    .filter((p) => p && !p.includes("flashscore") && p !== "http:" && p !== "https:");
  const kindBySegment = { match: "match", team: "team", player: "player" };
  const kind = segments.length ? (kindBySegment[segments[0]] ?? null) : null;
  if (kind === "match" || (kind == null && refs.ID_RE.test(value))) {
    const matchId = refs.resolveMatch(value);
    return { type: "match", id: matchId, slug: null, reference: matchId,
             link: P.matchLink(matchId) };
  }
  if (kind === "team" || kind === "player") {
    let resolved = kind === "team" ? refs.resolveTeam(value) : refs.resolvePlayer(value);
    if (kind === "team" && !resolved.slug) {
      resolved = { id: resolved.id, slug: await L.teamSlug(resolved) };
    }
    return { type: kind, id: resolved.id, slug: resolved.slug ?? null,
             reference: resolved.id,
             link: _entityLink(kind, resolved.id, resolved.slug) };
  }
  let tournament;
  try {
    tournament = refs.resolveTournament(value);
  } catch (e) {
    if (e instanceof ValueError) {
      throw new ValueError("that does not look like a flashscore.com match, team, player "
        + "or competition link");
    }
    throw e;
  }
  const context = await L.tournamentContext(tournament);
  const reference = (context.tournament_id && context.stage_id
    ? `${context.tournament_id}:${context.stage_id}`
    : null);
  return {
    type: "tournament",
    id: context.tournament_id ?? null,
    stage_id: context.stage_id ?? null,
    template_id: context.template_id ?? null,
    season_id: context.season_id ?? null,
    reference: reference,
    name: context.name ?? null,
    sport: refs.sportRef(context.sport_id),
    link: P.link(context.path),
  };
}

module.exports = { getSports, getCountries, getTournaments, search, resolve };

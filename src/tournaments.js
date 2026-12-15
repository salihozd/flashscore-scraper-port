"use strict";
/** Competition endpoints (port of flashscore/tournaments.py).
 *
 * `tournament` is one param taking either a competition link
 * ("/football/spain/laliga/", a past season "/football/spain/laliga-2024-2025/",
 * or the full URL) or the "<tournament_id>:<stage_id>" pair those links resolve
 * to. The link form is richer: results and fixtures are paginated by feeds keyed
 * on a TEMPLATE id and a NUMERIC season id that appear only inside the page, so
 * those two endpoints require it and say so when given a bare pair.
 *
 * Page one of results and fixtures is embedded in the competition page itself
 * (`cjs.initialFeeds`), so it costs no extra request; later pages come from
 * `tr_`/`tf_`, whose page numbers are 0-based (page 1 here is offset 0) and
 * whose sport and country segments the upstream ignores.
 */

const F = require("./fetch");
const P = require("./parsers");
const L = require("./lookup");
const refs = require("./refs");
const H = require("./html");
const MR = require("./match_rows");
const { articleFromPayload, standingsPayload, topScorersPayload } =
  require("./matches");
const { ValueError } = require("./errors");

async function _context(tournament) {
  return L.tournamentContext(tournament);
}

/** The competition block every response leads with. */
function _identity(context) {
  return {
    id: context.tournament_id,
    stage_id: context.stage_id,
    template_id: context.template_id,
    name: context.name,
    link: P.link(context.path),
    season: context.season_name,
    sport: refs.sportRef(context.sport_id),
  };
}

/** The competition card: current season, stage list, dates and winner.
 *
 * `lph` is the persisted query the site uses for the season switcher; it
 * carries the stage timeline and every archived season with its ids. */
async function getDetails({ tournament } = {}) {
  const context = L.requirePair(await _context(tournament), "tournament details");
  const payload = await F.getGraphqlOptional("lph", {
    tournamentId: context.tournament_id,
    tournamentStageId: context.stage_id,
    projectId: 2,
  });
  const holder = (payload || {}).getTournamentSeasons || {};
  const requested = holder.requested || {};
  const stages = (requested.tournamentStages || {}).requested || {};
  const stage = stages.tournamentStage || {};
  const names = stages.leagueNames || {};
  const images = requested.images || [];
  const result = _identity(context);
  Object.assign(result, {
    id: P.cleanId(requested.tournamentId) || result.id,
    template_id: P.cleanId(requested.tournamentTemplateId) || result.template_id,
    name: result.name || P.clean(names.tournament),
    country: P.clean(names.country),
    stage_name: P.clean(names.stage),
    season: P.clean(requested.start && requested.end && requested.start !== requested.end
      ? `${requested.start}/${requested.end}`
      : requested.start) || result.season,
    season_start_year: P.toInt(requested.start),
    season_end_year: P.toInt(requested.end),
    is_current_season: Boolean(requested.isCurrent),
    starts_at: P.timestamp(stage.stageStartEstimated),
    ends_at: P.timestamp(stage.stageEndEstimated),
    is_final_stage: Boolean(stage.isFinal),
    logo: images.length ? P.image((images[0] || {}).path) : null,
    available_tabs: (stage.tournamentStageTabIds || []).slice(),
    winners: (requested.winners || []).map((w) => P.teamRef(w.id, w.name, {
      slug: P.clean(w.url),
      logo: ((w.images || [{}])[0] || {}).path,
    })),
    stages: context.stages || [],
  });
  return result;
}

/** Every season of this competition with the id pair each one needs. */
async function getSeasons({ tournament } = {}) {
  const context = L.requirePair(await _context(tournament), "tournament seasons");
  const payload = await F.getGraphqlOptional("lph", {
    tournamentId: context.tournament_id,
    tournamentStageId: context.stage_id,
    projectId: 2,
  });
  const holder = (payload || {}).getTournamentSeasons || {};
  const seasons = [];
  const entries = [holder.requested || {}].concat(holder.other || []);
  for (const entry of entries) {
    if (!entry.tournamentId) continue;
    const stages = entry.tournamentStages || {};
    const stageEntries = (stages.requested ? [stages.requested] : [])
      .concat(stages.other || []);
    let stageId = null;
    for (const stage of stageEntries) {
      if (stage && stage.id) {
        stageId = stage.id;
        break;
      }
    }
    const start = entry.start;
    const end = entry.end;
    seasons.push({
      name: start && end && start !== end ? `${start}/${end}` : P.clean(start),
      tournament_id: P.cleanId(entry.tournamentId),
      stage_id: P.cleanId(stageId),
      reference: stageId ? `${entry.tournamentId}:${stageId}` : null,
      start_year: P.toInt(start),
      end_year: P.toInt(end),
      is_current: Boolean(entry.isCurrent),
      winners: (entry.winners || []).map((w) => P.teamRef(w.id, w.name, {
        slug: P.clean(w.url),
        logo: ((w.images || [{}])[0] || {}).path,
      })),
    });
  }
  const result = _identity(context);
  result.count = seasons.length;
  result.seasons = seasons;
  return result;
}

/** Page one comes free with the page; later pages hit `tr_`/`tf_`. */
async function _pagedMatches(context, kind, page) {
  L.requirePaginationIds(context);
  const embedded = ((context.feeds || {})[kind]) || {};
  const total = embedded.total_count;
  let text;
  if (page <= 1) {
    text = embedded.text || "";
  } else {
    const prefix = kind === "results" ? "tr" : "tf";
    text = await F.getFeed(
      `${prefix}_${context.sport_id}_${context.country_id || 0}_` +
      `${context.template_id}_${context.season_id}_${page - 1}_5_en_1`,
      { optional: true });
  }
  const matches = MR.matchList(text, { sportId: context.sport_id });
  for (const match of matches) {
    delete match.competition;
  }
  const perPage = page <= 1 ? matches.length : Math.max(matches.length, 1);
  const firstPageSize = MR.matchList(embedded.text || "").length || perPage;
  const result = _identity(context);
  result.count = matches.length;
  result.matches = matches;
  result.pagination = MR.pagination(page, firstPageSize || perPage, total);
  return result;
}

/** Finished matches of this season, newest first. */
async function getResults({ tournament, page = 1 } = {}) {
  return _pagedMatches(await _context(tournament), "results", page);
}

/** Upcoming matches of this season. */
async function getFixtures({ tournament, page = 1 } = {}) {
  return _pagedMatches(await _context(tournament), "fixtures", page);
}

/** Any of the tables this competition publishes — the league table, its
 * home/away splits, the form table, over/under totals, or half-time
 * /full-time. `/flashscore/tournaments/standings-types` lists which of them
 * a given competition actually has. */
async function getStandings({ tournament, type = "overall", line = "all" } = {}) {
  const context = L.requirePair(await _context(tournament), "standings");
  const tab = refs.standingsTab(type, line);
  const text = await F.getFeed(
    `to_${context.tournament_id}_${context.stage_id}_${tab}`,
    { optional: true });
  const result = _identity(context);
  Object.assign(result, standingsPayload(text, type, line));
  return result;
}

/** `tx_` — the tab ids this competition publishes, mapped back to the
 * `type`/`line` values the standings endpoint takes. */
async function getStandingsTypes({ tournament } = {}) {
  const context = L.requirePair(await _context(tournament), "standings types");
  const text = await F.getFeed(`tx_${context.tournament_id}_${context.stage_id}`,
    { optional: true });
  const records = P.parseRecords(text);
  let tabs = [];
  for (const record of records) {
    if (record.TB) {
      tabs = record.TB.split(",")
        .map((t) => t.trim())
        .filter((t) => t && t !== "-1");
      break;
    }
  }
  const reverse = new Map();
  for (const [name, template] of Object.entries(refs.STANDINGS_TYPES)) {
    if (template.includes("{line}")) {
      for (const [label, slot] of Object.entries(refs.OVER_UNDER_LINES)) {
        reverse.set(template.replace("{line}", slot), [name, label]);
      }
    } else {
      reverse.set(template, [name, null]);
    }
  }
  const available = [];
  for (const tab of tabs) {
    const [name, label] = reverse.get(tab) || [null, null];
    if (name) available.push({ type: name, line: label, tab });
  }
  const result = _identity(context);
  result.count = available.length;
  result.standings_types = available;
  return result;
}

/** `tt_` — the competition's scoring chart. */
async function getTopScorers({ tournament } = {}) {
  const context = L.requirePair(await _context(tournament), "top scorers");
  const text = await F.getFeed(`tt_${context.tournament_id}_${context.stage_id}`,
    { optional: true });
  const result = _identity(context);
  Object.assign(result, topScorersPayload(text));
  return result;
}

/** `dr_` — the knockout bracket, for cups and tennis events.
 *
 * Participants arrive once in an index map (`PA`: "0_Zverev A.|1_Sonego L.")
 * and every tie then refers to them by index. */
async function getDraw({ tournament } = {}) {
  const context = L.requirePair(await _context(tournament), "draw");
  const text = await F.getFeed(`dr_${context.tournament_id}_${context.stage_id}`,
    { optional: true });
  const records = P.parseRecords(text);
  const names = {};
  for (const record of records) {
    if (record.PA) {
      for (const entry of record.PA.split("|")) {
        const sep = entry.indexOf("_");
        const index = sep === -1 ? entry : entry.slice(0, sep);
        const name = sep === -1 ? "" : entry.slice(sep + 1);
        if (/^\d+$/.test(index.trim())) {
          names[index.trim()] = P.clean(name);
        }
      }
      break;
    }
  }
  const ties = [];
  for (const record of records) {
    if (!("AA" in record) && !("RQ" in record)) continue;
    const homeIndex = P.clean(record.HP);
    const awayIndex = P.clean(record.AP);
    const matchId = P.clean(record.AA);
    ties.push({
      id: matchId,
      link: P.matchLink(matchId),
      round: P.clean(record.RI),
      start_time: P.timestamp(record.ES),
      date: P.dateOf(record.ES),
      status: refs.statusOf(P.toInt(record.AC)),
      home: { name: names[homeIndex] ?? null, seed: P.clean(record.HI) },
      away: { name: names[awayIndex] ?? null, seed: P.clean(record.AI) },
      home_score: P.toInt(record.AT),
      away_score: P.toInt(record.AU),
      winner: ({ H: "home", A: "away" })[P.clean(record.AE)] || null,
    });
  }
  const result = _identity(context);
  result.participant_count = Object.keys(names).length;
  result.count = ties.length;
  result.draw = ties;
  return result;
}

/** `nl` lists the articles tagged with this competition; `nah` expands
 * each. The tag id is the template id plus the site's own suffix. */
async function getNews({ tournament } = {}) {
  const context = await _context(tournament);
  const template = context.template_id;
  if (!template) {
    throw new ValueError("competition news needs a competition LINK " +
      "(e.g. /football/spain/laliga/)");
  }
  const layout = await F.getGraphqlOptional("nl",
    { projectId: 2, tagId: template + "CdnS0XT8" });
  const holder = (layout || {}).findNewsLayoutByProjectId || {};
  const ids = [];
  for (const section of holder.sections || []) {
    for (const article of section.articles || []) {
      if (article.id && !ids.includes(article.id)) ids.push(article.id);
    }
  }
  const articles = [];
  if (ids.length) {
    const payloads = await F.runParallel(
      ids.slice(0, 12).map((articleId) =>
        async () => F.getGraphqlOptional("nah", { articleId })));
    for (const payload of payloads) {
      const article = articleFromPayload(payload);
      if (article) articles.push(article);
    }
  }
  const result = _identity(context);
  result.count = articles.length;
  result.articles = articles;
  return result;
}

/** The archive page's own season list: names, page links and winners.
 *
 * Overlaps `seasons` on purpose — this one is what the site shows a reader
 * (including the winner's crest), while `seasons` carries the id pairs the
 * other endpoints take. */
async function getArchive({ tournament } = {}) {
  const context = await _context(tournament);
  if (!context.path) {
    throw new ValueError("archive needs a competition LINK (e.g. /football/spain/laliga/)");
  }
  const html = await L.tournamentPage(context.path, { tab: "archive" });
  const seasons = [];
  for (const entry of H.archiveSeasons(html)) {
    const winners = entry.winners;
    const winnerRows = (winners && typeof winners === "object" && !Array.isArray(winners))
      ? Object.values(winners)
      : (winners || []);
    seasons.push({
      name: P.clean(entry.name),
      link: P.link(entry.url),
      winners: winnerRows
        .filter((w) => w && typeof w === "object" && !Array.isArray(w))
        .map((w) => P.teamRef(_idFromLink(w.url), w.name, {
          linkPath: w.url, logo: w.logoId,
        })),
    });
  }
  const result = _identity(context);
  result.count = seasons.length;
  result.seasons = seasons;
  return result;
}

function _idFromLink(url) {
  const parts = String(url || "").split("/").filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part.length >= 6 && part.length <= 10 && /^[A-Za-z0-9]+$/.test(part)) {
      return part;
    }
  }
  return null;
}

module.exports = {
  getDetails,
  getSeasons,
  getResults,
  getFixtures,
  getStandings,
  getStandingsTypes,
  getTopScorers,
  getDraw,
  getNews,
  getArchive,
};

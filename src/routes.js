"use strict";
/** The 50 Flashscore endpoints (port of routes.py). Every path is served with
 * and without the `/flashscore` prefix, so code generated against the hosted
 * API on RapidAPI runs unchanged against this server.
 *
 * Parameters are validated by the same schemas the Python version ships, so
 * a bad request fails exactly as it does there — same message, same status.
 */

const { loadQuery } = require("./schemas");
const { ValueError, BadRequest, Blocked, NotFound, UpstreamError } = require("./errors");
const S = require("./route_schemas");
const matches = require("./matches");
const tournaments = require("./tournaments");
const teams = require("./teams");
const players = require("./players");
const misc = require("./misc");
const discovery = require("./discovery");

const PREFIX = "/flashscore";

function jsonBody(data) {
  return JSON.stringify(data);
}

function _asInt(value, dflt = 0) {
  const n = parseInt(String(value), 10);
  return Number.isNaN(n) ? dflt : n;
}

function _pageLink(ctx, path, params, page) {
  if (!page) return null;
  const query = {};
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== "" && v !== false) query[k] = v;
  }
  query.page = page;
  const qs = new URLSearchParams(query).toString();
  return `${ctx.scheme}://${ctx.host}${path}?${qs}`;
}

/** Lift the scraper's `pagination` block into the flat shape the hosted API
 * returns, so a response from this server and one from the hosted API have
 * the same keys. */
function paginate(result, path, rawParams, ctx) {
  const paginationBlock = result.pagination || {};
  delete result.pagination;
  delete result.count; // per-page count; `count` is the total
  const page = _asInt(paginationBlock.page) || _asInt(rawParams.page) || 1;
  const totalPages = Math.max(_asInt(paginationBlock.total_pages), 0);
  const out = {
    count: paginationBlock.total_count,
    per_page: paginationBlock.items_per_page,
    current_page: page,
    total_pages: totalPages,
    next: _pageLink(ctx, path, rawParams, page < totalPages ? page + 1 : null),
    previous: _pageLink(ctx, path, rawParams, page > 1 ? page - 1 : null),
  };
  Object.assign(out, result);
  return out;
}

/** Validate the query, run the endpoint, map failures to HTTP:
 * bad params -> 400, missing entity -> 404, transport/blocks -> 502. */
async function call(schema, impl, path, paginated, query, ctx) {
  const { data, error } = loadQuery(schema, query);
  if (error) return { status: 400, body: error };
  let result;
  try {
    result = await impl(data);
  } catch (e) {
    if (e instanceof ValueError) {
      return { status: 400, body: { error: String(e.message || e) } };
    }
    if (e instanceof BadRequest) {
      return { status: 400, body: { error: `flashscore rejected the request: ${e.message}` } };
    }
    if (e instanceof NotFound) {
      return { status: 404, body: { error: e.message || "not found" } };
    }
    if (e instanceof Blocked) {
      return { status: 502, body: { error: `flashscore blocked the request, retry later: ${e.message}` } };
    }
    if (e instanceof UpstreamError) {
      return { status: 502, body: { error: `flashscore ${path.replace(/^\//, "")} failed: ${e.message}` } };
    }
    return { status: 500, body: { error: `flashscore ${path.replace(/^\//, "")} failed: ` +
      `${e.constructor.name}: ${e.message}` } };
  }
  if (paginated) result = paginate(result, path, query, ctx);
  return { status: 200, body: result };
}

// Order matches the Python routes.py — the live-scores core first.
const ENDPOINTS = [
  // matches: the live-scores core
  ["/matches", S.MatchListSchema, matches.getMatches, false],
  ["/matches/live", S.LiveMatchesSchema, matches.getLiveMatches, false],
  ["/matches/details", S.MatchSchema, matches.getDetails, false],
  // match detail tabs
  ["/matches/statistics", S.MatchStatisticsSchema, matches.getStatistics, false],
  ["/matches/lineups", S.MatchSchema, matches.getLineups, false],
  ["/matches/summary", S.MatchSchema, matches.getSummary, false],
  ["/matches/player-statistics", S.MatchSchema, matches.getPlayerStatistics, false],
  ["/matches/h2h", S.MatchSchema, matches.getH2h, false],
  ["/matches/odds", S.MatchOddsSchema, matches.getOdds, false],
  ["/matches/commentary", S.MatchSchema, matches.getCommentary, false],
  ["/matches/point-by-point", S.MatchPointByPointSchema, matches.getPointByPoint, false],
  ["/matches/standings", S.MatchStandingsSchema, matches.getStandings, false],
  ["/matches/top-scorers", S.MatchSchema, matches.getTopScorers, false],
  ["/matches/missing-players", S.MatchSchema, matches.getMissingPlayers, false],
  ["/matches/report", S.MatchSchema, matches.getReport, false],
  ["/matches/news", S.MatchSchema, matches.getNews, false],
  ["/matches/broadcasts", S.MatchBroadcastsSchema, matches.getBroadcasts, false],
  ["/matches/live-updates", S.LiveUpdatesSchema, matches.getLiveUpdates, false],
  // search
  ["/search", S.SearchSchema, discovery.search, false],
  // competitions
  ["/tournaments/standings", S.TournamentStandingsSchema, tournaments.getStandings, false],
  ["/tournaments/results", S.TournamentPageSchema, tournaments.getResults, true],
  ["/tournaments/fixtures", S.TournamentPageSchema, tournaments.getFixtures, true],
  ["/tournaments/details", S.TournamentSchema, tournaments.getDetails, false],
  ["/tournaments/top-scorers", S.TournamentSchema, tournaments.getTopScorers, false],
  ["/tournaments/draw", S.TournamentSchema, tournaments.getDraw, false],
  ["/tournaments/seasons", S.TournamentSchema, tournaments.getSeasons, false],
  ["/tournaments/archive", S.TournamentSchema, tournaments.getArchive, false],
  ["/tournaments/standings-types", S.TournamentSchema, tournaments.getStandingsTypes, false],
  ["/tournaments/news", S.TournamentSchema, tournaments.getNews, false],
  // teams
  ["/teams/details", S.TeamSchema, teams.getDetails, false],
  ["/teams/results", S.TeamPageSchema, teams.getResults, true],
  ["/teams/fixtures", S.TeamPageSchema, teams.getFixtures, true],
  ["/teams/squad", S.TeamSchema, teams.getSquad, false],
  ["/teams/transfers", S.TeamTransfersSchema, teams.getTransfers, false],
  ["/teams/standings", S.TeamStandingsSchema, teams.getStandings, false],
  ["/teams/top-scorers", S.TeamSchema, teams.getTopScorers, false],
  ["/teams/news", S.TeamSchema, teams.getNews, false],
  // players
  ["/players/details", S.PlayerSchema, players.getDetails, false],
  ["/players/career", S.PlayerSchema, players.getCareer, false],
  ["/players/transfers", S.PlayerSchema, players.getTransfers, false],
  ["/players/injuries", S.PlayerSchema, players.getInjuries, false],
  ["/players/news", S.PlayerSchema, players.getNews, false],
  // rankings & news
  ["/rankings", S.RankingsSchema, misc.getRankings, false],
  ["/rankings/data", S.RankingSchema, misc.getRanking, false],
  ["/news", S.NewsSchema, misc.getNews, false],
  ["/news/article", S.ArticleSchema, misc.getArticle, false],
  // catalogue
  ["/sports", S.EmptySchema, discovery.getSports, false],
  ["/countries", S.SportSchema, discovery.getCountries, false],
  ["/tournaments", S.CountryTournamentsSchema, discovery.getTournaments, false],
  ["/resolve", S.ResolveSchema, discovery.resolve, false],
];

/** Dispatch one request. Returns {status, body} for JSON, or null when the
 * path is unknown. */
async function handle(method, pathname, query, ctx) {
  if (method !== "GET") return { status: 405, body: { error: "method not allowed" } };
  const stripped = pathname.startsWith(PREFIX) ? pathname.slice(PREFIX.length) : pathname;
  if (stripped === "" || stripped === "/" || stripped === "/health") {
    return { status: 200, body: { status: "ok", endpoints: ENDPOINTS.map(([p]) => p) } };
  }
  const path = stripped.startsWith("/") ? stripped : "/" + stripped;
  for (const [routePath, schema, impl, paginated] of ENDPOINTS) {
    if (path === routePath) {
      return call(schema, impl, routePath, paginated, query, ctx);
    }
  }
  return null;
}

module.exports = {
  call, paginate, jsonBody, PREFIX, ENDPOINTS, handle,
};


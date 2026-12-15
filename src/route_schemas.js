"use strict";
/** Per-route request schemas (port of flashscore/schemas.py). */

const refs = require("./refs");
const S = require("./schemas");

const DAY_CHOICES = [];
for (let d = -7; d <= 7; d++) DAY_CHOICES.push(String(d));

const standingsType = () => S.choice(Object.keys(refs.STANDINGS_TYPES).sort(), { default: "overall" });
const overUnderLine = () => S.choice(Object.keys(refs.OVER_UNDER_LINES).sort(), { default: "all" });

const sportOptional = () => S.sport({ required: false });

module.exports = {
  EmptySchema: { fields: {} },

  // ---- discovery -------------------------------------------------------------
  SportSchema: { fields: { sport: S.sport() } },
  CountryTournamentsSchema: { fields: {
    sport: S.sport(),
    country: S.string({ required: true, minLength: 1, maxLength: 80 }),
  } },
  SearchSchema: { fields: {
    query: S.queryField(),
    type: S.choice(["team", "player", "tournament"]),
    sport: sportOptional(),
    limit: S.limit({ default: 20, maxSize: 50 }),
  } },
  ResolveSchema: { fields: {
    link: S.string({ required: true, minLength: 3, maxLength: 400 }),
  } },

  // ---- match lists ---------------------------------------------------------------
  MatchListSchema: {
    fields: {
      sport: S.sport(),
      day: S.choice(DAY_CHOICES, { default: "0" }),
      date: S.string({ required: false, default: null,
                       pattern: "\\d{4}-\\d{2}-\\d{2}", patternError: "Must be YYYY-MM-DD." }),
      timezone: S.string({ required: false, default: null }),
      status: S.choice(["scheduled", "live", "finished"]),
    },
    validate(data) {
      if (data.date && data.day != null && data.day !== "0") {
        throw new S.ValidationError("pass either day or date, not both.", "date");
      }
    },
  },
  LiveMatchesSchema: { fields: { sport: S.sport(), timezone: S.string({ required: false, default: null }) } },
  LiveUpdatesSchema: { fields: { sport: S.sport() } },

  // ---- match detail ------------------------------------------------------------------
  MatchSchema: { fields: { match: S.ref(refs.resolveMatch) } },
  MatchStatisticsSchema: { fields: {
    match: S.ref(refs.resolveMatch),
    period: S.string({ required: false, default: null }),
  } },
  MatchPointByPointSchema: { fields: {
    match: S.ref(refs.resolveMatch),
    set: S.string({ required: false, default: null }),
  } },
  MatchStandingsSchema: { fields: {
    match: S.ref(refs.resolveMatch),
    type: standingsType(),
    line: overUnderLine(),
  } },
  MatchOddsSchema: { fields: {
    match: S.ref(refs.resolveMatch),
    bet_type: S.choice(refs.BETTING_TYPES),
    bet_scope: S.choice(Object.fromEntries(refs.BETTING_SCOPES.map((s) => [s.toLowerCase().replace(/_/g, "-"), s]))),
    geo: S.string({ required: false, default: "US", minLength: 2, maxLength: 2 }),
  } },
  MatchBroadcastsSchema: { fields: {
    match: S.ref(refs.resolveMatch),
    geo: S.string({ required: false, default: null, minLength: 2, maxLength: 2 }),
  } },

  // ---- tournaments --------------------------------------------------------------------
  TournamentSchema: { fields: { tournament: S.ref(refs.resolveTournament) } },
  TournamentPageSchema: { fields: {
    tournament: S.ref(refs.resolveTournament),
    page: S.page({ maxPage: 200 }),
  } },
  TournamentStandingsSchema: { fields: {
    tournament: S.ref(refs.resolveTournament),
    type: standingsType(),
    line: overUnderLine(),
  } },

  // ---- teams ---------------------------------------------------------------------------
  TeamSchema: { fields: { team: S.ref(refs.resolveTeam) } },
  TeamPageSchema: { fields: {
    team: S.ref(refs.resolveTeam),
    page: S.page({ maxPage: 200 }),
  } },
  TeamTransfersSchema: { fields: {
    team: S.ref(refs.resolveTeam),
    direction: S.choice(Object.keys(refs.TRANSFER_TABS).sort(), { default: "all" }),
    page: S.page({ maxPage: 50 }),
  } },
  TeamStandingsSchema: { fields: {
    team: S.ref(refs.resolveTeam),
    type: standingsType(),
    line: overUnderLine(),
  } },

  // ---- players ---------------------------------------------------------------------------
  PlayerSchema: { fields: { player: S.ref(refs.resolvePlayer) } },

  // ---- rankings / news --------------------------------------------------------------------
  RankingsSchema: { fields: { sport: S.sport() } },
  RankingSchema: { fields: {
    ranking: S.ref(refs.resolveRanking),
    page: S.page({ maxPage: 50 }),
  } },
  NewsSchema: { fields: { sport: S.sport() } },
  ArticleSchema: { fields: { article: S.ref(refs.resolveArticle) } },
};

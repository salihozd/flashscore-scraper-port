"use strict";
/** Team endpoints (port of flashscore/teams.py). `team` takes a bare Flashscore
 * team id or a flashscore.com team link — a bare id is enough for everything
 * here, because the team's transfer feed doubles as the id-to-slug resolver its
 * page needs (lookup.team_slug).
 *
 * Results and fixtures page one ride along inside the team page
 * (`cjs.initialFeeds`), so the common case is one request; later pages come
 * from `pr_`/`pf_`, which are 0-based and DO care about the sport id (the
 * country segment they also carry is ignored).
 */

const F = require("./fetch");
const P = require("./parsers");
const refs = require("./refs");
const H = require("./html");
const MR = require("./match_rows");
const L = require("./lookup");
const { standingsPayload, topScorersPayload } = require("./matches");
const { ValueError } = require("./errors");

function _ref(team) {
  return refs.resolveTeam(team);
}

function _identity(context) {
  return {
    id: context.id ?? null,
    name: context.name ?? null,
    link: context.slug
      ? P.link(`/team/${context.slug}/${context.id}/`)
      : null,
    sport: refs.sportRef(context.sport_id ?? null),
    country: context.country ?? null,
    logo: context.logo ?? null,
  };
}

/** The team card: name, country, crest, venue and the competitions it is
 * currently entered in. */
async function getDetails({ team } = {}) {
  const context = await L.teamContext(_ref(team));
  const result = _identity(context);
  Object.assign(result, {
    venue: context.venue ?? null,
    competitions: context.stages.map((s) => ({
      stage_id: s.id, name: s.name, type: s.type, country_id: s.country_id,
    })),
    seasons: context.seasons.map((s) => ({
      name: P.clean(s.name ?? null),
      tournament_id: s.tournament_id ?? null,
      stage_id: s.stage_id ?? null,
      reference: s.tournament_id && s.stage_id
        ? `${s.tournament_id}:${s.stage_id}`
        : null,
    })),
  });
  return result;
}

async function _pagedMatches(team, kind, page) {
  const context = await L.teamContext(_ref(team));
  const embedded = (context.feeds || {})[kind] || {};
  const total = embedded.total_count ?? null;
  let text;
  if (page <= 1) {
    text = embedded.text || "";
  } else {
    const prefix = kind === "results" ? "pr" : "pf";
    text = await F.getFeed(
      `${prefix}_${context.sport_id}_${context.id}_${page - 1}_5_en_1`,
      { optional: true });
  }
  const matches = MR.matchList(text, { sportId: context.sport_id ?? null });
  const firstPageSize =
    MR.matchList(embedded.text || "").length || matches.length || 1;
  const result = _identity(context);
  result.count = matches.length;
  result.competitions = MR.groupByCompetition(matches);
  result.pagination = MR.pagination(page, firstPageSize, total);
  return result;
}

/** Finished matches, newest first, grouped by competition. */
async function getResults({ team, page = 1 } = {}) {
  return _pagedMatches(team, "results", page);
}

/** Upcoming matches, grouped by competition. */
async function getFixtures({ team, page = 1 } = {}) {
  return _pagedMatches(team, "fixtures", page);
}


/** The squad page: every player by position group, with the season statistics
 * the site shows.
 *
 * The page carries one table per competition filter (LaLiga / Champions
 * League / Total for a club in both). The last one is the complete roster,
 * so it is the primary list; the others ride along as `by_competition`. */
async function getSquad({ team } = {}) {
  const context = await L.teamContext(_ref(team));
  const html = await L.teamPage(_ref(team), { tab: "squad" });
  const $ = H.soup(html);
  let filters = $("div.filter.lineup__filter a, div.lineup__filter a")
    .toArray().map((f) => H.textOf($(f)));
  if (!filters.length) {
    const block = $("div.filter.lineup__filter, div.lineup__filter").first();
    filters = block.length
      ? _joinedText($, block, "|").split("|").map((t) => P.clean(t))
      : [];
  }
  filters = filters.filter((f) => f);
  const tables = $("div.squad-table.profileTable").toArray();
  const tablesByName = {};
  tables.forEach((table, index) => {
    const name = index < filters.length ? filters[index] : `table_${index + 1}`;
    tablesByName[name] = _squadGroups($, $(table));
  });
  const names = Object.keys(tablesByName);
  const primaryName = filters.length
    ? filters[filters.length - 1]
    : (names.length ? names[names.length - 1] : null);
  const result = _identity(context);
  result.competition_filter = primaryName;
  result.competition_filters = filters.length ? filters : null;
  result.groups = (primaryName != null ? tablesByName[primaryName] : null) || [];
  result.player_count =
    result.groups.reduce((sum, g) => sum + g.players.length, 0);
  const byCompetition = Object.entries(tablesByName)
    .filter(([name]) => name !== primaryName)
    .map(([name, groups]) => ({ competition: name, groups }));
  result.by_competition = byCompetition.length ? byCompetition : null;
  return result;
}

/** The descendant strings of one element joined with `sep` — the cheerio
 * equivalent of BeautifulSoup's get_text(sep, strip=True). */
function _joinedText($, el, sep = "|") {
  const parts = [];
  (function walk(node) {
    node.contents().each((_, child) => {
      if (child.type === "text") {
        parts.push(String(child.data).trim());
      } else if (child.type === "tag") {
        walk($(child));
      }
    });
  })(el);
  return parts.join(sep);
}

/** One squad table -> [{name, players}] in the page's own order.
 *
 * The statistics columns carry no per-cell headings on the page (only icons),
 * so they are named from the site's fixed column order: matches played,
 * minutes, goals, assists, yellow cards, red cards. */
function _squadGroups($, table) {
  const groups = [];
  let current = null;
  table.find("div").each((_, el) => {
    const node = $(el);
    const classes = String(node.attr("class") || "").split(/\s+/).filter(Boolean);
    if (classes.includes("lineupTable__title")) {
      current = { name: H.textOf(node), players: [] };
      groups.push(current);
      return;
    }
    if (!classes.includes("lineupTable__row")) return;
    if (current === null) {
      current = { name: null, players: [] };
      groups.push(current);
    }
    current.players.push(_squadPlayer($, node));
  });
  return groups.filter((g) => g.players.length);
}

const _SQUAD_CELLS = {
  jersey: "shirt_number", age: "age", matchesPlayed: "matches_played",
  minutesPlayed: "minutes_played", goal: "goals", assist: "assists",
  yellowCard: "yellow_cards", redCard: "red_cards",
};

function _squadPlayer($, row) {
  const values = {};
  row.find("div.lineupTable__cell").each((_, el) => {
    const cell = $(el);
    const classes = String(cell.attr("class") || "").split(/\s+/)
      .filter((c) => c.startsWith("lineupTable__cell--") && !c.endsWith("--gray"));
    for (const cls of classes) {
      const key = cls.replace("lineupTable__cell--", "");
      if (key in _SQUAD_CELLS && !(key in values)) {
        values[key] = P.toInt(H.textOf(cell));
      }
    }
  });
  const anchor = row.find("a.lineupTable__cell--name").first();
  const flag = row.find("[class*=lineupTable__cell--flag]").first();
  const href = anchor.length ? (anchor.attr("href") ?? null) : null;
  let playerId = null;
  let slug = null;
  if (href) {
    const parts = String(href).split("/").filter(Boolean);
    if (parts.length >= 3) {
      slug = parts[parts.length - 2];
      playerId = parts[parts.length - 1];
    }
  }
  const out = {
    player: P.playerRef(playerId, H.textOf(anchor), { slug, linkPath: href }),
    country: flag.length ? P.clean(flag.attr("title")) : null,
  };
  for (const [key, name] of Object.entries(_SQUAD_CELLS)) {
    out[name] = values[key] ?? null;
  }
  return out;
}

/** `tetr_` — arrivals and departures with the date, fee and both clubs. */
async function getTransfers({ team, direction = "all", page = 1 } = {}) {
  const ref = _ref(team);
  const tab = refs.TRANSFER_TABS[String(direction || "all").toLowerCase()] ?? null;
  if (tab == null) {
    throw new ValueError("direction must be one of all, in, out");
  }
  const [context, text] = await F.runParallel([
    () => L.teamContext(ref),
    () => F.getFeed(`tetr_${ref.id}_${tab}_${Math.max(1, parseInt(page, 10))}`,
                    { optional: true }),
  ]);
  const tree = P.parseTree(text);
  const transfers = [];
  for (const node of P.iterNodes(tree, ["RTT"])) {
    const clubs = node.children.filter((n) => n.type === "TEA");
    const playerNode = node.children.find((n) => n.type === "PLA") ?? null;
    const sides = {};
    for (const club of clubs) {
      const slot = P.toInt(club.props.TEAT ?? null);
      sides[slot] = P.teamRef(_idFromPath(club.props.TURL ?? null),
                              club.props.VA ?? null,
                              { linkPath: club.props.TURL ?? null,
                                logo: club.props.PI ?? null });
    }
    let player = null;
    let country = null;
    if (playerNode != null) {
      const props = playerNode.props;
      player = P.playerRef(props.PID ?? null, props.VA ?? null,
                           { linkPath: _playerPath(props.PURL ?? null, props.PID ?? null) });
      country = P.clean(props.CRNA ?? null);
    }
    transfers.push({
      date: P.dateOf(node.props.DATE ?? null),
      direction: P.clean(node.props.TD ?? null),
      type: P.clean(node.props.TT ?? null),
      fee: P.money(node.props.TJ ?? null),
      player,
      player_country: country,
      from_team: sides[1] ?? null,
      to_team: sides[2] ?? null,
    });
  }
  const result = _identity(context);
  result.direction = String(direction || "all").toLowerCase();
  result.count = transfers.length;
  result.transfers = transfers;
  return result;
}

function _idFromPath(path) {
  const parts = String(path || "").split("/").filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part.length >= 6 && part.length <= 10 && /^[A-Za-z0-9]+$/.test(part)) {
      return part;
    }
  }
  return null;
}

/** The transfers feed prints player links under /team/<slug>/<id>/ — a
 * long-standing upstream quirk. Rewrite them to the real player page. */
function _playerPath(path, playerId) {
  const parts = String(path || "").split("/").filter(Boolean);
  if (parts.length >= 3 && parts[0] === "team" &&
      parts[parts.length - 1] === (playerId || "")) {
    return `/player/${parts[parts.length - 2]}/${parts[parts.length - 1]}/`;
  }
  return path ?? null;
}


/** The table of the competition this team is currently in. */
async function getStandings({ team, type = "overall", line = "all" } = {}) {
  const context = await L.teamContext(_ref(team));
  const seasons = context.seasons;
  const stages = context.stages;
  const tournamentId = seasons.length ? (seasons[0].tournament_id ?? null) : null;
  const stageId = (seasons.length ? (seasons[0].stage_id ?? null) : null) ||
    (stages.length ? stages[0].id : null);
  if (!tournamentId || !stageId) {
    throw new ValueError("this team has no league table (cup-only or friendly squads " +
                         "have none) — use /flashscore/tournaments/standings instead");
  }
  const tab = refs.standingsTab(type, line);
  const text = await F.getFeed(`to_${tournamentId}_${stageId}_${tab}`, { optional: true });
  const result = _identity(context);
  result.competition = {
    id: tournamentId, stage_id: stageId,
    name: stages.length ? stages[0].name : null,
  };
  Object.assign(result, standingsPayload(text, type, line));
  return result;
}

/** The scoring chart of the competition this team is currently in. */
async function getTopScorers({ team } = {}) {
  const context = await L.teamContext(_ref(team));
  const seasons = context.seasons;
  const stages = context.stages;
  const tournamentId = seasons.length ? (seasons[0].tournament_id ?? null) : null;
  const stageId = (seasons.length ? (seasons[0].stage_id ?? null) : null) ||
    (stages.length ? stages[0].id : null);
  if (!tournamentId || !stageId) {
    throw new ValueError("this team has no competition scoring chart — " +
                         "use /flashscore/tournaments/top-scorers instead");
  }
  const text = await F.getFeed(`tt_${tournamentId}_${stageId}`, { optional: true });
  const result = _identity(context);
  result.competition = { id: tournamentId, stage_id: stageId };
  Object.assign(result, topScorersPayload(text));
  return result;
}

/** `pnf_` — the headline feed the team page shows, with its sources. */
async function getNews({ team } = {}) {
  const ref = _ref(team);
  const [context, text] = await F.runParallel([
    () => L.teamContext(ref),
    () => F.getFeed(`pnf_${ref.id}`, { optional: true }),
  ]);
  const result = _identity(context);
  Object.assign(result, newsPayload(text));
  return result;
}

/** A `pnf_` headline feed -> [{title, link, image, published_at, source}]. */
function newsPayload(text) {
  const tree = P.parseTree(text);
  const articles = [];
  for (const row of P.iterNodes(tree, ["RW"])) {
    const props = {};
    for (const node of P.iterNodes(row, ["CO"])) {
      Object.assign(props, node.props);
    }
    const title = P.clean(props.TL ?? null);
    if (!title) continue;
    articles.push({
      title,
      link: P.link(props.LI ?? null),
      image: P.clean(props.IU ?? null),
      published_at: P.timestamp(props.PU ?? null),
      source: P.clean(props.NA ?? null),
    });
  }
  return { count: articles.length, articles };
}

module.exports = {
  getDetails, getResults, getFixtures, getSquad, getTransfers,
  getStandings, getTopScorers, getNews, newsPayload,
};


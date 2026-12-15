"use strict";
/** Match endpoints: the day/live lists and every tab of a match detail
 * (port of flashscore/matches.py).
 *
 * `match` is one param that takes a bare Flashscore id or any flashscore.com
 * match link (refs.resolveMatch). The sport id embedded in the detail feed
 * names (`dc_<sport>_<id>`, `df_*_<sport>_<id>`) is ignored by the upstream —
 * verified against sport ids 1, 2, 3 and 99 on the same match — so no sport
 * lookup is needed and a bare match id is a complete reference. `_SPORT_SLOT`
 * below is the placeholder those names still require.
 *
 * The core feed `dc_<id>` publishes `DX`, the comma list of tabs that match
 * actually has (MR report, ST statistics, LI line-ups, PMS player statistics,
 * LC commentary, HH head-to-head, SCR missing players, OD odds, LT/TA league
 * table, TTS top scorers, MH point-by-point, DR draw, NF news, TV broadcasts).
 * Every detail endpoint returns that list as `available_tabs` so a caller can
 * tell "this match has no line-ups" from "the request failed".
 */

const P = require("./parsers");
const MR = require("./match_rows");
const H = require("./html");
const refs = require("./refs");
const { ValueError } = require("./errors");
const F = require("./fetch");

const _SPORT_SLOT = 1; // ignored by the upstream; any integer works

// `DX` token -> the public tab name a caller sees.
const _TABS = {
  MR: "report", ST: "statistics", PS: "player_statistics",
  PMS: "player_statistics", LI: "lineups", PLI: "predicted_lineups",
  LC: "commentary", MC: "commentary", HH: "h2h", OD: "odds",
  TTS: "top_scorers", SCR: "missing_players", LT: "standings",
  TA: "standings", NF: "news", MH: "point_by_point", DR: "draw",
  TV: "broadcasts", DTF: "draw", SP: "summary", HITO: "summary",
};

const _mid = (match) => refs.resolveMatch(match);

const _feed = (name, { optional = true } = {}) => F.getFeed(name, { optional });

const _has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// ---- lists --------------------------------------------------------------------------

/** The feeds take a whole-hour offset, not an IANA name. Callers give a
 * name (Europe/Berlin) or an offset (+2, -4); both end as an integer. */
function _timezoneOffset(timezoneName) {
  if (timezoneName == null || timezoneName === "") return 0;
  const text = String(timezoneName).trim();
  const numeric = Number(text);
  if (Number.isFinite(numeric)) {
    return Math.max(-12, Math.min(12, Math.trunc(numeric)));
  }
  try {
    return _ianaOffsetHours(text);
  } catch {
    // fall through to the error below
  }
  throw new ValueError("unknown timezone '" + timezoneName + "' — use an IANA name " +
    "(Europe/Berlin) or a whole-hour offset (-4)");
}

/** The whole-hour UTC offset of an IANA timezone right now, via
 * Intl.DateTimeFormat.formatToParts (the port of zoneinfo's utcoffset()). */
function _ianaOffsetHours(name) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: name, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(now);
  const map = {};
  for (const part of parts) if (part.type !== "literal") map[part.type] = part.value;
  const asUTC = Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day),
    Number(map.hour), Number(map.minute), Number(map.second));
  const offsetSeconds = (asUTC - Math.floor(now.getTime() / 1000) * 1000) / 1000;
  return Math.max(-12, Math.min(12, Math.round(offsetSeconds / 3600)));
}

/** The list feed exposes a sliding ±7-day window as an integer offset;
 * anything outside it answers with an empty body, so it is rejected here
 * with a message instead of returning nothing. */
function _dayOffset(day, date) {
  if (date) {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(date));
    let target = null;
    if (match) {
      const y = Number(match[1]);
      const m = Number(match[2]);
      const d = Number(match[3]);
      const t = new Date(Date.UTC(y, m - 1, d));
      if (t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d) {
        target = t;
      }
    }
    if (target === null) throw new ValueError("date must be YYYY-MM-DD");
    const today = new Date();
    const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const delta = Math.round((target.getTime() - todayUtc) / 86400000);
    if (!(delta >= -7 && delta <= 7)) {
      throw new ValueError("Flashscore's schedule feed only covers today ±7 days; " +
        "for older matches use /flashscore/tournaments/results " +
        "or /flashscore/teams/results");
    }
    return delta;
  }
  return Math.trunc(Number(day) || 0);
}

/** Every match of one sport on one day, grouped by competition.
 *
 * Golf, cycling, racing and the winter sports have no head-to-head events —
 * one row there is a competitor's place in a field — so those come back as
 * `leaderboard` entries under each event instead of `matches`, and the
 * response says which shape it used. */
async function getMatches({ sport, day = 0, date = null, timezone = null, status = null, page = null } = {}) {
  const sportId = refs.resolveSport(sport);
  const offset = _dayOffset(day, date);
  const tz = _timezoneOffset(timezone);
  const text = await F.getFeed(`f_${sportId}_${offset}_${tz}_en_1`, { optional: true });
  let rows = MR.matchList(text, { sportId, leaderboard: true });
  if (status) rows = rows.filter((r) => r.status === status);
  const isLeaderboard = rows.length > 0 && _has(rows[0], "competitor");
  const groups = MR.groupByCompetition(rows);
  if (isLeaderboard) {
    const headers = {};
    for (const record of P.parseRecords(text)) {
      if ("ZA" in record) {
        const reference = P.cleanId(record.ZC) || P.clean(record.ZA);
        headers[reference] = record;
      }
    }
    for (const group of groups) {
      group.leaderboard = group.matches;
      delete group.matches;
      group.entry_count = group.leaderboard.length;
      const competition = group.competition || {};
      const header = headers[competition.stage_id || competition.name || null];
      const meta = MR.eventMeta(header);
      if (meta) group.event = meta;
    }
  }
  return {
    sport: refs.sportRef(sportId),
    format: isLeaderboard ? "leaderboard" : "matches",
    day_offset: offset,
    timezone_offset: tz,
    match_count: groups.reduce(
      (sum, g) => sum + (g.matches || g.leaderboard || []).length, 0),
    competition_count: groups.length,
    competitions: groups,
  };
}

/** The same feed filtered to matches in progress. */
async function getLiveMatches({ sport, timezone = null } = {}) {
  const result = await getMatches({ sport, day: 0, timezone, status: "live" });
  delete result.day_offset;
  return result;
}

/** The tiny diff feeds the site polls every few seconds: only the rows
 * whose score, stage or serve changed since the last publish. Intended for
 * callers that already hold a list and want the deltas cheaply. */
async function getLiveUpdates({ sport } = {}) {
  const sportId = refs.resolveSport(sport);
  const [changes, extra] = await F.runParallel([
    async () => F.getFeed(`r_${sportId}_1`, { optional: true }),
    async () => F.getFeed(`u_${sportId}_1`, { optional: true }),
  ]);
  const updates = {};
  for (const text of [changes, extra]) {
    for (const record of P.parseRecords(text)) {
      const matchId = P.clean(record.AA);
      if (!matchId) continue;
      const entry = updates[matchId] ||
        (updates[matchId] = { id: matchId, link: P.matchLink(matchId) });
      const stageId = P.toInt(record.AC);
      const home = P.toInt(record.AG);
      const away = P.toInt(record.AH);
      if (stageId != null) {
        entry.stage = refs.stageName(stageId);
        entry.stage_id = stageId;
      }
      if (record.AB != null) {
        entry.status = refs.statusOf(P.toInt(record.AB));
      }
      if (home != null) entry.home_score = home;
      if (away != null) entry.away_score = away;
      if (record.WA || record.WB) {
        entry.current_game = {
          home_points: P.clean(record.WA),
          away_points: P.clean(record.WB),
          serving: ({ 1: "home", 2: "away" })[P.toInt(record.WC)] ?? null,
        };
      }
      // A diff row restates only what changed, so a period appears
      // half-filled; keep just the complete ones.
      const periods = MR._periodScores(record, sportId)
        .filter((p) => p.home != null && p.away != null);
      if (periods.length) entry.periods = periods;
    }
  }
  return {
    sport: refs.sportRef(sportId),
    count: Object.keys(updates).length,
    updates: Object.values(updates),
  };
}

// ---- match core ---------------------------------------------------------------------

/** `dc_` — status, kick-off, current score and the available-tab list.
 * A 404 here is the definitive "no such match".
 *
 * An id that exists but has an EMPTY core belongs to a leaderboard sport
 * (golf, cycling, racing, the winter sports), where a "match" is really one
 * competitor's place in a field and none of these tabs exist — say so
 * rather than reporting the id as missing. */
async function _core(matchId) {
  let text;
  try {
    text = await F.getFeed(`dc_${_SPORT_SLOT}_${matchId}`, { optional: false });
  } catch (e) {
    if (e instanceof F.FlashscoreNotFound) {
      throw new F.FlashscoreNotFound(`match ${matchId} not found`);
    }
    throw e;
  }
  if (!text) {
    throw new F.FlashscoreNotFound(
      `${matchId} has no match detail — golf, cycling, racing and the winter ` +
      "sports have no head-to-head events, so their standings come from " +
      "/flashscore/matches (which returns a leaderboard for those sports)");
  }
  const records = P.parseRecords(text);
  return records.length ? records[0] : {};
}

function _availableTabs(core) {
  const tokens = String(core.DX || "").split(",")
    .map((t) => t.trim()).filter((t) => t);
  const seen = [];
  for (const token of tokens) {
    const name = _TABS[token];
    if (name && !seen.includes(name)) seen.push(name);
  }
  return seen;
}

/** The shared header every detail endpoint repeats, so each response
 * stands on its own. */
function _coreSummary(matchId, core) {
  const bucket = P.toInt(core.DA);
  const stageId = P.toInt(core.DB);
  const sportId = P.toInt(core.DV);
  return {
    id: matchId,
    link: P.matchLink(matchId),
    sport: refs.sportRef(sportId),
    status: refs.statusOf(bucket),
    stage: refs.stageName(stageId) || refs.statusOf(bucket),
    stage_id: stageId,
    start_time: P.timestamp(core.DC),
    date: P.dateOf(core.DC),
    updated_at: P.timestamp(core.DD),
    home_score: P.toInt(core.DG),
    away_score: P.toInt(core.DH),
    winner: ({ H: "home", A: "away" })[P.clean(core.DJ)] ?? null,
    available_tabs: _availableTabs(core),
  };
}

/** The full match card: teams, competition, venue, status, scores, and
 * the tab list. The page is the only surface carrying the participants and
 * the competition together, so this is one HTML fetch plus nothing. */
async function getDetails({ match } = {}) {
  const matchId = _mid(match);
  let html;
  try {
    html = await F.getPage(`/match/${matchId}/`, { expect: matchId });
  } catch (e) {
    if (e instanceof F.FlashscoreNotFound) {
      // A leaderboard-sport id has no match page either; _core() explains
      // that case properly, and re-raises for an id that truly is unknown.
      await _core(matchId);
    }
    throw e;
  }
  const environment = H.pageEnvironment(html);
  if (!environment || Object.keys(environment).length === 0) {
    await _core(matchId);
    throw new F.FlashscoreNotFound(`match ${matchId} not found`);
  }
  const core = {};
  for (const entry of environment.common_feed || []) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      Object.assign(core, entry);
    }
  }
  for (const [k, v] of Object.entries(core)) core[k] = v == null ? "" : String(v);
  const summary = _coreSummary(matchId, core);
  const sportId = P.toInt(environment.sport_id) || (summary.sport || {}).id || null;
  summary.sport = refs.sportRef(sportId) || summary.sport;
  const header = environment.header || {};
  const tournament = header.tournament || {};
  const participants = environment.participantsData || {};
  const info = environment.event_info || {};
  const country = P.countryRef(header.country_id, header.country_name);
  let name = P.clean(tournament.tournament) || null;
  let roundName = null;
  if (name && name.includes(" - ")) {
    const index = name.indexOf(" - ");
    const head = name.slice(0, index);
    const tail = name.slice(index + 3);
    name = P.clean(head);
    roundName = P.clean(tail);
  }
  Object.assign(summary, {
    competition: {
      name,
      link: P.link(tournament.link),
      country,
    },
    round: roundName,
    home: _pageParticipant(participants.home, country),
    away: _pageParticipant(participants.away, country),
    is_national: Boolean(participants.is_national),
    has_statistics: Boolean(info.hasStats),
    has_player_statistics: Boolean(info.hasPlayerStats),
    has_missing_players: Boolean(info.hasMissingPlayers),
    audio_stream_link: P.clean(core.QJ) || P.clean(core.QQ),
  });
  return summary;
}

/** `participantsData.home` is a list — doubles/relay events carry two.
 *
 * The page gives each participant a country ID but leaves the name empty for
 * club sides, so the competition's own country supplies it when the IDs agree. */
function _pageParticipant(entries, fallbackCountry = null) {
  if (!entries || !entries.length) return null;
  const people = [];
  for (const entry of entries) {
    let country = P.countryRef(entry.country_id, entry.country);
    if (country && !country.name && fallbackCountry &&
        country.id === fallbackCountry.id) {
      country = { ...country, name: fallbackCountry.name };
    }
    people.push({
      id: P.clean(entry.id),
      name: P.clean(entry.name),
      short_name: P.clean(entry.three_char_name),
      link: P.link(entry.detail_link),
      logo: P.clean(entry.image_path),
      country,
      is_team: Boolean(entry.is_team),
    });
  }
  const first = { ...people[0] };
  if (people.length > 1) {
    first.name = people.filter((p) => p.name).map((p) => p.name).join(" / ") ||
      first.name;
    first.participants = people;
  }
  return first;
}

// ---- detail tabs ----------------------------------------------------------------------

async function _withCore(matchId, extra) {
  const core = await _core(matchId);
  const result = _coreSummary(matchId, core);
  Object.assign(result, extra);
  return result;
}

/** A readable name for a stat type the upstream ships without a label:
 * PENALTIES_COMMITTED -> "Penalties committed". */
function _statLabel(typeId) {
  const text = P.clean(typeId);
  if (!text) return null;
  const spaced = text.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

/** `df_sui_` — the incident list (goals, cards, substitutions, VAR) with
 * the score of each period and the running score after every goal. */
async function getSummary({ match } = {}) {
  const matchId = _mid(match);
  const [core, text] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_sui_${_SPORT_SLOT}_${matchId}`),
  ]);
  const periods = [];
  let current = null;
  for (const record of P.parseRecords(text)) {
    if ("AC" in record && !("III" in record)) {
      current = {
        period: P.clean(record.AC),
        // IG/IH are the goals scored IN this period (1st half 0-2, 2nd half
        // 1-1 for a 1-3), not a running score.
        home_score: P.toInt(record.IG),
        away_score: P.toInt(record.IH),
        incidents: [],
      };
      periods.push(current);
      continue;
    }
    if (!("III" in record) && !("IK" in record)) continue;
    const incident = {
      id: P.clean(record.III),
      team: ({ 1: "home", 2: "away" })[P.toInt(record.IA)] ?? null,
      minute: P.clean(record.IB),
      minute_number: P.toInt(record.IB),
      type: P.clean(record.IK),
      reason: P.clean(record.IL),
      description: P.clean(record.ICT),
      player: P.playerRef(record.IM, record.IF, { linkPath: record.IU }),
      assist_player: P.playerRef(record.IN, record.IO, { linkPath: record.IP }),
      // The running score after a goal lives in INX/IOX.
      home_score: P.toInt(record.INX),
      away_score: P.toInt(record.IOX),
    };
    if (current === null) {
      current = { period: null, home_score: null, away_score: null, incidents: [] };
      periods.push(current);
    }
    current.incidents.push(incident);
  }
  const result = _coreSummary(matchId, core);
  result.period_count = periods.length;
  result.incident_count = periods.reduce((sum, p) => sum + p.incidents.length, 0);
  result.periods = periods;
  return result;
}

/** `df_st_` — every published statistic, grouped by period and category.
 *
 * Values arrive as the site prints them ("38%", "81% (281/346)", "0.55"),
 * so each row keeps the display string AND a numeric reading of it. */
async function getStatistics({ match, period = null } = {}) {
  const matchId = _mid(match);
  const [core, text] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_st_${_SPORT_SLOT}_${matchId}`),
  ]);
  let periods = [];
  let currentPeriod = null;
  let currentGroup = null;
  for (const record of P.parseRecords(text)) {
    if ("SE" in record) {
      currentPeriod = { period: P.clean(record.SE), groups: [] };
      periods.push(currentPeriod);
      currentGroup = null;
      continue;
    }
    if ("SF" in record) {
      currentGroup = { category: P.clean(record.SF), statistics: [] };
      if (currentPeriod === null) {
        currentPeriod = { period: null, groups: [] };
        periods.push(currentPeriod);
      }
      currentPeriod.groups.push(currentGroup);
      continue;
    }
    if (!("SG" in record)) continue;
    if (currentGroup === null) {
      currentGroup = { category: null, statistics: [] };
      if (currentPeriod === null) {
        currentPeriod = { period: null, groups: [] };
        periods.push(currentPeriod);
      }
      currentPeriod.groups.push(currentGroup);
    }
    const homeText = P.clean(record.SH);
    const awayText = P.clean(record.SI);
    currentGroup.statistics.push({
      id: P.clean(record.SD),
      name: P.clean(record.SG),
      home: homeText,
      away: awayText,
      home_value: P.toFloat(homeText),
      away_value: P.toFloat(awayText),
    });
  }
  if (period) {
    const wanted = String(period).trim().toLowerCase();
    periods = periods.filter((p) => (p.period || "").toLowerCase() === wanted);
  }
  const result = _coreSummary(matchId, core);
  result.period_count = periods.length;
  result.periods = periods;
  return result;
}

/** Formations, starters, bench, coaches, ratings and the in-match
 * incidents attached to each player.
 *
 * Read from the `dlie2` persisted query the site's line-ups tab calls. The
 * old `df_li_` text feed answers "0" for every match since late 2026, which
 * left every side with no groups (chat 661). */
async function getLineups({ match } = {}) {
  const matchId = _mid(match);
  const [core, data] = await F.runParallel([
    async () => _core(matchId),
    async () => F.getGraphqlOptional("dlie2", { eventId: matchId, projectId: 2 }),
  ]);
  const result = _coreSummary(matchId, core);
  Object.assign(result, lineupsPayload(data));
  return result;
}

// `__typename` of a lineup incident -> the public type ("EventIncidentYellowRedCard"
// -> "yellow_red_card"); a type the site adds later still gets a name.
const _INCIDENT_PREFIX = "EventIncident";

function _incidentType(typename) {
  const name = String(typename || "").replace(_INCIDENT_PREFIX, "");
  return name.replace(/(?!^)(?=[A-Z])/g, "_").toLowerCase() || null;
}

function _lineupPlayerRef(player) {
  let image = null;
  for (const i of player.images || []) {
    if (i.variantType === 81) { image = i.path; break; }
  }
  return P.playerRef(player.id || player.participantId,
    player.listName || player.name, {
      slug: P.clean((player.participant || {}).url),
      imagePath: image,
    });
}

/** Every incident on a player, in the order the site lists them. A
 * substitution names the other player (`playerInId` on the one going off,
 * `playerOutId` on the one coming on). */
function _lineupIncidents(player, refsById) {
  const incidents = [];
  for (const item of player.incidents || []) {
    const data = item.incident || {};
    const partner = refsById[item.playerInId || item.playerOutId];
    incidents.push({
      type: _incidentType(item.__typename),
      minute: P.clean(data.minute),
      reasons: (data.reasons || []).map((x) => P.clean(x)).filter(Boolean),
      player: partner ? { ...partner } : null,
    });
  }
  return incidents;
}

/** Python str.title(): "red_card" -> "Red Card". */
function _titleCase(text) {
  return text.replace(/\S+/g, (word) =>
    word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
}

/** The single `incident` field kept from the text-feed era: the first
 * incident, with the substitution partner as `detail` and their link, or
 * the incident's name ("Red Card", "Goal") for everything else. */
function _legacyIncident(incidents) {
  if (!incidents.length) return null;
  const first = incidents[0];
  const partner = first.player;
  if (partner) {
    return { minute: first.minute, detail: partner.name, link: partner.link };
  }
  const label = _titleCase((first.type || "").replace(/_/g, " ")) || null;
  return { minute: first.minute, detail: label, link: null };
}

function _lineupEntry(player, refsById) {
  const roles = player.playerRoles || [];
  const suffixes = new Set(roles.map((r) => P.clean(r.suffix)));
  const titles = roles.map((r) => P.clean(r.title)).filter(Boolean);
  const incidents = _lineupIncidents(player, refsById);
  return {
    player: _lineupPlayerRef(player),
    shirt_number: P.toInt(player.number),
    surname: P.clean(player.fieldName) || P.clean(player.name),
    country: P.countryRef(null, player.teamName),
    rating: P.toFloat((player.rating || {}).value),
    role: titles.join(", ") || null,
    is_captain: suffixes.has("(C)"),
    is_goalkeeper: suffixes.has("(G)"),
    incident: _legacyIncident(incidents),
    incidents,
  };
}

/** The `dlie2` response -> {"home": side, "away": side}, each side
 * {formation, rating, groups: [{name, players}]}. Groups follow the site's
 * order (Starting Lineups, Substitutes, ...) with Coaches last. */
function lineupsPayload(data) {
  const sides = { home: { formation: null, rating: null, groups: [] },
                  away: { formation: null, rating: null, groups: [] } };
  const event = (data || {}).findEventById || {};
  const participants = event.eventParticipants || [];
  const refsById = {};
  for (const participant of participants) {
    for (const player of ((participant.lineup || {}).players) || []) {
      const ref = _lineupPlayerRef(player);
      if (ref && ref.id) refsById[ref.id] = ref;
    }
  }
  for (const participant of participants) {
    const side = ((participant.type || {}).side || "").toLowerCase();
    if (side !== "home" && side !== "away") continue;
    const lineup = participant.lineup || {};
    const entry = sides[side];
    entry.formation = P.clean((lineup.formation || {}).name);
    entry.rating = P.toFloat(participant.averageRating);
    const players = {};
    for (const p of lineup.players || []) if (p.id) players[p.id] = p;
    const placed = new Set();
    const groups = [...(lineup.groups || [])].sort((a, b) => (a.sortKey || 0) - (b.sortKey || 0));
    for (const group of groups) {
      const members = (group.playerIds || [])
        .filter((pid) => _has(players, pid)).map((pid) => players[pid]);
      if (!members.length) continue;
      for (const m of members) placed.add(m.id);
      entry.groups.push({
        name: P.clean(group.name),
        players: members.map((p) => _lineupEntry(p, refsById)),
      });
    }
    const rest = Object.entries(players)
      .filter(([pid]) => !placed.has(pid)).map(([, p]) => p);
    if (rest.length) {
      entry.groups.push({ name: null, players: rest.map((p) => _lineupEntry(p, refsById)) });
    }
    const coaches = lineup.coaches || {};
    if (coaches.players && coaches.players.length) {
      entry.groups.push({
        name: P.clean(coaches.name) || "Coaches",
        players: coaches.players.map((c) => _lineupEntry(c, refsById)),
      });
    }
  }
  return sides;
}

/** Per-player statistics. The feed tab is empty for football, so this
 * reads the two persisted queries the site uses: `epmsse` (the column
 * definitions and the squads) and `epmsd` (every value).
 *
 * Upstream publishes PMS data for football (live and finished) but NOT for
 * basketball and most other sports — verified live across provider ids
 * 1-10: `findEventPMSById` is null / entries empty even for finished NBA
 * games. When no PMS exists the endpoint answers an empty box score
 * (player_count: 0) rather than an error, matching the site's own empty
 * tab. A hard safety net additionally swallows any leaked NotFound /
 * BadRequest from the queries so a 404 upstream can never 404 the route. */
async function getPlayerStatistics({ match } = {}) {
  const matchId = _mid(match);
  const softPms = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof F.FlashscoreNotFound || e instanceof F.FlashscoreBadRequest) return {};
      throw e;
    }
  };
  const [core, meta, values] = await F.runParallel([
    async () => _core(matchId),
    async () => softPms(() => F.getGraphqlOptional("epmsse", { eventId: matchId, projectId: 2 })),
    async () => softPms(() => F.getGraphqlOptional("epmsd", { eventId: matchId, providerId: 7 })),
  ]);
  const result = _coreSummary(matchId, core);
  const holder = (meta || {}).findEventPMSById || {};
  const statsMeta = holder.stats || {};
  const types = {};
  for (const t of statsMeta.types || []) types[t.id] = t;
  const teams = {};
  for (const team of holder.teams || []) {
    teams[team.id] = {
      id: P.clean(team.id),
      name: P.clean(team.name),
      side: (team.side || "").toLowerCase() || null,
    };
  }
  const entries = {};
  const valuesHolder = (values || {}).findEventPMSById || {};
  for (const entry of ((valuesHolder.stats || {}).entries) || []) {
    (entries[entry.playerId] = entries[entry.playerId] || []).push(entry);
  }
  const ratings = {};
  for (const r of valuesHolder.ratings || []) ratings[r.participantId] = r;
  const players = [];
  for (const player of holder.players || []) {
    const participant = player.participant || {};
    const playerId = P.clean(participant.id);
    const position = player.position || {};
    const rating = ratings[playerId] || {};
    const stats = [];
    for (const entry of (entries[playerId] || [])) {
      const definition = types[entry.typeId] || {};
      stats.push({
        id: P.clean(entry.typeId),
        name: P.clean(definition.label) || _statLabel(entry.typeId),
        value: P.clean(entry.value),
        numeric_value: P.toFloat(entry.rawValue),
      });
    }
    const team = teams[player.teamId] || {};
    players.push({
      player: P.playerRef(playerId, participant.name, { slug: P.clean(participant.url) }),
      team: Object.keys(team).length ? team : null,
      side: team.side ?? null,
      position: P.clean(position.name),
      is_goalkeeper: Boolean(position.isGoalkeeper),
      is_starter: Boolean(player.inBaseLineup),
      rating: P.toFloat(rating.value),
      is_best_rated: Boolean(rating.isBestRating),
      statistic_count: stats.length,
      statistics: stats,
    });
  }
  result.categories = (statsMeta.typeGroups || []).map((g) => ({
    id: P.clean(g.id),
    name: P.clean(g.label),
    is_goalkeeper_only: Boolean(g.isGoalkeeperStat),
  }));
  result.player_count = players.length;
  result.players = players;
  return result;
}

/** `df_hh_` — the previous meetings plus each side's recent form, as the
 * site groups them ("Last matches: Sevilla", "Head-to-head"). */
async function getH2h({ match } = {}) {
  const matchId = _mid(match);
  const [core, text] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_hh_${_SPORT_SLOT}_${matchId}`),
  ]);
  const sections = [];
  let current = null;
  for (const record of P.parseRecords(text)) {
    if ("KA" in record) continue; // the surface filter ("Overall", "All surfaces")
    if ("KB" in record) {
      current = { name: P.clean(record.KB), matches: [] };
      sections.push(current);
      continue;
    }
    if (!("KP" in record)) continue;
    if (current === null) {
      current = { name: null, matches: [] };
      sections.push(current);
    }
    const homeGoals = P.toInt(record.KU);
    const awayGoals = P.toInt(record.KT);
    current.matches.push({
      id: P.clean(record.KP),
      link: P.matchLink(P.clean(record.KP)),
      date: P.dateOf(record.KC),
      start_time: P.timestamp(record.KC),
      competition: {
        name: P.clean(record.KF),
        short_name: P.clean(record.KI),
        country: P.countryRef(record.KG, record.KH),
      },
      home: P.teamRef(record.UQ, (P.clean(record.KJ) || "").replace(/^[*]+/, ""),
        { slug: P.clean(record.UE), logo: record.EC }),
      away: P.teamRef(record.UO, (P.clean(record.KK) || "").replace(/^[*]+/, ""),
        { slug: P.clean(record.UG), logo: record.ED }),
      home_score: homeGoals,
      away_score: awayGoals,
      score: P.clean(record.KL),
      result: ({ w: "win", l: "loss", d: "draw" })[P.clean(record.WIS)] ?? null,
      side: P.clean(record.KS),
    });
  }
  const result = _coreSummary(matchId, core);
  result.section_count = sections.length;
  result.sections = sections;
  return result;
}

/** `df_lc_` — the running text commentary, newest first as published. */
async function getCommentary({ match } = {}) {
  const matchId = _mid(match);
  const [core, text] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_lc_${_SPORT_SLOT}_${matchId}`),
  ]);
  const comments = [];
  for (const record of P.parseRecords(text)) {
    if (!("MD" in record)) continue;
    comments.push({
      minute: P.clean(record.MB),
      clock: P.clean(record.MK),
      icon: P.clean(record.MC),
      text: P.clean(record.MD),
      is_key_moment: P.toBool(record.MF),
      home_score: P.toInt(record.ML),
      away_score: P.toInt(record.MM),
    });
  }
  const result = _coreSummary(matchId, core);
  result.count = comments.length;
  result.comments = comments;
  return result;
}

/** `df_mr_` — the editorial match report, when one was written. */
async function getReport({ match } = {}) {
  const matchId = _mid(match);
  const [core, text] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_mr_${_SPORT_SLOT}_${matchId}`),
  ]);
  const tree = P.parseTree(text);
  const node = P.firstNode(tree, ["CO"]);
  const props = {};
  for (const found of P.iterNodes(tree, ["CO"])) {
    Object.assign(props, found.props);
  }
  const body = P.clean(props.CO);
  const result = _coreSummary(matchId, core);
  result.report = (node && (props.TL || body)) ? {
    title: P.clean(props.TL),
    link: P.link(props.LI),
    image: P.clean(props.CIU) || P.clean(props.IU),
    image_credit: P.clean(props.IPN),
    published_at: P.timestamp(props.PU),
    source: P.clean(props.NA),
    body: _stripMarkup(body),
  } : null;
  return result;
}

/** Report bodies use the site's own "[p][b]…[/b][/p]" markup. */
const _MARKUP_RE = /\[\/?[a-z][^\]]{0,20}\]/g;

function _stripMarkup(text) {
  if (text == null) return null;
  return P.clean(String(text).replace(_MARKUP_RE, " "));
}

/** Injuries and suspensions with the reason, whether the absence is
 * confirmed or only questionable, and how important the player is.
 *
 * Read from the `dmpe2` persisted query the site's missing-players block
 * calls. The old `df_scr_` text feed answers "0" for every match since
 * late 2026, the same move as the line-ups `df_li_` -> `dlie2`. */
async function getMissingPlayers({ match } = {}) {
  const matchId = _mid(match);
  const [core, data] = await F.runParallel([
    async () => _core(matchId),
    async () => F.getGraphqlOptional("dmpe2", { eventId: matchId, projectId: 2 }),
  ]);
  const sides = missingPlayersPayload(data);
  const result = _coreSummary(matchId, core);
  result.home = sides.home;
  result.away = sides.away;
  result.count = sides.home.length + sides.away.length;
  return result;
}

// The site's own labels: a confirmed absence sits under "Missing Players"
// ("Will not play" on predicted line-ups), an unsure one is badged "Questionable".
const _MISSING_SURE = "Will not play";
const _MISSING_UNSURE = "Questionable";

/** No `sortKey` sorts last, like the site's MAX_SAFE_INTEGER fallback. */
function _missingSortKey(entry) {
  const key = P.toInt((entry[0].player || {}).sortKey);
  return key != null ? key : Infinity;
}

/** The `dmpe2` response -> {"home": [...], "away": [...]}.
 *
 * Each side merges `missingPlayers` (confirmed) and `unsureMissingPlayers`
 * (questionable) and orders them by the player's `sortKey`, as the site
 * does. `importance` is the site's ring value for the player, out of the
 * side's `importance_total` (both null when the site has no rating). */
function missingPlayersPayload(data) {
  const sides = { home: [], away: [] };
  const event = (data || {}).findEventById || {};
  for (const participant of event.eventParticipants || []) {
    const side = ((participant.type || {}).side || "").toLowerCase();
    if (side !== "home" && side !== "away") continue;
    const lineup = participant.lineup || {};
    const rating = lineup.playerImportance || {};
    const importances = {};
    for (const i of rating.importances || []) {
      importances[i.id] = P.toInt(i.importance);
    }
    const total = P.toInt(rating.total);
    const entries = (lineup.missingPlayers || []).map((m) => [m, false])
      .concat((lineup.unsureMissingPlayers || []).map((m) => [m, true]));
    entries.sort(_missingSortKey);
    for (const [missing, unsure] of entries) {
      const player = missing.player || {};
      const playerId = P.clean(player.participantId);
      const first = (player.images || [])[0];
      const image = first ? first.path : null;
      sides[side].push({
        player: P.playerRef(playerId, player.listName || player.name, {
          slug: P.clean((player.participant || {}).url),
          imagePath: image,
        }),
        country: P.countryRef(null, player.teamName),
        reason: P.clean(missing.reason),
        likelihood: unsure ? _MISSING_UNSURE : _MISSING_SURE,
        is_questionable: unsure,
        importance: importances[playerId] ?? null,
        importance_total: _has(importances, playerId) ? total : null,
      });
    }
  }
  return sides;
}

/** `df_mh_` — the game-by-game point sequence of a racket-sport match,
 * plus `df_mhs_` for the game in progress. */
async function getPointByPoint({ match, set = null } = {}) {
  const matchId = _mid(match);
  const [core, text, live] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_mh_${_SPORT_SLOT}_${matchId}`),
    async () => _feed(`df_mhs_${_SPORT_SLOT}_${matchId}`),
  ]);
  let sets = [];
  let current = null;
  for (const record of P.parseRecords(text)) {
    if ("HA" in record) {
      current = { name: P.clean(record.HA), games: [] };
      sets.push(current);
      continue;
    }
    if (!("HL" in record) && !("HK" in record)) continue;
    if (current === null) {
      current = { name: null, games: [] };
      sets.push(current);
    }
    current.games.push({
      home_games: P.toInt(record.HC),
      away_games: P.toInt(record.HE),
      server: ({ 1: "home", 2: "away" })[P.toInt(record.HG)] ?? null,
      winner: ({ 1: "home", 2: "away" })[P.toInt(record.HK)] ?? null,
      // HH names the side that lost its serve, so any value is a break.
      is_break: Boolean(P.clean(record.HH)),
      points: (P.clean(record.HL) || "").split(",")
        .filter((p) => p.trim()).map((p) => _point(p)),
    });
  }
  if (set) {
    const wanted = String(set).trim().toLowerCase();
    sets = sets.filter((s) => {
      const name = (s.name || "").toLowerCase();
      return name.includes(wanted) || wanted === name.replace(/set /g, "");
    });
  }
  const result = _coreSummary(matchId, core);
  result.set_count = sets.length;
  result.sets = sets;
  result.current_game = _currentGame(live);
  return result;
}

// A point's score carries trailing markers: |B1| break point, |B2| set
// point, |B3| match point (read off set- and match-ending games).
const _POINT_MARKER_RE = /\|([A-Z]\d+)\|/g;

function _point(text) {
  const markers = new Set();
  for (const m of String(text).matchAll(_POINT_MARKER_RE)) markers.add(m[1]);
  return {
    score: P.clean(String(text).replace(_POINT_MARKER_RE, "")),
    is_break_point: markers.has("B1"),
    is_set_point: markers.has("B2"),
    is_match_point: markers.has("B3"),
  };
}

function _currentGame(text) {
  const tree = P.parseTree(text);
  const sideMap = { 1: "home", 2: "away" };
  const points = [];
  for (const node of P.iterNodes(tree, ["SC"])) {
    points.push({
      side: sideMap[P.toInt(node.props.PT_1)] ?? sideMap[P.toInt(node.props.PT)] ?? null,
      value: P.clean(node.props.VA),
    });
  }
  const header = P.firstNode(tree, ["HD"]);
  if (!points.length && header === null) return null;
  const kept = points.filter((p) => p.value != null);
  return {
    name: header ? P.clean(header.props.VA) : null,
    points: kept.length ? kept : null,
  };
}

/** The competition table as the match page shows it — `df_to_` keyed on
 * the match, so a caller never has to resolve the competition first. */
async function getStandings({ match, type = "overall", line = "all" } = {}) {
  const matchId = _mid(match);
  const tab = refs.standingsTab(type, line);
  const [core, text] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_to_${_SPORT_SLOT}_${matchId}_${tab}`),
  ]);
  const result = _coreSummary(matchId, core);
  Object.assign(result, standingsPayload(text, type, line));
  return result;
}

/** `df_tt_` — the competition's scoring chart, keyed on the match. */
async function getTopScorers({ match } = {}) {
  const matchId = _mid(match);
  const [core, text] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_tt_${_SPORT_SLOT}_${matchId}`),
  ]);
  const result = _coreSummary(matchId, core);
  Object.assign(result, topScorersPayload(text));
  return result;
}

/** `oce` — the full bookmaker comparison for one match.
 *
 * Which bookmakers appear depends on `geo` (the upstream's own geo-IP
 * parameter), not on where this service runs, so a caller in any market
 * can ask for that market's prices. */
async function getOdds({ match, bet_type = null, bet_scope = null, geo = "US" } = {}) {
  const matchId = _mid(match);
  const [core, payload, sides] = await F.runParallel([
    async () => _core(matchId),
    async () => F.getGraphqlOptional("oce", {
      eventId: matchId, projectId: 2,
      geoIpCode: (geo || "US").toUpperCase(), geoIpSubdivisionCode: "",
    }, { odds: true }),
    async () => _participantSides(matchId),
  ]);
  const holder = (payload || {}).findOddsByEventId || {};
  const bookmakers = {};
  for (const entry of ((holder.settings || {}).bookmakers) || []) {
    const book = entry.bookmaker || {};
    bookmakers[book.id] = {
      id: book.id,
      name: P.clean(book.name),
      order: entry.numOrder,
    };
  }
  const markets = [];
  for (const row of holder.odds || []) {
    if (bet_type && String(row.bettingType || "").toUpperCase() !== String(bet_type).toUpperCase()) {
      continue;
    }
    if (bet_scope && String(row.bettingScope || "").toUpperCase() !== String(bet_scope).toUpperCase()) {
      continue;
    }
    const marketType = (row.bettingType || "").toUpperCase();
    const selections = [];
    for (const odd of row.odds || []) {
      let handicap = odd.handicap;
      if (handicap && typeof handicap === "object" && !Array.isArray(handicap)) {
        handicap = handicap.value;
      }
      selections.push({
        selection: _oddsSelection(marketType, odd, sides),
        value: P.toFloat(odd.value),
        opening_value: P.toFloat(odd.opening),
        handicap: P.toFloat(handicap),
        score: P.clean(odd.score),
        is_active: Boolean(odd.active),
      });
    }
    markets.push({
      bookmaker: bookmakers[row.bookmakerId] ||
        { id: row.bookmakerId, name: null },
      bet_type: P.clean(row.bettingType),
      bet_scope: P.clean(row.bettingScope),
      has_live_betting: Boolean(row.hasLiveBettingOffers),
      selections,
    });
  }
  const result = _coreSummary(matchId, core);
  result.geo = (geo || "US").toUpperCase();
  result.bookmaker_count = Object.keys(bookmakers).length;
  result.market_count = markets.length;
  result.markets = markets;
  return result;
}

// Double chance names the team that goes WITH the draw; the pick with no
// participant is "either team wins".
const _DOUBLE_CHANCE = { home: "home_or_draw", away: "draw_or_away" };

/** The pick an odds item stands for. Markets name it in different fields:
 * a participant id (1X2, handicaps, draw no bet), `selection` (over/under,
 * odd/even), `bothTeamsToScore`, `score` (correct score) or `winner`
 * (half-time/full-time, e.g. "1/X"). */
function _oddsSelection(marketType, odd, sides) {
  const participant = P.clean(odd.eventParticipantId);
  const side = participant ? (sides[participant] ?? null) : null;
  if (marketType === "DOUBLE_CHANCE") {
    return _DOUBLE_CHANCE[side] ?? "home_or_away";
  }
  if (typeof odd.bothTeamsToScore === "boolean") {
    return odd.bothTeamsToScore ? "yes" : "no";
  }
  for (const key of ["selection", "score", "winner"]) {
    const text = P.clean(odd[key]);
    if (text) return key === "selection" ? text.toLowerCase() : text;
  }
  if (participant) return side;
  return "draw";
}

/** {event_participant_id: "home"|"away"} — odds rows name their pick by
 * the event-participant id, which is NOT the team id. */
async function _participantSides(matchId) {
  const payload = await F.getGraphqlOptional("dsos2", { eventId: matchId, projectId: 2 });
  const holder = (payload || {}).findEventById || {};
  const sides = {};
  for (const participant of holder.eventParticipants || []) {
    const side = ((participant.type || {}).side || "").toLowerCase();
    if (participant.id && side) sides[participant.id] = side;
  }
  return sides;
}

/** `fsned` lists the article ids attached to a match; `nah` fetches each. */
async function getNews({ match } = {}) {
  const matchId = _mid(match);
  const [core, layout] = await F.runParallel([
    async () => _core(matchId),
    async () => F.getGraphqlOptional("fsned", {
      projectId: 2, entityId: matchId, layoutTypeId: 2,
    }),
  ]);
  const holder = (layout || {}).findNewsLayoutForEventDetail || {};
  const ids = [];
  for (const section of holder.sections || []) {
    for (const article of section.articles || []) {
      const articleId = article.id;
      if (articleId && !ids.includes(articleId)) ids.push(articleId);
    }
  }
  const articles = [];
  if (ids.length) {
    const wanted = ids.slice(0, 12);
    const mapping = {};
    for (const aid of wanted) mapping[aid] = () => F.getGraphql("nah", { articleId: aid });
    const fetched = await F.gather(mapping);
    for (const articleId of wanted) {
      const article = articleFromPayload(fetched[articleId]);
      if (article) articles.push(article);
    }
  }
  const result = _coreSummary(matchId, core);
  result.count = articles.length;
  result.articles = articles;
  return result;
}

/** `df_tv_` and `df_dos_` — TV channels and streaming providers, plus the
 * audio commentary stream the core feed carries. */
async function getBroadcasts({ match, geo = null } = {}) {
  const matchId = _mid(match);
  const [core, tvText, streamText] = await F.runParallel([
    async () => _core(matchId),
    async () => _feed(`df_tv_${_SPORT_SLOT}_${matchId}`),
    async () => _feed(`df_dos_${_SPORT_SLOT}_${matchId}_`),
  ]);
  const channels = [];
  for (const record of P.parseRecords(tvText)) {
    const name = P.clean(record.BN) || P.clean(record.TVB);
    if (!name) continue;
    channels.push({
      name,
      id: P.toInt(record.TVI),
      link: P.link(record.BU),
      country: P.clean(record.TVC),
    });
  }
  const providers = [];
  for (const record of P.parseRecords(streamText)) {
    const raw = record.AL;
    if (!raw) continue;
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      continue;
    }
    for (const entries of Object.values(payload || {})) {
      for (const entry of entries || []) {
        providers.push({
          name: P.clean(entry.BN),
          id: entry.BI || entry.TVI,
          link: P.link(entry.BU),
          logo: P.clean(entry.IU),
        });
      }
    }
  }
  const result = _coreSummary(matchId, core);
  result.geo = (geo || "").toUpperCase() || null;
  result.tv_channels = channels;
  result.streaming_providers = providers;
  result.audio_stream_link = P.clean(core.QJ) || P.clean(core.QQ);
  return result;
}

// ---- shared payload builders (also used by tournaments.js / teams.js) ----------------

/** A `to_`/`df_to_` table -> {type, line, standings, ...}.
 *
 * One feed shape serves four very different tables, so a row only carries
 * the columns its own table published: points/goals for a league table,
 * over/under counts for the totals table, a 3x3 matrix for half-time
 * /full-time, and a form strip for the form table.
 *
 * The over/under feed ignores the line in its own name and always answers
 * with EVERY line, split into `ETI`-marked sections (verified: the 6:3 and
 * 6:8 tabs return byte-identical bodies), so the line is applied here. Each
 * row then carries the `line` it belongs to, and `available_lines` says
 * which ones this competition publishes. */
function standingsPayload(text, typeName, line) {
  let rows = [];
  let title = null;
  let subtitle = null;
  let currentLine = null;
  const available = [];
  for (const record of P.parseRecords(text)) {
    if ("TZ" in record) {
      title = P.clean(record.TZ);
      subtitle = P.clean(record.TZS);
      continue;
    }
    if ("ETI" in record && !("TR" in record)) {
      const marker = P.clean(record.ETI);
      currentLine = (marker == null || marker === "0") ? null : marker;
      if (currentLine && !available.includes(currentLine)) available.push(currentLine);
      continue;
    }
    if ("LMS" in record || "LMU" in record) {
      if (rows.length) {
        const last = rows[rows.length - 1];
        (last.recent_matches = last.recent_matches || []).push(_formMatch(record));
      }
      continue;
    }
    if (!("TI" in record) && !("TN" in record)) continue;
    const [goalsFor, goalsAgainst] = _splitGoals(record.TG);
    const row = {
      rank: P.toInt(record.TR),
      team: P.teamRef(record.TI, record.TN, { linkPath: record.TIU }),
      matches_played: P.toInt(record.TM),
      points: P.toInt(record.TP),
      zone: P.clean(record.TU),
      zone_colour: P.clean(record.TUC),
    };
    const wins = P.toInt(record.TW);
    const draws = P.toInt(record.TDR);
    const losses = P.toInt(record.TL);
    if (wins != null || draws != null || losses != null) {
      Object.assign(row, { wins, draws, losses });
    }
    if (goalsFor != null || goalsAgainst != null) {
      Object.assign(row, {
        goals_for: goalsFor,
        goals_against: goalsAgainst,
        goal_difference: P.toInt(record.TPF),
      });
    }
    if (record.TPK) row.points_per_match = P.toFloat(record.TPK);
    if (record.OUO || record.OUU) {
      Object.assign(row, {
        over: P.toInt(record.OUO),
        under: P.toInt(record.OUU),
        average_goals: P.toFloat(record.TGM),
      });
    }
    const matrix = {};
    for (const [key, feedKey] of [
      ["win_win", "HWW"], ["win_draw", "HWD"], ["win_loss", "HWL"],
      ["draw_win", "HDW"], ["draw_draw", "HDD"], ["draw_loss", "HDL"],
      ["loss_win", "HLW"], ["loss_draw", "HLD"], ["loss_loss", "HLL"],
    ]) {
      matrix[key] = P.toInt(record[feedKey]);
    }
    if (Object.values(matrix).some((v) => v != null)) row.half_time_full_time = matrix;
    if (currentLine) row.line = currentLine;
    const filtered = {};
    for (const [k, v] of Object.entries(row)) {
      if (v != null || k === "team" || k === "rank") filtered[k] = v;
    }
    rows.push(filtered);
  }
  const wanted = String(line || "all").trim().toLowerCase();
  if (available.length && wanted !== "all") {
    rows = rows.filter((r) => r.line === wanted);
  }
  return {
    type: typeName,
    line: wanted === "all" ? null : wanted,
    available_lines: available.length ? available : null,
    title,
    variant: subtitle,
    count: rows.length,
    standings: rows,
  };
}

/** "28:6" -> (28, 6). */
function _splitGoals(value) {
  const text = P.clean(value);
  if (!text || !text.includes(":")) return [null, null];
  const index = text.indexOf(":");
  return [P.toInt(text.slice(0, index)), P.toInt(text.slice(index + 1))];
}

/** One entry of a standings row's recent-form strip. */
function _formMatch(record) {
  return {
    id: P.clean(record.LME),
    link: P.matchLink(P.clean(record.LME)),
    result: ({ w: "win", l: "loss", d: "draw" })[P.clean(record.LMU)] ?? null,
    is_upcoming: P.clean(record.LMU) === "upcoming",
    start_time: P.timestamp(record.LMC),
    home: P.teamRef(record.LMH, record.LMJ),
    away: P.teamRef(record.LMA, record.LMK),
    home_score: P.toInt(record.LMF),
    away_score: P.toInt(record.LMG),
  };
}

/** A `tt_`/`df_tt_` chart -> ranked scorers with their team and country. */
function topScorersPayload(text) {
  const rows = [];
  for (const record of P.parseRecords(text)) {
    if (!("UP" in record) && !("UF" in record)) continue;
    rows.push({
      rank: P.toInt(record.UA),
      player: P.playerRef(record.UP, record.UF, { linkPath: record.UUR }),
      team: P.teamRef(record.UT, record.UU, {
        shortName: record.UUS, linkPath: record.UUU,
      }),
      country: P.countryRef(record.UC, record.UCN),
      position: P.clean(record.UPN),
      goals: P.toInt(record.UH),
      assists: P.toInt(record.UK),
      points: P.toInt(record.UJ),
    });
  }
  return { count: rows.length, top_scorers: rows };
}

/** A `nah` persisted-query result -> one news article. */
function articleFromPayload(payload) {
  const article = (payload || {}).findCatArticleById || {};
  if (!article || Object.keys(article).length === 0) return null;
  const images = article.images || [];
  const largest = images.length ? images[images.length - 1] : {};
  const articleId = P.clean(article.id);
  const slug = P.clean(article.slug);
  return {
    id: articleId,
    title: P.clean(article.title),
    // The article page lives at /news/<slug>/<id>/ — both halves required.
    link: slug && articleId ? P.link(`/news/${slug}/${articleId}/`) : null,
    slug,
    published_at: P.timestamp(article.publishedAt),
    edited_at: P.timestamp(article.editedAt),
    type: P.clean(article.type),
    image: P.clean(largest.url),
    image_credit: P.clean(largest.credit),
    image_caption: P.clean(largest.altText),
  };
}

module.exports = {
  // endpoints
  getMatches, getLiveMatches, getLiveUpdates, getDetails, getSummary,
  getStatistics, getLineups, getPlayerStatistics, getH2h, getCommentary,
  getReport, getMissingPlayers, getPointByPoint, getStandings, getTopScorers,
  getOdds, getNews, getBroadcasts,
  // shared payload helpers (also used by tournaments.js / teams.js)
  standingsPayload, topScorersPayload, missingPlayersPayload, lineupsPayload,
  articleFromPayload,
};

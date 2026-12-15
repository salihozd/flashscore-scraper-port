"use strict";
/** Match row parsing (port of the match-row half of flashscore/parsers.py). */

const P = require("./parsers");
const refs = require("./refs");

// Period score keys: BA/BB is period 1, BC/BD period 2, and so on in pairs.
// Football sends only BC/BD and they carry the HALF-TIME score.
const PERIOD_KEYS = [["BA", "BB"], ["BC", "BD"], ["BE", "BF"], ["BG", "BH"],
                     ["BI", "BJ"], ["BK", "BL"], ["BM", "BN"]];

function _periodName(sportId, index) {
  if (sportId === 1) {
    // The day feed carries the second half in slot 2 (BC/BD).
    return ({ 1: "1st Half", 2: "2nd Half" })[index] || `Period ${index}`;
  }
  if ([2, 12, 17, 25, 21].includes(sportId)) return `Set ${index}`;     // racket / net
  if ([3, 5, 18].includes(sportId)) return `Quarter ${index}`;          // basketball family
  return `Period ${index}`;
}

/** [{name, home, away}] for the per-period columns a sport publishes. */
function _periodScores(row, sportId) {
  const periods = [];
  for (let index = 1; index <= PERIOD_KEYS.length; index++) {
    const [homeKey, awayKey] = PERIOD_KEYS[index - 1];
    const home = P.toInt(row[homeKey]);
    const away = P.toInt(row[awayKey]);
    if (home == null && away == null) continue;
    periods.push({ name: _periodName(sportId, index), home, away });
  }
  return periods;
}

/** True when a row is one competitor's standing in a field event rather than
 * a head-to-head match (golf, cycling, horse racing, winter sports). */
function isLeaderboardRow(row, sportId = null) {
  if (row.PY || row.AF) return false;
  return Boolean(row.NI) || refs.NO_DUEL_SPORTS.has(sportId);
}

/** One competitor's line of a golf / cycling / racing leaderboard. */
function leaderboardRow(row, header = null, { sportId = null } = {}) {
  const entryId = P.clean(row.AA);
  const out = {
    id: entryId,
    position: P.toInt(row.NI),
    competitor: _matchSide(row, "home"),
    status: refs.statusOf(P.toInt(row.AB)),
    stage: refs.stageName(P.toInt(row.AC)),
    score: P.clean(row.AG),           // e.g. "-7" to par
    score_value: P.toFloat(row.AG),
    total: P.toInt(row.BI),           // strokes / time value
    start_time: P.timestamp(row.AD),
    end_time: P.timestamp(row.AP) || P.timestamp(row.AO),
    date: P.dateOf(row.AD),
  };
  if (header) out.competition = P.competitionRef(header);
  return out;
}

/** The extra facts a no-duel competition header carries (ZN packs them as
 * "start|end|par|prize"). */
function eventMeta(header) {
  if (!header) return null;
  const packed = String(header.ZN || "").split("|");
  const meta = {
    starts_at: packed.length > 0 ? P.timestamp(packed[0]) : null,
    ends_at: packed.length > 1 ? P.timestamp(packed[1]) : null,
    par: packed.length > 2 ? P.toInt(packed[2]) : null,
    prize_fund: P.clean(header.ZP) || (packed.length > 3 ? P.clean(packed[3]) : null),
  };
  return Object.values(meta).some((v) => v != null) ? meta : null;
}

/** The home/away participant of a list row. Tennis rows add the player's
 * country (CA/CB + FU/FV) where team sports leave it empty. */
function _matchSide(row, side) {
  const keys = side === "home"
    ? { id: "PX", name: "AE", full: "FH", slug: "WU", logo: "OA", short: "WM", countryId: "CA", country: "FU" }
    : { id: "PY", name: "AF", full: "FK", slug: "WV", logo: "OB", short: "WN", countryId: "CB", country: "FV" };
  const ref = P.teamRef(row[keys.id], row[keys.name], {
    slug: P.clean(row[keys.slug]), logo: row[keys.logo], shortName: row[keys.short],
  });
  if (ref == null) return null;
  const fullName = P.clean(row[keys.full]);
  if (fullName && fullName !== ref.name) ref.full_name = fullName;
  const country = P.countryRef(row[keys.countryId], row[keys.country]);
  if (country) ref.country = country;
  return ref;
}

/** One `AA` record from a list / results / fixtures feed -> a match object.
 * `header` is the competition record that preceded it in the same feed. */
function matchRow(row, header = null, { sportId = null } = {}) {
  const matchId = P.clean(row.AA);
  const bucket = P.toInt(row.AB);
  const stageId = P.toInt(row.AC);
  const sport = sportId != null ? sportId : P.toInt(row.DV);
  const winner = P.toInt(row.AS);
  const periods = _periodScores(row, sport);
  const out = {
    id: matchId,
    link: P.matchLink(matchId),
    status: refs.statusOf(bucket),
    stage: refs.stageName(stageId) || refs.statusOf(bucket),
    stage_id: stageId,
    start_time: P.timestamp(row.AD),
    date: P.dateOf(row.AD),
    end_time: P.timestamp(row.AO),
    round: P.clean(row.ER),
    note: P.clean(row.AM),
    home: _matchSide(row, "home"),
    away: _matchSide(row, "away"),
    home_score: P.toInt(row.AG),
    away_score: P.toInt(row.AH),
    winner: ({ 1: "home", 2: "away", 0: "draw" })[P.toInt(row.AS)] || null,
    periods: periods.length ? periods : null,
    has_live_coverage: P.toBool(row.AN),
  };
  if (header) out.competition = P.competitionRef(header);
  // Tennis serves the current game's points in WA/WB and the server in WC.
  if (row.WA || row.WB) {
    out.current_game = {
      home_points: P.clean(row.WA),
      away_points: P.clean(row.WB),
      serving: ({ 1: "home", 2: "away" })[P.toInt(row.WC)] || null,
    };
  }
  return out;
}

/** A whole list feed -> [match], each carrying its competition header. With
 * `leaderboard=true` the rows of a no-duel sport are emitted as leaderboard
 * entries instead. */
function matchList(text, { sportId = null, leaderboard = false } = {}) {
  let header = null;
  const rows = [];
  for (const record of P.parseRecords(text)) {
    if ("ZA" in record) {
      header = record;
    } else if ("AA" in record) {
      if (leaderboard && isLeaderboardRow(record, sportId)) {
        rows.push(leaderboardRow(record, header, { sportId }));
      } else {
        rows.push(matchRow(record, header, { sportId }));
      }
    }
  }
  return rows;
}

/** [match] -> [{competition, matches}] preserving the feed's own order. The
 * per-match `competition` key is dropped once it is on the group. */
function groupByCompetition(matches) {
  const groups = [];
  const index = {};
  for (const item of matches) {
    const competition = item.competition || {};
    delete item.competition;
    const key = competition.stage_id || competition.id || competition.name;
    if (!(key in index)) {
      index[key] = { competition: Object.keys(competition).length ? competition : null, matches: [] };
      groups.push(index[key]);
    }
    index[key].matches.push(item);
  }
  return groups;
}

/** The block routes.paginate() lifts into the flat gateway shape. */
function pagination(page, perPage, totalCount) {
  let totalPages = 0;
  if (totalCount && perPage) {
    totalPages = Math.ceil(parseInt(String(totalCount), 10) / parseInt(String(perPage), 10));
  }
  return { page, items_per_page: perPage, total_pages: totalPages, total_count: totalCount };
}

module.exports = {
  isLeaderboardRow, leaderboardRow, eventMeta, _matchSide, _periodScores,
  matchRow, matchList, groupByCompetition, pagination,
};


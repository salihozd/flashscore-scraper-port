"use strict";
/** Flashscore reference parsing (port of flashscore/refs.py): ONE param per
 * input that auto-detects its forms — a bare Flashscore id OR a pasted
 * flashscore.com link. Also the resolver helpers the routes share. */

const { ValueError } = require("./errors");
const tables = require("./refs_tables");

const {
  ID_RE, SPORTS, SPORT_NAMES, SLUG_TO_SPORT, SPORT_ALIASES,
  STANDINGS_TYPES, OVER_UNDER_LINES, STATUS_BUCKETS, STAGES,
} = tables;

// ---- helpers --------------------------------------------------------------------

function _isFlashscoreUrl(value) {
  if (!value.startsWith("http://") && !value.startsWith("https://") &&
      !value.startsWith("//") && !value.startsWith("www.") && !value.startsWith("/")) {
    return false;
  }
  if (value.startsWith("/")) return true;
  const url = value.includes("://") ? value : "https://" + value.replace(/^\/+/, "");
  let host = "";
  try {
    host = (new URL(url).hostname || "").toLowerCase();
  } catch {
    return false;
  }
  return host.includes("flashscore") || host.includes("livesport");
}

function _pathOf(value) {
  if (value.startsWith("/")) return { path: value, query: {} };
  const url = value.includes("://") ? value : "https://" + value.replace(/^\/+/, "");
  const parsed = new URL(url);
  const query = {};
  for (const [k, v] of parsed.searchParams.entries()) {
    if (!(k in query)) query[k] = v;
  }
  return { path: parsed.pathname, query };
}

function _idAfter(parts, segment) {
  const idx = parts.indexOf(segment);
  if (idx === -1) return null;
  for (const candidate of parts.slice(idx + 1, idx + 4)) {
    if (ID_RE.test(candidate)) return candidate;
  }
  return null;
}

function _asInt(value) {
  if (value == null) return null;
  const n = parseInt(String(value), 10);
  return Number.isNaN(n) ? null : n;
}

// ---- match ----------------------------------------------------------------------

function resolveMatch(value) {
  value = String(value == null ? "" : value).trim();
  if (!value) throw new ValueError("match is required");
  if (ID_RE.test(value)) return value;
  if (_isFlashscoreUrl(value)) {
    const { path, query } = _pathOf(value);
    const mid = query.mid;
    if (mid && ID_RE.test(mid)) return mid;
    const parts = path.split("/").filter(Boolean);
    const found = _idAfter(parts, "match");
    if (found) return found;
    throw new ValueError("could not find a match id in that flashscore.com link " +
      "(expected /match/<id>/ or ?mid=<id>)");
  }
  throw new ValueError("match must be a Flashscore match id (e.g. GCxZ2uHc) " +
    "or a flashscore.com match link");
}

// ---- teams / players (-> {id, slug}) -----------------------------------------------

/** Resolves to {id, slug}: the site's own pages are addressed as
 * /<segment>/<slug>/<id>/ and REJECT a wrong slug with a 404, so a link
 * carries one bit a bare id does not. */
function _entityResolver(kind, segment, example) {
  return function resolve(value) {
    // Idempotent: the validation layer resolves the param once, and the
    // endpoint function then calls this again on what it was handed.
    if (value != null && typeof value === "object" && !Array.isArray(value)) {
      if (value.id) return { id: value.id, slug: value.slug || null };
      throw new ValueError(`${kind} is required`);
    }
    value = String(value == null ? "" : value).trim();
    if (!value) throw new ValueError(`${kind} is required`);
    if (ID_RE.test(value)) return { id: value, slug: null };
    if (_isFlashscoreUrl(value)) {
      const { path } = _pathOf(value);
      const parts = path.split("/").filter(Boolean);
      if (!parts.includes(segment) && !parts.some((p) => ID_RE.test(p))) {
        throw new ValueError(`that flashscore.com link is not a ${kind} page ` +
          `(expected a /${segment}/<slug>/<id>/ path)`);
      }
      const found = _idAfter(parts, segment);
      if (found) {
        const index = parts.indexOf(found);
        const slug = (index >= 1 && parts[index - 1] !== segment) ? parts[index - 1] : null;
        return { id: found, slug };
      }
      // Some links carry extra tab segments after the id.
      for (let position = parts.length - 1; position >= 0; position--) {
        if (ID_RE.test(parts[position])) {
          const slug = position >= 1 ? parts[position - 1] : null;
          return { id: parts[position], slug: (slug && slug !== segment) ? slug : null };
        }
      }
      throw new ValueError(`could not find a ${kind} id in that flashscore.com link ` +
        `(expected a /${segment}/<slug>/<id>/ path)`);
    }
    throw new ValueError(`${kind} must be a Flashscore ${kind} id (e.g. ${example}) ` +
      `or a flashscore.com ${kind} link`);
  };
}

const resolveTeam = _entityResolver("team", "team", "W8mj7MDD");
const resolvePlayer = _entityResolver("player", "player", "ne2xCTJj");

// ---- rankings ----------------------------------------------------------------------

/** A ranking table in any of the three forms callers hold:
 *   * the 8-character ranking id the `ran_` feed takes (dSJr14Y8)
 *   * a rankings page link (/tennis/rankings/wta/) — carries no id
 *   * the numeric tab id /flashscore/rankings returns (35853)
 * -> {id, path, tab_id}, exactly one of them set. */
function resolveRanking(value) {
  if (value != null && typeof value === "object" && !Array.isArray(value)) {
    if (value.id || value.path || value.tab_id) {
      return { id: value.id || null, path: value.path || null, tab_id: value.tab_id || null };
    }
    throw new ValueError("ranking is required");
  }
  value = String(value == null ? "" : value).trim();
  if (!value) throw new ValueError("ranking is required");
  if (ID_RE.test(value) && !/^\d+$/.test(value)) {
    return { id: value, path: null, tab_id: null };
  }
  if (/^\d+$/.test(value) && value.length <= 9) {
    return { id: null, path: null, tab_id: value };
  }
  if (_isFlashscoreUrl(value)) {
    const { path } = _pathOf(value);
    const parts = path.split("/").filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      if (ID_RE.test(parts[i]) && !/^\d+$/.test(parts[i])) {
        return { id: parts[i], path: null, tab_id: null };
      }
    }
    if (parts.includes("rankings") && parts[0] in SLUG_TO_SPORT) {
      const keep = parts.slice(0, parts.indexOf("rankings") + 2);
      return { id: null, path: "/" + keep.join("/") + "/", tab_id: null };
    }
  }
  throw new ValueError("ranking must be a Flashscore ranking id (e.g. dSJr14Y8), a rankings " +
    "page link (e.g. https://www.flashscore.com/tennis/rankings/atp/) or " +
    "a tab id from /flashscore/rankings");
}

// ---- articles -------------------------------------------------------------------------

function resolveArticle(value) {
  value = String(value == null ? "" : value).trim();
  if (!value) throw new ValueError("article is required");
  if (ID_RE.test(value)) return value;
  if (_isFlashscoreUrl(value)) {
    const { path } = _pathOf(value);
    const parts = path.split("/").filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      if (ID_RE.test(parts[i])) return parts[i];
    }
  }
  throw new ValueError("article must be a Flashscore article id or a flashscore.com news link");
}

// ---- tournaments --------------------------------------------------------------------------

/** A competition reference:
 *   * a league path or link — "/football/spain/laliga/" -> {path}
 *   * "<tournament_id>:<stage_id>" -> {tournament_id, stage_id}
 *   * a bare id is NOT accepted: the feeds need both halves. */
function resolveTournament(value) {
  if (value != null && typeof value === "object" && !Array.isArray(value)) {
    if (value.path || (value.tournament_id && value.stage_id)) {
      return { path: value.path || null, tournament_id: value.tournament_id || null,
               stage_id: value.stage_id || null };
    }
    throw new ValueError("tournament is required");
  }
  value = String(value == null ? "" : value).trim();
  if (!value) throw new ValueError("tournament is required");
  if (value.includes(":") && !value.startsWith("http") && !value.startsWith("//")) {
    const [left, right] = value.split(":").map((s) => s.trim());
    if (ID_RE.test(left) && ID_RE.test(right)) {
      return { tournament_id: left, stage_id: right, path: null };
    }
    throw new ValueError("tournament id pair must look like <tournament_id>:<stage_id> " +
      "(e.g. QeI1Oeyi:dWdJXP6U)");
  }
  if (_isFlashscoreUrl(value)) {
    const { path } = _pathOf(value);
    const parts = path.split("/").filter(Boolean);
    // Drop trailing tab segments so /laliga/results/ and /laliga/ agree.
    const TABS = ["results", "fixtures", "standings", "archive",
                  "draw", "news", "odds", "summary", "table"];
    while (parts.length && TABS.includes(parts[parts.length - 1])) parts.pop();
    if (parts.length < 2 || !(parts[0] in SLUG_TO_SPORT)) {
      throw new ValueError("tournament link must be a flashscore.com competition page " +
        "(e.g. https://www.flashscore.com/football/spain/laliga/)");
    }
    return { path: "/" + parts.join("/") + "/", tournament_id: null, stage_id: null };
  }
  throw new ValueError("tournament must be a flashscore.com competition link " +
    "(e.g. /football/spain/laliga/) or a <tournament_id>:<stage_id> pair " +
    "(e.g. QeI1Oeyi:dWdJXP6U)");
}

// ---- sports ----------------------------------------------------------------------------------

/** Sport as an id (1), a slug (football) or a name (Football, soccer) -> the
 * numeric id. */
function resolveSport(value) {
  if (value == null || value === "") throw new ValueError("sport is required");
  if (typeof value === "number") {
    if (Number.isInteger(value) && value in SPORTS) return value;
    throw new ValueError(`unknown sport id ${value} — see /flashscore/sports`);
  }
  value = String(value).trim();
  if (/^\d+$/.test(value)) {
    const sid = parseInt(value, 10);
    if (sid in SPORTS) return sid;
    throw new ValueError(`unknown sport id ${sid} — see /flashscore/sports`);
  }
  const key = value.toLowerCase().replace(/_/g, "-").replace(/ /g, "-");
  if (key in SLUG_TO_SPORT) return SLUG_TO_SPORT[key];
  if (key in SPORT_ALIASES) return SPORT_ALIASES[key];
  if (value.toLowerCase() in SPORT_ALIASES) return SPORT_ALIASES[value.toLowerCase()];
  for (const [sid, name] of Object.entries(SPORT_NAMES)) {
    if (name.toLowerCase() === value.toLowerCase()) return Number(sid);
  }
  throw new ValueError(`unknown sport '${value}' — use a slug (football), a name (Football) ` +
    "or an id (see /flashscore/sports)");
}

function sportSlug(sportId) {
  return SPORTS[sportId] || null;
}

function sportName(sportId) {
  return SPORT_NAMES[sportId] || null;
}

/** {id, name, slug} for a sport id, or null. */
function sportRef(sportId) {
  sportId = _asInt(sportId);
  if (sportId == null || !(sportId in SPORTS)) return null;
  return { id: sportId, name: SPORT_NAMES[sportId] || null, slug: SPORTS[sportId] };
}

/** ('over-under', '2.5') -> '6:3'. Raises ValueError for a bad combination. */
function standingsTab(typeName, line = "all") {
  const template = STANDINGS_TYPES[typeName];
  if (template == null) {
    throw new ValueError(`unknown standings type '${typeName}' — one of ` +
      Object.keys(STANDINGS_TYPES).sort().join(", "));
  }
  if (!template.includes("{line}")) return template;
  const slot = OVER_UNDER_LINES[String(line || "all")];
  if (slot == null) {
    throw new ValueError(`unknown over/under line '${line}' — one of ` +
      Object.keys(OVER_UNDER_LINES).join(", "));
  }
  return template.replace("{line}", slot);
}

function stageName(stageId) {
  return STAGES[_asInt(stageId)] || null;
}

function statusOf(bucket) {
  return STATUS_BUCKETS[_asInt(bucket)] || null;
}

module.exports = {
  ...tables,
  resolveMatch, resolveTeam, resolvePlayer,
  resolveRanking, resolveArticle, resolveTournament, resolveSport,
  sportSlug, sportName, sportRef, standingsTab, stageName, statusOf,
};



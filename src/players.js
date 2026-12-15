"use strict";
/** Player endpoints (port of flashscore/players.py).
 *
 * The player page is entirely server-rendered — profile, career tables,
 * transfers and injury history all arrive in the HTML — so one fetch answers
 * every endpoint here and the rest is parsing.
 *
 * `player` takes a flashscore.com player link or a bare id. A bare id works
 * for the news endpoint (its feed is keyed on the id alone) but NOT for the
 * page-backed ones: Flashscore serves a player page only at its exact
 * /player/<slug>/<id>/ URL and publishes no id-to-slug lookup (probed
 * 2026-09-18 across every player-keyed feed, the search service and the
 * GraphQL tags). Every player reference this API emits carries its `link`, so
 * callers always have the usable form to pass back.
 */

const L = require("./lookup");
const P = require("./parsers");
const H = require("./html");
const refs = require("./refs");
const F = require("./fetch");
const { newsPayload } = require("./teams");

// The career tables have no per-column headings in the DOM (the site uses
// icons), and every sport lays them out the same way.
const _CAREER_COLUMNS = ["rating", "matches_played", "goals", "assists",
  "yellow_cards", "red_cards"];


function _ref(player) {
  return refs.resolvePlayer(player);
}


async function _page(ref) {
  return L.playerPage(ref);
}


/** "Age : 24 (19.06.2002) Market value : €85.1m" -> {label: value}. */
function _labelledValues(block) {
  const text = H.textOf(block) || "";
  const out = {};
  for (const label of ["Age", "Market value", "Contract expires", "Height", "Weight"]) {
    let marker = label + " :";
    let index = text.indexOf(marker);
    if (index < 0) {
      marker = label + ":";
      index = text.indexOf(marker);
    }
    if (index < 0) continue;
    let rest = text.slice(index + marker.length).trim();
    for (const other of ["Age", "Market value", "Contract expires", "Height", "Weight"]) {
      if (other === label) continue;
      const cut = rest.indexOf(other + " ");
      if (cut > 0) rest = rest.slice(0, cut);
    }
    out[label] = P.clean(rest);
  }
  return out;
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


/** The header block: name, position, club, age, birthday, market value
 * and contract expiry, which the page prints as "Label: value" pairs.
 *
 * Country comes from the breadcrumb (/football/portugal/), not from the
 * visible text — the club name sits in the same run of anchors and would
 * otherwise win. */
function _profile($, ref) {
  let heading = $("div.player-profile-heading").first();
  if (!heading.length) heading = $.root();
  const name = H.textOf($("[class*=playerHeader__nameWrapper]").first())
    || H.textOf($("[class*=heading__name]").first());
  let teamAnchor = heading.find("a.playerInfoItem__link[href^='/team/']").first();
  if (!teamAnchor.length) {
    teamAnchor = heading.find("a[href^='/team/']").first();
  }
  const teamLink = teamAnchor.length ? teamAnchor.attr("href") : null;
  let teamName = null;
  if (teamAnchor.length) {
    teamName = P.clean(teamAnchor.attr("title"))
      || P.clean((H.textOf(teamAnchor) || "").replace(/^[()]+|[()]+$/g, ""));
  }
  let position = null;
  const teamBlock = $("[class*=playerTeam]").first();
  const teamText = H.textOf(teamBlock) || "";
  if (teamText) {
    position = teamText.includes("(")
      ? P.clean(teamText.split("(")[0])
      : P.clean(teamText);
  }
  let country = null;
  for (const anchor of heading.find("a[class*=breadcrumbItemLabel]").toArray()) {
    const href = $(anchor).attr("href") || "";
    const parts = href.split("/").filter(Boolean);
    if (parts.length === 2) {                      // /football/portugal/
      country = H.textOf($(anchor));
    }
  }
  const labels = _labelledValues(heading);
  const ageText = labels["Age"] || "";
  return {
    id: ref.id,
    name: name || H.textOf($("h1").first()),
    link: ref.slug ? P.link(`/player/${ref.slug}/${ref.id}/`) : null,
    position: position,
    country: country,
    team: (teamLink || teamName)
      ? P.teamRef(_idFromPath(teamLink), teamName, { linkPath: teamLink })
      : null,
    age: P.toInt(ageText ? ageText.split("(")[0] : null),
    date_of_birth: P.parseDate(ageText),
    market_value: P.money(labels["Market value"]),
    contract_expires: P.parseDate(labels["Contract expires"]),
  };
}


const _CAREER_SECTIONS = ["League", "Domestic Cups", "International Cups", "National Team"];


/** The career tables, one `div.careerTab` block per competition kind.
 *
 * The block labels live in a single `subFilter` element ("League Domestic
 * Cups International Cups National Team") rather than on the blocks, so
 * they are matched back by position, falling back to the site's own fixed
 * order when the label strip is missing. */
function _careerRows($) {
  const labels = _careerLabels($);
  const sections = [];
  $("div.careerTab").toArray().forEach((block, index) => {
    const rows = [];
    for (const row of $(block).find("div.careerTab__row").toArray()) {
      const classes = ($(row).attr("class") || "").split(/\s+/).filter(Boolean);
      if (classes.includes("careerTab__row--main") ||
          classes.includes("careerTab__row--total")) {
        continue;
      }
      const entry = _careerEntry(row, $);
      if (entry.season || entry.team) {
        rows.push(entry);
      }
    }
    if (!rows.length) return;
    const name = index < labels.length ? labels[index] : (
      index < _CAREER_SECTIONS.length ? _CAREER_SECTIONS[index] : null);
    const total = $(block).find("div.careerTab__row--total").first();
    sections.push({
      name: name,
      count: rows.length,
      totals: _careerTotals(total, $),
      seasons: rows,
    });
  });
  return sections;
}


/** "League Domestic Cups International Cups National Team" -> the four
 * labels, split on the known section names so a missing one shifts nothing. */
function _careerLabels($) {
  let block = $("div.subFilter.careerTab__subFilter").first();
  if (!block.length) {
    block = $("[class*=careerTab__subFilter]").first();
  }
  let parts = block.length
    ? block.find("a, button").toArray().map((node) => H.textOf($(node)))
    : [];
  parts = parts.filter(Boolean);
  if (parts.length) {
    return parts;
  }
  const text = H.textOf(block) || "";
  const found = [];
  for (const name of _CAREER_SECTIONS) {
    if (text.toLowerCase().includes(name.toLowerCase())) {
      found.push(name);
    }
  }
  return found;
}


/** One season row. `careerTab__competitionHref` also appears INSIDE the
 * participant cell, so both cells are matched on their exact class. */
function _careerEntry(row, $) {
  const $row = $(row);
  const season = H.textOf($row.find("span.careerTab__season, div.careerTab__season").first());
  const participant = $row.find("div.careerTab__participant").first();
  const competition = $row.find("div.careerTab__competition").first();
  const teamAnchor = participant.find("a").first();
  const competitionAnchor = competition.find("a").first();
  const stats = $row.find("div.careerTab__stat").toArray()
    .map((cell) => H.textOf($(cell)));
  const entry = {
    season: season,
    team: P.teamRef(
      teamAnchor.length ? _idFromPath(teamAnchor.attr("href")) : null,
      teamAnchor.length
        ? (H.textOf(teamAnchor) || teamAnchor.attr("title"))
        : null,
      { linkPath: teamAnchor.length ? teamAnchor.attr("href") : null }),
    competition: competitionAnchor.length ? {
      name: H.textOf(competitionAnchor) || competitionAnchor.attr("title"),
      link: P.link(competitionAnchor.attr("href")),
    } : null,
  };
  _CAREER_COLUMNS.forEach((column, index) => {
    const value = index < stats.length ? stats[index] : null;
    entry[column] = column === "rating" ? P.toFloat(value) : P.toInt(value);
  });
  return entry;
}


/** The "Total" footer row. It omits the rating column, and each cell
 * names its own column index (`careerTab__stat--2`), so the mapping is
 * taken from that suffix rather than from position. */
function _careerTotals(row, $) {
  if (row == null || !row.length) {
    return null;
  }
  const totals = {};
  for (const column of _CAREER_COLUMNS) totals[column] = null;
  for (const cell of row.find("div.careerTab__stat").toArray()) {
    let position = null;
    for (const cls of ($(cell).attr("class") || "").split(/\s+/).filter(Boolean)) {
      if (cls.startsWith("careerTab__stat--") && /^\d+$/.test(cls.split("--").pop())) {
        position = parseInt(cls.split("--").pop(), 10);
      }
    }
    if (position == null || !(position >= 1 && position <= _CAREER_COLUMNS.length)) {
      continue;
    }
    const column = _CAREER_COLUMNS[position - 1];
    const value = H.textOf($(cell));
    totals[column] = column === "rating" ? P.toFloat(value) : P.toInt(value);
  }
  return Object.values(totals).some((v) => v != null) ? totals : null;
}


/** The player card plus career, transfers and injury history — the page
 * carries all of it, so this is one fetch. */
async function getDetails({ player } = {}) {
  const ref = _ref(player);
  const $ = H.soup(await _page(ref));
  const result = _profile($, ref);
  const sections = _careerRows($);
  const transfers = _transferRows($);
  const injuries = _injuryRows($);
  result["career"] = sections;
  result["career_section_count"] = sections.length;
  result["transfer_count"] = transfers.length;
  result["transfers"] = transfers;
  result["injury_count"] = injuries.length;
  result["injury_history"] = injuries;
  return result;
}


/** Just the career tables, season by season, by competition kind. */
async function getCareer({ player } = {}) {
  const ref = _ref(player);
  const $ = H.soup(await _page(ref));
  const sections = _careerRows($);
  const result = _profile($, ref);
  result["count"] = sections.reduce((sum, s) => sum + s.seasons.length, 0);
  result["career"] = sections;
  return result;
}


/** `transferTab__row` — date, both clubs, the move type and its fee. */
function _transferRows($) {
  const transfers = [];
  for (const row of $("div.transferTab__row").toArray()) {
    const $row = $(row);
    const classes = ($row.attr("class") || "").split(/\s+/).filter(Boolean);
    if (classes.includes("transferTab__row--main")) {
      continue;
    }
    const anchors = $row.find("a[href^='/team/']");
    const feeText = H.textOf($row.find("div.transferTab__feePrize").first());
    transfers.push({
      date: P.parseDate(H.textOf($row.find("div.transferTab__date").first())),
      from_team: anchors.length > 0
        ? P.teamRef(_idFromPath(anchors.eq(0).attr("href")),
                    H.textOf(anchors.eq(0)),
                    { linkPath: anchors.eq(0).attr("href") })
        : null,
      to_team: anchors.length > 1
        ? P.teamRef(_idFromPath(anchors.eq(1).attr("href")),
                    H.textOf(anchors.eq(1)),
                    { linkPath: anchors.eq(1).attr("href") })
        : null,
      type: H.textOf($row.find("div.transferTab__type").first()),
      fee: P.money(feeText),
    });
  }
  return transfers;
}


/** `injuryTable__row` — the from/until window and the injury named. */
function _injuryRows($) {
  const injuries = [];
  for (const row of $("div.injuryTable__row").toArray()) {
    const $row = $(row);
    const classes = ($row.attr("class") || "").split(/\s+/).filter(Boolean);
    if (classes.includes("injuryTable__row--main")) {
      continue;
    }
    // The cells are <span>s, not <div>s, unlike every other table here.
    const dates = $row.find("span.injuryTable__date, div.injuryTable__date")
      .toArray().map((cell) => H.textOf($(cell)));
    injuries.push({
      from_date: dates.length > 0 ? P.parseDate(dates[0]) : null,
      until_date: dates.length > 1 ? P.parseDate(dates[1]) : null,
      type: H.textOf($row.find("span.injuryTable__typeInfo, div.injuryTable__typeInfo").first())
        || H.textOf($row.find("span.injuryTable__type, div.injuryTable__type").first()),
    });
  }
  return injuries;
}


/** The transfer table on the player page: date, clubs, type and fee. */
async function getTransfers({ player } = {}) {
  const ref = _ref(player);
  const $ = H.soup(await _page(ref));
  const transfers = _transferRows($);
  const result = _profile($, ref);
  result["count"] = transfers.length;
  result["transfers"] = transfers;
  return result;
}


/** The player's injury history, newest first. */
async function getInjuries({ player } = {}) {
  const ref = _ref(player);
  const $ = H.soup(await _page(ref));
  const injuries = _injuryRows($);
  const result = _profile($, ref);
  result["count"] = injuries.length;
  result["injury_history"] = injuries;
  return result;
}


/** `pnf_` — the player's headline feed. Works from a bare id. */
async function getNews({ player } = {}) {
  const ref = _ref(player);
  const text = await F.getFeed(`pnf_${ref.id}`, { optional: true });
  const result = {
    id: ref.id,
    link: ref.slug ? P.link(`/player/${ref.slug}/${ref.id}/`) : null,
  };
  Object.assign(result, newsPayload(text));
  return result;
}


module.exports = {
  getDetails, getCareer, getTransfers, getInjuries, getNews,
};





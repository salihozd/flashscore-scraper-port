"use strict";
/** Rankings and the site-wide news feed (port of flashscore/misc.py).
 *
 * Rankings (`ran_`) use the nested TS/TE wire format: a `ME` block lists every
 * ranking table of that sport as a tab ("ATP|/tennis/rankings/atp/|1"), and each
 * `GR` block holds one table's rows. The tab list is what makes a bare sport
 * name enough to discover the ranking ids, which are otherwise unguessable.
 */

const P = require("./parsers");
const refs = require("./refs");
const { FlashscoreNotFound, getFeed, getGraphqlOptional, getPage } = require("./fetch");
const { articleFromPayload } = require("./matches");
const { ValueError } = require("./errors");

// The ranking tab that anchors each sport's ranking page — the feed answers
// for any ranking id of the sport, and its `ME` block then lists the rest.
const _ANCHOR_RANKINGS = {
  2: "dSJr14Y8", // tennis (ATP singles) — the page's own default
};

// Every ranking page prints the 8-character id its `ran_` feed takes.
const _RANKING_ID_RE = /rankingId\s*=\s*["']([A-Za-z0-9]{8})["']/;
const _rankingIds = {};

/** `ME` tab entries: "ATP|/tennis/rankings/atp/|1" -> name, link, selected. */
function _rankingTabs(node) {
  const tabs = [];
  for (const tab of P.iterNodes(node, ["TAB"])) {
    const raw = P.clean(tab.props["VA"]);
    if (!raw) continue;
    const parts = raw.split("|");
    tabs.push({
      id: P.clean(tab.props["ID"]),
      name: parts.length ? P.clean(parts[0]) : null,
      link: parts.length > 1 ? P.link(parts[1]) : null,
      is_selected: parts.length > 2 ? parts[2] === "1" : false,
    });
  }
  return tabs;
}

/** The `ran_` id for a resolved ranking ref. The menu only publishes a
 * numeric tab id and an id-less page link per table, so those two forms
 * are mapped to the page and the id is read off it (memoised: a page is
 * ~1 MB and the id never changes). */
async function _rankingId(ref) {
  if (ref["id"]) {
    return ref["id"];
  }
  let path = ref["path"];
  if (!path) {
    for (const anchor of Object.values(_ANCHOR_RANKINGS)) {
      const menu = P.firstNode(P.parseTree(await getFeed(`ran_${anchor}_1`, { optional: true })), ["ME"]);
      const tabs = menu !== null ? _rankingTabs(menu) : [];
      for (const tab of tabs) {
        if (tab["id"] === ref["tab_id"] && tab["link"]) {
          path = tab["link"].slice(P.SITE.length);
          break;
        }
      }
      if (path) break;
    }
    if (!path) {
      throw new FlashscoreNotFound(`ranking tab ${ref["tab_id"]} not found — ` +
        "see /flashscore/rankings");
    }
  }
  const cached = _rankingIds[path];
  if (cached) {
    return cached;
  }
  const html = (await getPage(path, { expect: "/rankings/" })) || "";
  const found = _RANKING_ID_RE.exec(html);
  if (!found) {
    throw new FlashscoreNotFound(`no ranking table at ${path}`);
  }
  if (Object.keys(_rankingIds).length >= 256) {
    for (const k of Object.keys(_rankingIds)) delete _rankingIds[k];
  }
  _rankingIds[path] = found[1];
  return found[1];
}

/** Every ranking table this sport publishes, with the ids
 * /flashscore/rankings/data takes. */
async function getRankings({ sport } = {}) {
  const sportId = refs.resolveSport(sport);
  const anchor = _ANCHOR_RANKINGS[sportId];
  if (!anchor) {
    throw new ValueError(`${refs.sportName(sportId) || sport} publishes no rankings ` +
      "on Flashscore — tennis is the sport that does");
  }
  const text = await getFeed(`ran_${anchor}_1`, { optional: true });
  const tree = P.parseTree(text);
  const menu = P.firstNode(tree, ["ME"]);
  const tabs = menu !== null ? _rankingTabs(menu) : [];
  return { sport: refs.sportRef(sportId), count: tabs.length, rankings: tabs };
}

/** One ranking table: rank, movement, player, country, points and the
 * number of tournaments played. */
async function getRanking({ ranking, page = 1 } = {}) {
  const rankingId = await _rankingId(refs.resolveRanking(ranking));
  let pageNumber = parseInt(page, 10);
  if (Number.isNaN(pageNumber)) pageNumber = 1;
  pageNumber = Math.max(1, pageNumber);
  const text = await getFeed(`ran_${rankingId}_${pageNumber}`, { optional: true });
  const tree = P.parseTree(text);
  const header = P.firstNode(tree, ["HD"]);
  const rows = [];
  for (const row of P.iterNodes(tree, ["RW"])) {
    const props = row.props;
    const playerId = P.clean(props["PI"]);
    if (!playerId && !props["PN"]) continue;
    const rank = P.toInt(props["RA"]);
    const previous = P.toInt(props["RAP"]);
    rows.push({
      rank,
      previous_rank: previous,
      rank_change: (rank !== null && previous !== null) ? previous - rank : null,
      player: P.playerRef(playerId, props["PN"], { linkPath: _playerLink(props["PU"]) }),
      country: P.countryRef(props["CI"], props["CN"]),
      points: P.toInt(props["PO"]),
      tournaments_played: P.toInt(props["TP"]),
    });
  }
  // No total is published anywhere, so this reports a page and whether a
  // further one exists rather than inventing a page count.
  return {
    id: rankingId,
    name: header !== null ? P.clean(header.props["TE"]) : null,
    updated_on: header !== null ? P.parseDate(header.props["DA"]) : null,
    page: pageNumber,
    has_more_pages: rows.length >= 100,
    count: rows.length,
    rankings: rows,
  };
}

/** Ranking rows print /player/<slug>/<id> without the trailing slash. */
function _playerLink(path) {
  path = P.clean(path);
  if (!path) {
    return null;
  }
  return path.endsWith("/") ? path : path + "/";
}

/** `nl_<sport>_59` — the sport's news front page, in its own sections. */
async function getNews({ sport } = {}) {
  const sportId = refs.resolveSport(sport);
  const text = await getFeed(`nl_${sportId}_59`, { optional: true });
  // This one feed is plain JSON rather than the "¬÷" protocol.
  let payload = {};
  if ((text || "").trimStart().startsWith("{")) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = {};
    }
  }
  const sections = [];
  for (const section of ((payload["data"] || {})["sections"] || [])) {
    const articles = [];
    for (const article of (section["articles"] || [])) {
      const images = article["images"] || [];
      const articleId = P.clean(article["id"]);
      const slug = P.clean(article["url"]);
      articles.push({
        id: articleId,
        title: P.clean(article["title"]),
        link: (slug && articleId) ? P.link(`/news/${slug}/${articleId}/`) : null,
        published_at: P.timestamp(article["published"]),
        edited_at: P.timestamp(article["editedAt"]),
        image: images.length ? P.clean((images[0] || {})["url"]) : null,
        image_credit: images.length ? P.clean((images[0] || {})["credit"]) : null,
      });
    }
    if (!articles.length) continue;
    sections.push({ name: P.clean(section["name"]), count: articles.length, articles });
  }
  return {
    sport: refs.sportRef(sportId),
    section_count: sections.length,
    article_count: sections.reduce((total, s) => total + s["count"], 0),
    sections,
  };
}

/** One news article by id or by its flashscore.com link. */
async function getArticle({ article } = {}) {
  const articleId = refs.resolveArticle(article);
  const payload = await getGraphqlOptional("nah", { articleId });
  const parsed = articleFromPayload(payload);
  if (!parsed) {
    throw new FlashscoreNotFound(`article ${articleId} not found`);
  }
  return parsed;
}

module.exports = { getRankings, getRanking, getNews, getArticle };


"use strict";
/** Flashscore reference tables (port of the tables in flashscore/refs.py). */

// Every Flashscore id is EXACTLY 8 characters of [A-Za-z0-9] and must contain
// an upper-case letter or a digit (what separates an id from a URL slug).
const ID_RE = /^(?=.*[A-Z0-9])[A-Za-z0-9]{8}$/;

// ---- sports --------------------------------------------------------------
// id -> url slug (probed live; ids without a public page are absent).
const SPORTS = {
  1: "football", 2: "tennis", 3: "basketball", 4: "hockey",
  5: "american-football", 6: "baseball", 7: "handball", 8: "rugby-union",
  9: "floorball", 10: "bandy", 11: "futsal", 12: "volleyball",
  13: "cricket", 14: "darts", 15: "snooker", 16: "boxing",
  17: "beach-volleyball", 18: "aussie-rules", 19: "rugby-league",
  21: "badminton", 22: "water-polo", 23: "golf", 24: "field-hockey",
  25: "table-tennis", 26: "beach-soccer", 28: "mma", 29: "netball",
  30: "pesapallo", 31: "motorsport", 34: "cycling", 35: "horse-racing",
  36: "esports", 37: "winter-sports", 38: "ski-jumping",
  39: "alpine-skiing", 41: "biathlon", 42: "kabaddi",
};
const SPORT_NAMES = {
  1: "Football", 2: "Tennis", 3: "Basketball", 4: "Hockey",
  5: "American Football", 6: "Baseball", 7: "Handball", 8: "Rugby Union",
  9: "Floorball", 10: "Bandy", 11: "Futsal", 12: "Volleyball",
  13: "Cricket", 14: "Darts", 15: "Snooker", 16: "Boxing",
  17: "Beach Volleyball", 18: "Aussie Rules", 19: "Rugby League",
  21: "Badminton", 22: "Water Polo", 23: "Golf", 24: "Field Hockey",
  25: "Table Tennis", 26: "Beach Soccer", 28: "MMA", 29: "Netball",
  30: "Pesäpallo", 31: "Motorsport", 34: "Cycling", 35: "Horse Racing",
  36: "eSports", 37: "Winter Sports", 38: "Ski Jumping",
  39: "Alpine Skiing", 41: "Biathlon", 42: "Kabaddi",
};
const SLUG_TO_SPORT = {};
for (const [sid, slug] of Object.entries(SPORTS)) SLUG_TO_SPORT[slug] = Number(sid);
// Aliases people actually type.
const SPORT_ALIASES = {
  soccer: 1, nfl: 5, nba: 3, "ice-hockey": 4, icehockey: 4,
  nhl: 4, mlb: 6, ufc: 28, f1: 31, "formula-1": 31,
  "table tennis": 25, "american football": 5, rugby: 8,
};

// ---- event stage (status) --------------------------------------------------
const STAGES = {
  1: "Scheduled", 2: "Live", 3: "Finished", 4: "Postponed", 5: "Cancelled",
  6: "Extra Time", 7: "Penalties", 8: "Finished / retired", 9: "Walkover",
  10: "After Extra Time", 11: "After Penalties", 12: "1st Half", 13: "2nd Half",
  17: "Set 1", 18: "Set 2", 19: "Set 3", 20: "Set 4", 21: "Set 5",
  22: "1st Quarter", 23: "2nd Quarter", 24: "3rd Quarter", 25: "4th Quarter",
  26: "1st Inns", 27: "2nd Inns", 36: "Interrupted", 37: "Abandoned",
  38: "Half Time", 42: "Awaiting updates", 43: "Delayed", 45: "To finish",
  46: "Break Time", 47: "Set 1 - Tiebreak", 48: "Set 2 - Tiebreak",
  49: "Set 3 - Tiebreak", 50: "Set 4 - Tiebreak", 51: "Set 5 - Tiebreak",
  54: "Awarded", 55: "Set 6", 56: "Set 7", 57: "After day 1", 58: "After day 2",
  59: "After day 3", 60: "After day 4", 61: "After day 5", 324: "Set 8",
  325: "Set 9", 326: "Set 10", 327: "Set 11", 328: "Set 12", 329: "Set 13",
  333: "Lunch", 334: "Tea", 335: "Medical timeout",
};
const STATUS_BUCKETS = { 1: "scheduled", 2: "live", 3: "finished" };

// ---- standings --------------------------------------------------------------
const STANDINGS_TYPES = {
  overall: "1",
  home: "2",
  away: "3",
  form: "5:0",
  "form-home": "8:0",
  "form-away": "9:0",
  "over-under": "6:{line}",
  "over-under-home": "17:{line}",
  "over-under-away": "18:{line}",
  "ht-ft": "13",
  "ht-ft-home": "14",
  "ht-ft-away": "15",
  "top-scorers": "10",
};
const OVER_UNDER_LINES = {
  all: "8", "0.5": "1", "1.5": "2", "2.5": "3",
  "3.5": "4", "4.5": "5", "5.5": "6",
};

// ---- odds --------------------------------------------------------------------
const BETTING_TYPES = {
  "home-draw-away": "HOME_DRAW_AWAY", "home-away": "HOME_AWAY",
  "over-under": "OVER_UNDER", "both-teams-to-score": "BOTH_TEAMS_TO_SCORE",
  "double-chance": "DOUBLE_CHANCE", "asian-handicap": "ASIAN_HANDICAP",
  "correct-score": "CORRECT_SCORE", "half-time-full-time": "HALF_FULL_TIME",
};
const BETTING_SCOPES = ["FULL_TIME", "FIRST_HALF", "SECOND_HALF"];

// ---- search ---------------------------------------------------------------------
const SEARCH_TYPES = { tournament: 1, team: 2, player: 3, "player-in-team": 4 };
const SEARCH_TYPE_NAMES = { 1: "tournament", 2: "team", 3: "player", 4: "player_in_team" };

// ---- transfers / news -------------------------------------------------------------
const TRANSFER_TABS = { all: "1", in: "2", out: "3" };

// ---- leaderboard ("no-duel") sports ---------------------------------------------------
const NO_DUEL_SPORTS = new Set([23, 31, 34, 35, 37, 38, 39, 41]);

module.exports = {
  ID_RE, SPORTS, SPORT_NAMES, SLUG_TO_SPORT, SPORT_ALIASES,
  STAGES, STATUS_BUCKETS, STANDINGS_TYPES, OVER_UNDER_LINES,
  BETTING_TYPES, BETTING_SCOPES, SEARCH_TYPES, SEARCH_TYPE_NAMES,
  TRANSFER_TABS, NO_DUEL_SPORTS,
};

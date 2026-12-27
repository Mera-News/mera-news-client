"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.WORLD_WAIT_MS = void 0;
exports.resetWorldStories = resetWorldStories;
exports.suggestFollowIdeas = suggestFollowIdeas;
exports.warmWorldStories = warmWorldStories;
exports.worldHeadlines = worldHeadlines;
var _articleService = require("../article-service");
var _searchNewsService = require("../news-search/search-news-service");
var _followSearchText = require("../tracking/follow-search-text");
var _clean = require("./clean");
var _followMatch = require("./follow-match");
var _prompts = require("./prompts");
var _run = require("./run");
// The first rows of "I want to follow": about eight open stories, big and small in turn. Two asks run side
// by side. One names the stories the whole world follows, from what the model knows, so a search on Mera's
// news keeps only those still in the news; the other picks from today's headlines, which are Mera's own.

/** `label` is on screen, in the reader's language; `search` is what a follow of it looks for, in English. */

/**
 * A story in the news brings 8 or more; one that is over, or never was, 0 to 4. The search reaches back a
 * week, but articles are kept for 48 hours unless a followed story holds them, so count on two days.
 */
const MIN_ARTICLES = 5;
/** How long today's rows wait for the world's stories to be named and checked. */
const WORLD_WAIT_MS = exports.WORLD_WAIT_MS = 1200;
const MAX_ROWS = 8;
/** Headlines fetched per checked story of the world; there are at most eight such stories. */
const TITLES_PER_STORY = 20;
const DROPPED_KINDS = new Set(['crime', 'accident', 'weather']);
const OPEN_KINDS = new Set(_prompts.STORY_KINDS.filter(k => !DROPPED_KINDS.has(k)));
/** A trial for violence is often called a court case, whatever the prompt says. */
const VIOLENT = /\b(murders?|manslaughter|killings?|rapes?|stabbings?|robbery|robberies|assaults?)\b/i;

/** One readable, followable name, or null: never a bare word or "<place> news", never outside the reader's script. */
function idea(r, language) {
  const search = (0, _clean.undated)(r.search);
  const label = language !== 'en' && (0, _clean.text)(r.text) || search;
  if (!(0, _clean.allLatin)(search) || search.split(' ').length < 2 || (0, _followSearchText.followSearchText)(search) !== search) return null;
  if ((0, _clean.isNonLatin)(language) && (0, _clean.allLatin)(label)) return null;
  return {
    label: label.charAt(0).toUpperCase() + label.slice(1),
    search
  };
}
const ideas = (list, language) => list.flatMap(r => idea(r, language) ?? []);

// ── The world's stories ───────────────────────────────────────────────────────

/** Per day and language for the process: every country shares it. A failure is asked again. */
const worlds = new Map();

/** Mera's news holds a story when a strict search, the one a follow makes, finds enough of it. */
async function stillNews(all, language) {
  const topics = Object.values(all).flat().map(s => ({
    text: s.search,
    limit: 20,
    strictMatch: true
  }));
  // Ids only, so it takes nothing from the reader's daily reading.
  const {
    topicResults
  } = await _articleService.ArticleService.getArticleIdsForPersona({
    topics,
    limitPerTopic: 20
  }, language, {
    noSyncStatus: true
  });
  const found = new Map(topicResults.map(r => [r.topicText, r.articleIds.length]));
  // Nothing at all means the search is down or empty, not that every war ended.
  if (![...found.values()].some(n => n > 0)) return null;
  const keep = list => list.filter(s => (found.get(s.search) ?? 0) >= MIN_ARTICLES);
  return {
    wars: keep(all.wars),
    affairs: keep(all.affairs),
    disputes: keep(all.disputes)
  };
}

/** Names and checks the world's stories ahead of the rows that need them; safe to call again. */
function warmWorldStories(language) {
  const today = new Date().toISOString().slice(0, 10);
  const key = `${today}|${language}`;
  const known = worlds.get(key);
  if (known) return known;
  const named = (0, _run.runTask)({
    task: 'follow-world',
    today
  }, {
    language
  }).then(value => value === null ? null : {
    wars: ideas((0, _clean.records)(value, 'wars'), language),
    affairs: ideas((0, _clean.records)(value, 'affairs'), language),
    disputes: ideas((0, _clean.records)(value, 'disputes'), language)
  });
  const live = named.then(all => all && stillNews(all, language)).catch(() => null);
  const world = {
    live,
    titles: []
  };
  worlds.set(key, world);
  void live.then(async ok => {
    if (!ok) return void worlds.delete(key);
    // The search takes nothing from the daily reading, and gets only these names: the same for every reader.
    const found = await Promise.all(Object.values(ok).flat().map(s => (0, _searchNewsService.searchNews)(s.search, TITLES_PER_STORY, {
      bestEffort: true
    })));
    world.titles = found.flatMap(r => r.ok ? r.hits.map(h => h.title_en) : []).filter(Boolean);
  });
  return world;
}

/** Headlines of the world's long-running stories, as many as are in: nobody waits for them. */
function worldHeadlines(language) {
  const today = new Date().toISOString().slice(0, 10);
  return (worlds.get(`${today}|${language}`)?.titles ?? []).map(en => ({
    title: en,
    en
  }));
}

// ── The mix ───────────────────────────────────────────────────────────────────

// Words two different stories share without being the same story.
const COMMON = new Set(('war conflict civil trial case cases court lawsuit appeal probe investigation inquiry files file release scandal dispute border trade tariffs ' + 'talks deal crisis plan plans draft bill reform rules regulation ban bans election elections vote strike strikes protest protests price prices ' + 'funding budget national government minister ministers party public city new team project merger export import control controls').split(' '));
function mix(world, today, country) {
  const home = new Set(country.toLowerCase().split(/[^\p{L}]+/u));
  const telling = s => s.search.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 3 && !COMMON.has(w) && !home.has(w));
  const same = (a, b) => {
    const words = telling(b);
    return a.search.toLowerCase() === b.search.toLowerCase() || telling(a).some(w => words.includes(w));
  };
  const {
    wars,
    affairs,
    disputes
  } = world;
  const big = [wars[0], affairs[0], wars[1]].filter(Boolean);
  const fresh = list => list.filter(s => !big.some(b => same(b, s)));
  const spare = [...affairs.slice(1, 2), ...disputes, ...wars.slice(2)];
  const small = fresh(today.small);
  const national = fresh(today.national);
  const out = [];
  const take = (...pools) => {
    for (const pool of pools) for (let s = pool.shift(); s; s = pool.shift()) if (!out.some(o => same(o, s))) return void out.push(s);
  };
  // The first row is known at once, the second surprises, then big and small take turns.
  take(big, spare, national);
  take(small, national, spare);
  take(big, spare, national);
  take(small, national, spare);
  take(big, national, spare);
  take(small, national, spare);
  take(national, small, spare);
  take(national, small, spare);
  return out.slice(0, MAX_ROWS);
}

/** Stories a headline sent carries, with news still to come. */
function todayStories(value, headlines, country, language) {
  const seen = new Set();
  const word = v => (0, _clean.text)(v).toLowerCase();
  const open = key => ideas((0, _clean.records)(value, key).filter(r => {
    const n = Number(r.headline);
    if (!Number.isInteger(n) || n < 1 || n > headlines.length || seen.has(n)) return false;
    if (!(0, _followMatch.headlineShows)((0, _clean.undated)(r.search), headlines[n - 1], country)) return false;
    seen.add(n);
    const kind = word(r.kind);
    if (!OPEN_KINDS.has(kind) || word(r.person) === 'private' || VIOLENT.test((0, _clean.text)(r.search))) return false;
    // The model calls a ban on a product a one-day story more often than not, and it goes on for months.
    return word(r.news) !== 'days' || kind === 'product';
  }), language);
  return {
    national: open('national'),
    small: open('small')
  };
}

/** Stories to follow for a reader in `country`: today's headlines there and in the world, and what the world follows. */
async function suggestFollowIdeas(input, opts) {
  const world = warmWorldStories(opts.language);
  const today = new Date().toISOString().slice(0, 10);
  const sent = [...input.headlines.slice(0, _prompts.MAX_TODAY_HEADLINES), ...(input.world ?? []).slice(0, _prompts.MAX_HINT_HEADLINES)];
  const ask = async () => {
    const value = await (0, _run.runTask)({
      task: 'follow-today',
      country: input.country.name,
      headlines: input.headlines,
      world: input.world,
      today
    }, opts);
    const found = value === null ? null : todayStories(value, sent, input.country.name, opts.language);
    return found && found.national.length + found.small.length > 0 ? found : null;
  };
  // Nothing stands in for a missing answer, so a failed or an empty one is asked once more.
  const stories = (await ask()) ?? (await ask());
  const wait = new Promise(resolve => {
    setTimeout(resolve, WORLD_WAIT_MS);
  });
  const checked = await Promise.race([world.live, wait]);
  if (!stories && !checked) return null;
  // A half that is late, failed or empty adds nothing: what was only named has no news behind it.
  const rows = mix(checked ?? {
    wars: [],
    affairs: [],
    disputes: []
  }, stories ?? {
    national: [],
    small: []
  }, input.country.name);
  return {
    rows,
    complete: !!checked && !!stories
  };
}

/** Tests: forget the named stories. */
function resetWorldStories() {
  worlds.clear();
}
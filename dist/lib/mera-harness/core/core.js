"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.TRIP_COPY = exports.SEGMENT_LEGS = exports.REPLY_PROCESS_FALLBACK = exports.REPLY_NO_ANSWER_FALLBACK = exports.REPLY_LEAK_FALLBACK = exports.REPLY_FOLLOW_CARD_FALLBACK = exports.QUESTION_SKILL = exports.MAX_SEGMENTS = exports.MAX_REPLY_RETRIES = exports.MAX_PROCESS_RETRIES = exports.MAX_FORMAT_RETRIES = exports.MAX_FACTS_IN_CONTEXT = exports.MAX_AGENT_LEGS = exports.FOLLOW_STORY_SKILL = void 0;
exports.createAgentState = createAgentState;
exports.estimateTokens = estimateTokens;
exports.formatKnownFacts = formatKnownFacts;
exports.replyFormatError = replyFormatError;
exports.routeFormatError = routeFormatError;
exports.runAgentTurn = runAgentTurn;
exports.withAppQuestion = withAppQuestion;
exports.withScriptedQuestion = withScriptedQuestion;
var _arms = require("./arms");
var _backReference = require("./back-reference");
var _routerPrompt = require("./router-prompt");
var _identity = require("./identity");
var _prose = require("./prose");
var _factSubject = require("./fact-subject");
var _combinedFact = require("./combined-fact");
var _factPick = require("./fact-pick");
var _fuzzyPlace = require("./fuzzy-place");
var _choiceBinding = require("./choice-binding");
var _factNormalise = require("./fact-normalise");
var _writtenDates = require("../../algorithms/written-dates");
var _topicSimilarity = require("./topic-similarity");
var _trip = require("./trip");
var _countryUtils = require("../../algorithms/country-utils");
var _stateLine = require("./state-line");
var _skillLoader = require("./skill-loader");
var _toolContracts = require("./tool-contracts");
var _profileGap = require("./profile-gap");
var _types = require("./types");
// mera-harness/core — the bounded agent loop. PURE, RN-free.
//
// One loop, two callers: the RN driver (useCloudPersonaChat) wires real deps,
// the eval runner wires fakes. A harness green is therefore evidence about the
// app rather than about a parallel implementation.

/** A forced offer's grounding: a shared subject word, or a number the text
 *  carries. `namesFact` ignores numbers, and "Age: 34" from "I'm 34" is the
 *  number or nothing (measured on the staging corpus). */
function namesSomethingSaid(statement, text) {
  return (0, _topicSimilarity.namesFact)(statement, text) || (statement.match(/\d+/g) ?? []).some(n => new RegExp(`(^|\\D)${n}(\\D|$)`).test(text));
}

/** Content-word overlap at which a new fact is taken for a rewording of one on
 *  file ("Now building an AI news app" / "Building an AI news app" is 0.8;
 *  "Follows Formula 1" / "Follows Formula E" is 0.5). */
const NEAR_TWIN_JACCARD = 0.6;
/** The reader's LOCAL day, YYYY-MM-DD: the day the end-date sweep compares with. */
function localDayOf(ms) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Legs per user turn. It CLAMPS and sets legBudgetHit; it never throws, because
 *  a throw ends an eval run and loses every later script. */
const MAX_AGENT_LEGS = exports.MAX_AGENT_LEGS = 4;

/** The one tool-free leg a silent forced offer gets (forced-offer-closing arm).
 *  Nothing is saved until the tap, so the sentence must not claim a save. */
const CLOSING_LINE_NOTE = 'You offered the card above. Nothing is saved until the user taps it. ' + 'Write ONE short, plain sentence back to the user. Do not repeat the card or explain how you filed it. ' + 'Do not ask a question. Do not call a tool.';

/** The last step of a question turn: no tools, so what was found becomes the answer. */
const ANSWER_NOW_NOTE = 'This is your last step and you cannot look anything up again. Answer their question now from the results above. ' + 'If the results do not settle it, say so plainly and give the closest thing they do say. Do not call a tool.';
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
/** The local day in words, `ahead` days from now: the model takes the year from memory unless it is spelled out. */
function dayInWords(ms, ahead = 0) {
  const d = new Date(ms);
  d.setDate(d.getDate() + ahead);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
/** Every day by name: given only the first and last, the model read 31 December as outside 28 December to 3 January. */
function nextWeek(ms) {
  const toMonday = 7 - (new Date(ms).getDay() + 6) % 7;
  return `Next week is ${[0, 1, 2, 3, 4, 5, 6].map(n => dayInWords(ms, toMonday + n)).join(', ')}.`;
}
const searchDateNote = ms => `, that is ${dayInWords(ms)}. ${nextWeek(ms)} For anything about now, soon or a coming date, put its month and year in the search.`;
/** After the results, where it is read last: old pages call days gone by "planned", and the model repeated that. */
function resultsDateNote(ms) {
  const today = dayInWords(ms);
  return `Today is ${today}. ${nextWeek(ms)} Check every date in the results against today before you answer. ` + `What ended before ${today} is over: leave it out, or say it has ended, even where a result calls it planned. ` + `What falls after ${today} is still to come. If no result is about the time they ask about, say you found nothing for it.`;
}

/** The tool-free leg after an offer that was already a card on screen. */
const WAITING_CARD_NOTE = 'What they asked for is already on the card waiting above, and only their tap adds it. ' + 'Write ONE short sentence telling them to tap Add on that card. Do not say it is done. Do not call a tool.';

/** The tool-free leg after an acknowledgement (or a plain yes with no
 *  question outstanding) beside a waiting fact card (owner ruling: it applies
 *  nothing, Mera points at the card). Without it "thanks" pointed at the card
 *  in only 2 of 8 runs, and once a skill-body line shipped as the
 *  whole reply to "ok". */
const ACK_WAITING_CARD_NOTE = 'Their message only acknowledges. Nothing was saved or applied, and the fact card waiting above is added only by their tap. ' + 'Write ONE short sentence, in the language of their message, that acknowledges them and points them to the card above. ' + 'Do not say anything is done. Do not call a tool.';

/**
 * THE ABOUT-MERA ANSWER LEG. Pushed AFTER the explainMera result,
 * on a leg that carries no tools, so the last thing the model reads before it
 * answers is this and not 2 to 12KB of English reference text. Measured on
 * staging before it: the language rule sat in the system prompt ABOVE the
 * English tools block (text-xml appends it after the prompt) and above the
 * result; Hindi answers drifted to English or Hinglish, one invented divorce
 * and credit, and about half re-called explainMera, so the prose beside that
 * call ("I'll pull Mera's reference...") became the reply.
 */
function aboutMeraAnswerNote(userMessage, languageName) {
  const lang = languageName ? `in ${languageName}` : 'in the language of their message';
  // Only for a non-English reader: said to everyone, it sent a Ghent persona's
  // English question back in Dutch (staging round 1).
  const notEnglish = languageName && languageName !== 'English' ? ' The reference text is English; your answer is not.' : '';
  // The question is QUOTED: "their message" after a tool result was read as
  // ambiguous, and two answers in a later run said the question had been cut off.
  return `Their question: "${(0, _stateLine.escapeUntrusted)(userMessage, 500)}". Mera's reference text is in the explainMera ` + `result above. Answer that question now, from that text only, ${lang}.${notEnglish} Do not call a tool.`;
}

/** An about-mera leg that answered before calling explainMera. Staging: the
 *  holding line was an echo of the question, no call came, and the echo
 *  shipped as the answer. Re-asked once; the answer only ever comes from the
 *  returned text. */
const EXPLAIN_FIRST_NOTE = 'You wrote an answer without calling explainMera. Call explainMera on THIS leg with the topic ids that fit ' + 'their message; the answer comes only from the text it returns.';

/** explainMera came back with text to answer from (an error result keeps the
 *  tool offered: the skill retries once with `availableTopics`). */
function explainedFrom(results) {
  return results.some(tr => {
    if (tr.name !== 'explainMera') return false;
    const sections = tr.result?.sections;
    return Array.isArray(sections) && sections.length > 0;
  });
}

/**
 * Re-asks allowed when a route leg comes back with no route.
 *
 * mini-swe-agent's `max_consecutive_format_errors`, and its separation from
 * `step_limit` is copied too: a re-ask raises the leg ceiling for this turn
 * rather than spending one of the four legs the real work needs. A format
 * error is the model failing to answer the question, so charging the turn for
 * it would punish the turn for the model's mistake.
 */
const MAX_FORMAT_RETRIES = exports.MAX_FORMAT_RETRIES = 2;

/**
 * Several subjects in one turn (the `multi-subject` arm): at most
 * this many skills, and each segment after the first gets this many legs.
 * Three legs is lookups, the offer, and a closing sentence; the last of them
 * is the forced offer when nothing was offered yet.
 */
const MAX_SEGMENTS = exports.MAX_SEGMENTS = 3;
const SEGMENT_LEGS = exports.SEGMENT_LEGS = 3;

/**
 * Sent back when a route leg produced no usable `load_skill` call.
 *
 * THE POINT: the turn does not end here. mini-swe-agent raises `FormatError`,
 * appends the error to the SAME conversation and asks again, and its whole
 * loop rests on the model never being able to finish by talking. Ours could:
 * prose plus `finish_reason: stop` fell through to `break`, and 90 of 308 evaluation
 * route legs ended that way. A dropped turn looked exactly like a finished one,
 * on screen and in the rows.
 */
function routeFormatError(availableSkills) {
  return 'Your last reply routed nothing, so the user saw their message land and nothing happen. ' + 'Every turn ends in exactly one load_skill call, and answering in prose is not one of ' + 'the options. Pick the closest id from the skill index; if nothing obviously fits, load ' + 'facts/interest, which is the catch-all and a real destination. ' + `Legal ids: ${availableSkills.join(', ')}. ` + 'Reply with your one short acknowledgement sentence and the load_skill call.';
}

/**
 * Re-asks allowed when the FINAL reply fails the reply gate.
 *
 * Its own budget, separate from `MAX_FORMAT_RETRIES`. Sharing the route budget
 * would leave a leaking reply with no correction on a turn that also had to
 * re-route, and the two failures are unrelated. One is enough: the route re-ask
 * succeeded on its first attempt every time it fired.
 */
const MAX_REPLY_RETRIES = exports.MAX_REPLY_RETRIES = 1;

/**
 * Sent back when the reply that is about to reach the user is not shippable.
 *
 * Same shape as `routeFormatError`, and for the same measured reason: on this
 * model a rule in the system prompt is advice it can decline. `facts/generic.md`
 * has forbidden the save wording since the skill was written, and 10% of evaluation
 * turns used it anyway.
 */
function replyFormatError(kind) {
  if (kind === 'change-claim') {
    return 'Your reply says the change already happened. Nothing changes until the user taps the card or ' + 'agrees to it, so that is not true yet. Rewrite the reply: say what the card will do. Do not ' + 'say anything is muted, hidden, filtered, followed, removed or updated now, and do not promise ' + 'to make the change yourself.';
  }
  if (kind === 'process') {
    return 'Your reply describes what you are about to do instead of answering. The user sees it as ' + 'your whole answer. Do not say you will check, look up or load anything, and do not ' + 'promise an offer, and do not explain how you filed a fact (keys, kinds, categories): ' + 'answer their message now in one or two plain sentences, or ask one short question.';
  }
  if (kind === 'save-claim') {
    return 'Your reply says you saved, noted or recorded something. Nothing is saved until the user ' + 'taps the card, so that is not true yet and it is the one thing you must never claim. ' + 'Rewrite the reply: say what you understood, and let the card do the rest. Keep your ' + 'question if you had one. Do not mention saving, noting, recording or storing at all.';
  }
  return 'Your reply exposed the scaffolding. The state block, the known-facts block, the tool names ' + 'and the skill ids are yours to work from and the user must never see them, and never write ' + 'about the user in the third person. Rewrite the reply as one or two plain sentences spoken ' + 'directly to them, about what they just told you.';
}

/**
 * Shown when a leaking reply survives its re-ask.
 *
 * A leak is REPLACED rather than trimmed: showing a user `<state>` or a tool
 * name is worse than showing a generic line, and surgery on arbitrary prose is
 * how a sentence gets mangled. A false save claim is NOT replaced, because a
 * slightly wrong word beside a visible card beats a mangled sentence; it is
 * counted instead.
 */
const REPLY_LEAK_FALLBACK = exports.REPLY_LEAK_FALLBACK = 'Got it. Anything else you would like to add?';

/**
 * Re-asks allowed when the final reply narrates the loop's process. Its own
 * budget, like the other two, for the same reason: the failures are unrelated.
 */
const MAX_PROCESS_RETRIES = exports.MAX_PROCESS_RETRIES = 1;

/** Shown when a narrating reply survives its re-ask on a turn that has no card
 *  to speak for it. A card on screen needs no words, so there the reply is
 *  simply dropped. */
const REPLY_PROCESS_FALLBACK = exports.REPLY_PROCESS_FALLBACK = "Sorry, I didn't get to that. Could you say it again?";

/** The last resort for a skill turn that would end silent: its closing leg
 *  wrote nothing usable either. The app passes the reader-language line. */
const REPLY_NO_ANSWER_FALLBACK = exports.REPLY_NO_ANSWER_FALLBACK = "I couldn't do that. Try asking another way.";

/** Beside every follow card: the leg's own sentence is never kept. Never about the
 *  profile. The app passes the reader-language line. */
const REPLY_FOLLOW_CARD_FALLBACK = exports.REPLY_FOLLOW_CARD_FALLBACK = 'This one is good to follow. Tick what you want and new articles land in Followed stories.';
/** The loop's own trip questions, in English; the app passes them translated. */
const TRIP_COPY = exports.TRIP_COPY = {
  when: 'When are you going?',
  how: 'How are you getting there?',
  flight: 'Flight',
  train: 'Train',
  car: 'Car',
  /** The last answer reworded the stored trip, and nothing more is asked. */
  done: 'Done.'
};

/** The closing leg of a turn that would otherwise end with no reply, no card
 *  and no question. Nothing was staged on such a turn by definition. */
const NO_ANSWER_NOTE = 'Nothing was offered, saved or changed this turn. ' + 'Write ONE short sentence, in the language of their message, that tells them what you understood and that nothing changed. ' + 'Do not say anything was saved, added, muted, hidden, followed or changed. Do not call a tool.';

/** Mirrors lib/algorithms/estimate-tokens.ts::estimateTokens; inlined so this folder imports
 *  nothing from the app. */
function estimateTokens(text) {
  const cjk = text.match(/[一-鿿㐀-䶿豈-﫿]/g);
  const c = cjk ? cjk.length : 0;
  return Math.ceil(c / 1.2) + Math.ceil((text.length - c) / 4);
}
function createAgentState(persona) {
  return {
    persona,
    turn: (0, _types.createAgentTurnState)()
  };
}

/** Caps facts in context. Keeps the FIRST n, which is correct only because the
 *  caller sorts newest-first -- taking the last n once sent a heavy persona the
 *  22 OLDEST facts while telling it not to re-extract what it already knew. */
const MAX_FACTS_IN_CONTEXT = exports.MAX_FACTS_IN_CONTEXT = 22;
function formatKnownFacts(facts) {
  if (facts.length === 0) return 'Nothing yet.';
  return facts.slice(0, MAX_FACTS_IN_CONTEXT).map(f => `- [${f.id}] '${(0, _stateLine.escapeUntrusted)(f.attribute ?? 'other', 60)}': ${(0, _stateLine.escapeUntrusted)(f.statement, 300)}${f.places ? ` (news from: ${(0, _stateLine.escapeUntrusted)(f.places, 120)})` : ''}`).join('\n');
}
const FAMILY_WORDS = /\b(?:kids?|children|child|son|daughter|partner|wife|husband|parents?|mother|father|mum|mom|dad|family|grandmother|grandfather)\b/i;
const ALL_WORDS = /\b(?:all|every(?:thing)?|alles|alle|tout|todo|todos|tutto|semua|sab)\b|सब|سب|كل|\bmy (?:facts|profile|data)\b/i;

/**
 * The removal card holds only facts the message (or the surface it was
 * opened from) names. "Remove the cricket one" with no cricket
 * fact gave a card for the profession; "Remove a fact" gave one for every fact.
 * Asking for all of them ("delete all my facts") keeps what the model resolved.
 * shortcut: the family and "all" words are a short list; a fact named only by a synonym is not grounded.
 */
function groundedDeleteTargets(targets, said) {
  const named = f => (0, _topicSimilarity.namesFact)(said, `${f.statement} ${f.attribute ?? ''}`) || FAMILY_WORDS.test(said) && ((0, _factSubject.isRelationalStatement)(f.statement) || /^(?:children|family|partner)/i.test(f.attribute ?? ''));
  if (ALL_WORDS.test(said)) return targets;
  return targets.filter(named);
}

/** "more" in the app's languages. shortcut: one word per language; add a phrase when a run shows one missed. */
const ASKS_FOR_MORE = /\b(?:more|meer|mehr|plus|más|mais|lebih)\b|di più|ज़्यादा|अधिक|أكثر/i;
function hidesWhatTheyWantMoreOf(args, message) {
  const actions = Array.isArray(args.actions) ? args.actions : [];
  return actions.some(a => a?.type === 'add_suppression') && ASKS_FOR_MORE.test(message) && !(0, _prose.asksForLess)(message);
}

/** The calls that put a change on screen for the user to confirm. */
const STAGING_TOOLS = new Set(['saveExtractedFacts', 'deleteUserFacts', 'proposeChanges', 'proposeTrack']);

/** A follow card's labels with a word the model wrote twice in a row dropped. */
function withoutRepeatedWords(card) {
  if (!Array.isArray(card.options)) return card;
  const options = card.options.map(o => {
    const row = o;
    return row && typeof row.label === 'string' ? {
      ...row,
      label: (0, _prose.dropRepeatedWords)(row.label)
    } : o;
  });
  return {
    ...card,
    options
  };
}
function parseArgs(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The origin a message states PLAINLY, or null: exactly one "I'm (an expat)
 * from X" / "originally from X" naming one to three words, title-cased. Any
 * second "from" ("partly from india and partly from kenya") is not plain.
 */
function plainOriginOf(message) {
  const t = message.replace(/[’]/g, "'");
  if ((t.match(/\bfrom\b/gi) ?? []).length !== 1) return null;
  const m = /\b(?:i'?m|i\s+am)\s+(?:(?:an?\s+)?(?:expat|immigrant|migrant)\s+|originally\s+)?from\s+([a-z][a-z'.-]*(?:\s+[a-z][a-z'.-]*){0,2}?)\s*(?:$|[,.!?;]|\s+and\b|\s+but\b)/i.exec(t) ?? /\boriginally\s+from\s+([a-z][a-z'.-]*(?:\s+[a-z][a-z'.-]*){0,2}?)\s*(?:$|[,.!?;]|\s+and\b|\s+but\b)/i.exec(t);
  if (!m) return null;
  return m[1].split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

/**
 * The model sometimes sends this list as a JSON STRING, which read as empty and
 * lost the reader's words with no card. A string that holds no list stays as it
 * is: it is a bad call, never the explicit empty save that means "no offer".
 */
function factListOf(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(e => e !== null && typeof e === 'object') : raw;
  } catch {
    return raw;
  }
}

/** The loop-written first leg of a "Save all" tap. */
function saveAllLeg(options) {
  const entries = options.map(o => ({
    statement: (0, _factPick.factPickStatement)(o)
  }));
  return {
    content: '',
    toolCalls: [{
      name: 'saveExtractedFacts',
      argumentsRaw: JSON.stringify({
        extracted_user_information: entries
      })
    }],
    finishReason: 'tool_calls',
    truncated: false,
    usage: null,
    modelSent: 'loop',
    latencyMs: 0,
    error: null
  };
}

/** Only a facts/* turn owes a proposal. A conversation/* turn legitimately
 *  answers in prose and proposes nothing. */
function isFactSkill(skillId) {
  return skillId !== null && skillId.startsWith('facts/');
}
function routeKindFromSkill(skillId) {
  const slash = skillId.indexOf('/');
  if (slash === -1) return null;
  const leaf = skillId.slice(slash + 1);
  return leaf && leaf !== 'generic' ? leaf : null;
}

/** The `<surface>` message: the hint alone on the route leg, hint and context
 *  on a skill leg, nothing when there is neither. */
function surfaceBlock(surface, skillLeg) {
  if (!surface) return [];
  const lines = [surface.hint, skillLeg ? surface.context : null].filter(l => !!l && l.trim().length > 0);
  return lines.length > 0 ? [{
    role: 'user',
    content: `<surface>\n${lines.join('\n')}\n</surface>`
  }] : [];
}
/** The follow skill: the only one with the follow tools, and the one More options runs. */
const FOLLOW_STORY_SKILL = exports.FOLLOW_STORY_SKILL = 'conversation/follow-story';
/** Saves nothing, so a turn forced here can never become a fact offer: a declined
 *  question. A forced-leg rule would not do, because prose emphasis moves this model
 *  little and word overlap cannot ground a message in another language. */
const QUESTION_SKILL = exports.QUESTION_SKILL = 'conversation/question';
const ABOUT_MERA_SKILL = 'conversation/about-mera';
/** The skill that answers what the message asks, from `parts` on load_skill; null when it asks nothing. */
const answeringSkillFor = parts => parts.includes('asks_about_mera') ? ABOUT_MERA_SKILL : parts.includes('asks_question') ? QUESTION_SKILL : null;
/**
 * Skills that end on a card and cannot answer a question: they run after the answer. Not the follow skill:
 * "Can you follow the war?" comes back as a question on a third of staging turns, and searched before its card.
 */
const runsAfterAnswer = id => id.startsWith('facts/') || id === 'conversation/feed-tuning';
/** To the skill that answers: what else the message says is another skill's, and nothing has been done about it. */
const ANSWER_ONLY_NOTE = 'Answer only what they ask. The app handles the rest of their message after your answer: do not comment on it, ' + 'and never say anything is saved, added or changed, or will be.';
/** To the skill that runs after the answer. A question alone leaves it nothing to offer. */
const ANSWERED_NOTE = 'Their question is already answered; do not answer it or mention it. Handle only what else the message says. ' + 'Asking about something says nothing about them, so it is never a fact, an interest or a story to follow. ' + 'If nothing else is left, call nothing and write nothing.';

/**
 * The app asked a fixed question, optionally after a fixed line from the reader
 * (a tapped option). No model call: it only tells the next turn what its answer
 * answers. A scripted line ends on its question, as its own last line, and these
 * lines are translated, so `trailingQuestion` (the ASCII mark only) cannot find it.
 * Nothing earlier stays open: no skill resumes on a plain yes and no older chip
 * answers, or a stale "Yes" would authorise a delete.
 */
function withScriptedQuestion(turn, line, readerLine) {
  withAppQuestion(turn, line.trim().split(/\n+/).pop() ?? line);
  turn.lastUserMessage = readerLine ?? null;
  turn.lastReply = line;
  turn.recentExchanges = (0, _backReference.withExchange)(turn.recentExchanges, readerLine ?? '', line);
}

/** The app asked this, so it is the newest ask, and no exchange is added: the
 *  onboarding intro's question is on screen, never a row of the chat. */
function withAppQuestion(turn, question) {
  turn.pendingChoice = null;
  turn.choiceTurn = null;
  turn.scriptedAsked = true;
  turn.lastQuestion = question;
  turn.lastTurnAskedQuestion = true;
  turn.lastSkill = null;
  turn.lastRoute = null;
}

/** A leg the loop wrote itself; the thread draws its card or chips like any call. */
function syntheticLeg(index, name, args, result) {
  const call = {
    name,
    argumentsRaw: JSON.stringify(args)
  };
  return {
    index,
    role: 'tool',
    systemPrompt: '',
    messages: [],
    toolCalls: [call],
    toolResults: [{
      name,
      result
    }],
    rawOutput: '',
    result: {
      content: '',
      toolCalls: [call],
      finishReason: 'synthetic',
      truncated: false,
      usage: null,
      modelSent: null,
      latencyMs: 0,
      error: null
    },
    inputTokens: 0,
    synthetic: true
  };
}

/** "How are you getting there?" with one chip per mode; the payload carries the mode. */
function tripHowChoice(copy) {
  return {
    question: copy.how,
    options: ['flight', 'train', 'car'].map(m => ({
      text: copy[m],
      payload: {
        travelMode: m
      }
    }))
  };
}

/** Puts the how question on screen as the loop's own ask_choice. */
function askTripHow(params, legs, trip) {
  const turn = params.state.turn;
  const choice = tripHowChoice(params.tripCopy ?? TRIP_COPY);
  const leg = syntheticLeg(legs.length, 'ask_choice', {
    question: choice.question,
    options: choice.options.map(o => o.text)
  }, {
    awaiting: 'user'
  });
  legs.push(leg);
  params.onLeg?.(leg);
  turn.pendingChoice = choice;
  turn.choiceTurn = turn.turnNumber;
  turn.tripAsk = {
    stage: 'how',
    trip,
    mode: null
  };
}

/** Stores the trip now, or rewords the stored one. False: the device kept nothing, so it is offered as a card. */
async function storeTrip(params, legs, trip, mode, tripId) {
  const facts = params.state.persona.facts;
  const {
    replaces: _byId,
    ends_at,
    ...rest
  } = (0, _trip.departureEntry)(trip, facts, mode) ?? trip;
  const entry = {
    ...rest
  };
  // What is known stays: "until 10 April" over a trip stored "27 March" keeps the first day.
  const known = (0, _trip.whenOf)(facts.find(f => f.id === tripId)?.statement ?? '');
  const told = (0, _trip.whenOf)(String(entry.statement));
  if (known && (!told || /^until\b/i.test(told) && !/\buntil\b/i.test(known))) {
    const bare = String(entry.statement).replace(told ?? '', '').replace(/[\s,]+$/, '');
    entry.statement = `${bare}, ${told ? `${known} ${told}` : known}`;
  }
  const when = (0, _trip.whenOf)(String(entry.statement));
  const now = params.deps.now?.() ?? Date.now();
  const end = (0, _trip.endOfLength)(when, now) ?? ((0, _trip.saysItsEnd)(`${params.userMessage}. ${String(trip.statement)}`) ? (0, _trip.notBeforeStart)(ends_at, when, now) : undefined);
  if (end !== undefined) entry.ends_at = end;
  const out = await params.deps.tools.saveTrip?.({
    entry,
    tripId
  });
  if (!out?.id) return false;
  params.state.turn.tripFactId = out.id;
  if (out.result) {
    const leg = syntheticLeg(legs.length, 'saveExtractedFacts', {
      extracted_user_information: [entry]
    }, out.result);
    legs.push(leg);
    params.onLeg?.(leg);
  }
  return true;
}

/**
 * The reader answered the loop's trip question. No model call: the trip gets
 * its time words, the departure its mode, and only a departure still missing
 * its mode is asked how (once, so a trip costs two questions at most).
 */
async function answerTripQuestion(params, ask, answer) {
  const {
    state,
    userMessage,
    deps
  } = params;
  const turn = state.turn;
  turn.turnNumber += 1;
  turn.scriptedAsked = false;
  const legs = [];
  const trip = ask.stage === 'when' ? (0, _trip.withWhen)(ask.trip, answer.when ?? ask.when ?? null) : ask.trip;
  const mode = answer.mode ?? ask.mode;
  const departure = (0, _trip.departureEntry)(trip, state.persona.facts, mode);
  const askHow = ask.stage === 'when' && departure !== null && mode === null;
  const onFile = new Set(state.persona.facts.map(f => (0, _prose.comparableStatement)(f.statement)));
  // The stored trip is reworded in place. One the reader removed since is offered, never put back.
  const tripId = state.persona.facts.find(f => f.id === turn.tripFactId)?.id ?? null;
  const stored = tripId !== null && (await storeTrip(params, legs, trip, mode, tripId));
  if (!stored || !askHow) turn.tripFactId = null;
  // One fact per trip: the departure when there is a home, else the trip; nothing while how is asked.
  const entries = (askHow || stored ? [] : [departure ?? trip]).filter(e => !onFile.has((0, _prose.comparableStatement)(String(e.statement))));
  const proposals = entries.map(e => ({
    statement: String(e.statement),
    kind: 'interest',
    place: null,
    replaces: null
  }));
  if (entries.length > 0) {
    const out = await deps.tools.saveExtractedFacts({
      extracted_user_information: entries,
      proposals
    });
    const leg = syntheticLeg(legs.length, 'saveExtractedFacts', {
      extracted_user_information: entries
    }, out);
    legs.push(leg);
    params.onLeg?.(leg);
  }
  if (askHow) askTripHow(params, legs, trip);
  turn.turnActive = false;
  turn.offeredStatements = proposals.map(p => p.statement.toLowerCase());
  turn.lastTurnAskedQuestion = turn.pendingChoice !== null;
  turn.lastQuestion = turn.pendingChoice?.question ?? null;
  turn.lastRoute = 'interest';
  turn.lastSkill = 'facts/interest';
  if (turn.pendingChoice === null) turn.choiceTurn = null;
  turn.lastUserMessage = userMessage;
  // The card above changed in place, so the turn says so itself.
  const reply = stored && !askHow ? (params.tripCopy ?? TRIP_COPY).done : '';
  turn.lastReply = reply || null;
  turn.recentExchanges = (0, _backReference.withExchange)(turn.recentExchanges, userMessage, reply);
  turn.lastSubjects = (0, _backReference.subjectsOf)(stored ? [String(trip.statement)] : proposals.map(p => p.statement));
  turn.resolvedChoice = null;
  return {
    legs,
    reply,
    acknowledgement: '',
    closingLegFired: false,
    noAnswerFallbackUsed: false,
    closingClaim: false,
    stagedSomething: entries.length > 0 || askHow || stored,
    processRetries: 0,
    replyProcessUnfixed: false,
    typedYesResume: false,
    combinedRewriteOffered: null,
    terminalReason: askHow ? 'awaiting-user' : 'settled',
    unknownTools: [],
    routeKind: 'interest',
    skillLoaded: 'facts/interest',
    skillsLoaded: ['facts/interest'],
    proposals,
    legBudgetHit: false,
    legCapped: false,
    rerouteAttempts: 0,
    forcedProposal: false,
    formatRetries: 0,
    replyRetries: 0,
    replyClaimUnfixed: false,
    replyLeakUnfixed: false,
    reProposals: 0,
    refusedReplaces: 0,
    resumedSkill: true,
    state: turn
  };
}
async function runAgentTurn(params) {
  const {
    state,
    userMessage,
    deps
  } = params;
  let maxLegsThisTurn = params.maxLegs ?? MAX_AGENT_LEGS;
  const model = params.model ?? 'BIG';
  const leakFallback = params.fallbacks?.leak ?? REPLY_LEAK_FALLBACK;
  const processFallback = params.fallbacks?.process ?? REPLY_PROCESS_FALLBACK;
  const noAnswerFallback = params.fallbacks?.noAnswer ?? REPLY_NO_ANSWER_FALLBACK;
  /** Skills the arm hides behave as if they did not exist (a step's control). */
  const hiddenSkills = (0, _arms.resolveAgentArm)(params.promptVariant).hideSkills ?? [];
  const loadSkillFn = id => hiddenSkills.includes(id) ? null : (deps.loadSkill ?? _skillLoader.loadSkill)(id);
  /** OFF only on the `pre-enforcement` control arm, which reproduces the loop
   *  as measured: a route leg that produced no route ends the turn, and the
   *  route leg carries all four discovery tools. */
  const enforceRoute = (0, _arms.routeEnforcementFor)((0, _arms.resolveAgentArm)(params.promptVariant)) === 'on';
  const multiSubject = (0, _arms.multiSubjectFor)((0, _arms.resolveAgentArm)(params.promptVariant)) === 'on';
  const groundForcedOffer = (0, _arms.forcedOfferGroundingFor)((0, _arms.resolveAgentArm)(params.promptVariant)) === 'on';
  const closeForcedOffer = (0, _arms.forcedOfferClosingFor)((0, _arms.resolveAgentArm)(params.promptVariant)) === 'on';
  /** Every leg carries the recent conversation; 'off' is its control. */
  const recentOn = (0, _arms.recentConversationFor)((0, _arms.resolveAgentArm)(params.promptVariant)) === 'on';
  /** What this turn is about, carried to the next turn as `lastSubjects`. */
  const subjectsThisTurn = [];

  // ---- resolve a pending choice BEFORE anything else -----------------------
  // The tap arrives as an ordinary message. Matching it here is what lets the
  // next leg save the chosen place without a second lookup.
  const turn = state.turn;
  let saveAllOptions = null;
  if (params.forcedSkill) turn.pendingChoice = null;
  // THE LOOP'S OWN TRIP QUESTION, read once. An answer finishes the trip with no
  // model call; any other message leaves what it held to the end of this turn.
  // A how chip never becomes `resolvedChoice`, which authorises deletes.
  const tripAsk = params.mode === 'moreOptions' || params.forcedSkill ? null : turn.tripAsk ?? null;
  if (params.mode !== 'moreOptions' && !params.forcedSkill) turn.tripAsk = null;
  /** The stored trip whose question this message may answer; kept past the turn only while one is still open. */
  const tripWasStored = (turn.tripFactId ?? null) !== null;
  const openFact = state.persona.facts.find(f => f.id === turn.tripFactId);
  let openTrip = openFact?.id ?? null;
  let openTo = openFact ? (0, _trip.destinationOf)(openFact.statement) : null;
  // WHEN IT ENDS IS READ HERE, whoever asked: with the trip already in its facts the model often saves nothing.
  const end = openFact && openTo && params.mode !== 'moreOptions' && !params.forcedSkill ? (0, _trip.readTripEnd)(userMessage, openFact.statement, turn.pendingChoice?.question ?? turn.lastQuestion, deps.now?.() ?? Date.now()) : null;
  if (openFact && end) {
    turn.pendingChoice = null;
    const trip = {
      ...(tripAsk?.trip ?? {
        questionnaire_attribute: _trip.TRAVEL_KEY
      }),
      // With no home on file the fact is the trip as told, and keeps its other words.
      statement: (0, _trip.isDepartureStatement)(openFact.statement) ? `Trip to ${openTo}` : openFact.statement.replace((0, _trip.whenOf)(openFact.statement) ?? '', '').replace(/[\s,]+$/, ''),
      ...(end.endsAt ? {
        ends_at: end.endsAt
      } : {})
    };
    return answerTripQuestion(params, {
      stage: 'when',
      trip,
      mode: (0, _trip.travelModeOf)(openFact.statement)
    }, {
      when: end.when,
      mode: (0, _trip.travelModeOf)(userMessage)
    });
  }
  if (tripAsk) {
    const said = userMessage.trim().toLowerCase();
    const chip = tripAsk.stage === 'how' ? turn.pendingChoice?.options.find(o => o.text.trim().toLowerCase() === said) : undefined;
    const tapped = chip?.payload?.travelMode;
    const answer = tapped ? {
      when: null,
      mode: tapped
    } : (0, _trip.readTripAnswer)(tripAsk.stage, userMessage);
    if (answer) {
      turn.pendingChoice = null;
      return answerTripQuestion(params, tripAsk, answer);
    }
  }
  turn.tripFactId = null;
  /** A chip question was on screen when this message came, answered or not. */
  const choiceWasWaiting = turn.pendingChoice !== null;
  if (turn.pendingChoice) {
    // EXACT match only, and the chips are the only thing that can consume a
    // pending choice. Anything else is a new turn, and the stale choice is
    // dropped rather than carried: a bare "Yes" typed into a fresh thread must
    // never be read as the answer to a question from another conversation.
    // The chip's text, or the model's own wording a chain replaced: typing
    // "Amsterdam" still answers a chip that reads "Amsterdam, North Holland,
    // Netherlands".
    const said = userMessage.trim().toLowerCase();
    const tapped = turn.pendingChoice.options.find(o => o.text.trim().toLowerCase() === said || o.modelText?.trim().toLowerCase() === said);
    if (tapped) {
      turn.resolvedChoice = {
        question: turn.pendingChoice.question,
        text: tapped.text,
        payload: tapped.payload
      };
      turn.pendingChoice = null;
    } else {
      // A "SAVE ALL" TAP on a chip list of distinct facts (owner rule).
      // It is NOT a resolved choice: it never authorises a delete or a
      // cross-key replace. It resumes the asking skill and offers every
      // option as a card, without asking the model to pick again.
      const texts = turn.pendingChoice.options.map(o => o.text);
      if ((0, _factPick.isFactPickChoice)(texts) && userMessage.trim() === (0, _factPick.joinFactPick)(texts)) {
        saveAllOptions = texts;
      }
      // No chip answered: the choice is stale, as said above. Kept, its
      // question went back as `lastQuestion` on every later turn.
      turn.pendingChoice = null;
    }
  }
  // A PLAIN YES to the last question continues that question's subject, the
  // same way a chip tap does, but it is NEVER a confirmation: resolvedChoice
  // stays null, so it cannot authorise a delete or a tap-gated replace. Measured
  // on device: "Yes please add it." after an offer routed fresh, landed on
  // conversation/question, and asked the same thing again as chips.
  // A PLAIN NO continues the same way (owner ruling): a short answer
  // to the pending question resumes it, anything else is a new turn.
  const plainAnswer = (0, _prose.isPlainYes)(userMessage) ? 'yes' : (0, _prose.isPlainNo)(userMessage) ? 'no' : null;
  // THE MOST RECENT ASK IS THE ONE A REPLY ANSWERS. A waiting card newer than
  // the waiting chip question takes a plain yes or no (on the route leg, as
  // applyProposal / cancelProposal), so the older question is not resumed.
  turn.turnNumber += 1;
  const pendingCard = state.pendingProposal ?? null;
  const cardTurn = pendingCard && turn.lastCard && turn.lastCard.proposalId === pendingCard.id ? turn.lastCard.turn : 0;
  const scriptedAsked = turn.scriptedAsked === true;
  turn.scriptedAsked = false;
  const cardIsNewest = pendingCard !== null && !scriptedAsked && (!choiceWasWaiting || cardTurn > (turn.choiceTurn ?? 0));
  /** The skill a route-leg answer to the card resumes. */
  const cardSkill = pendingCard && turn.lastCard && turn.lastCard.proposalId === pendingCard.id ? turn.lastCard.skill : 'conversation/feed-tuning';
  const typedYesResume = !cardIsNewest && turn.resolvedChoice === null && turn.lastQuestion !== null && turn.lastSkill !== null && turn.lastSkill.startsWith('facts/') && plainAnswer !== null;
  const answerPending = turn.lastTurnAskedQuestion && turn.resolvedChoice === null && !typedYesResume && saveAllOptions === null;
  // Read BEFORE the turn overwrites it at the end, and held for every leg: the
  // question belongs to the turn being answered, not to the one being written.
  const lastQuestion = turn.lastQuestion;
  turn.turnActive = true;
  const legs = [];
  const proposals = [];
  let systemPrompt = (0, _routerPrompt.buildRouterPrompt)({
    surface: state.persona.surface,
    languageName: state.persona.languageName,
    // Only when the question's TEXT is unknown, the same rule as the state
    // line: "They did NOT answer" is false for a typed answer, and the state
    // line already states the question that answer follows.
    answerPending: answerPending && lastQuestion === null,
    // THE ARM, APPLIED. Omitting this made every agent arm send a byte-identical
    // leg-0 prompt, so three evaluation runs each compared the shipped configuration
    // against itself across four "arms". `promptVariant` was declared on the
    // params, passed by the eval runner, and read nowhere.
    arm: params.promptVariant,
    webSearch: typeof deps.tools.webSearch === 'function'
  });
  // A loaded body REPLACES the router prompt, so the identity and the language
  // and punctuation rules are re-appended to the body.
  // Last in the PROMPT, not on the wire: text-xml appends the English tools
  // block after it, and tool results follow (see `aboutMeraAnswerNote`).
  const brandLine = (0, _routerPrompt.brandRule)(state.persona.languageName);
  // WHAT A SKILL LEG IS TOLD ABOUT PAGES AND SEARCH follows its tools. A leg
  // with no search learns who it is and nothing more: told it could search
  // and open no page, fact and card legs answered "I can't open links" and
  // quoted the publishers sentence to messages that named no link. The link
  // rule and its reason reach a question leg only when the message holds a
  // link; about-mera keeps all of it (its reference text says the same).
  const webSearchOn = typeof deps.tools.webSearch === 'function';
  const identityFor = skill => skill === 'conversation/about-mera' ? (0, _identity.meraIdentity)({
    abilities: _routerPrompt.HARNESS_ABILITIES,
    webSearch: webSearchOn
  }) : skill === 'conversation/question' ? (0, _identity.meraIdentity)({
    abilities: _routerPrompt.HARNESS_ABILITIES,
    webSearch: webSearchOn,
    links: (0, _identity.holdsLink)(userMessage)
  }) : (0, _identity.meraRouteIdentity)({
    abilities: _routerPrompt.HARNESS_ABILITIES,
    webSearch: false
  });
  const skillPrompt = (body, skill) => `${identityFor(skill)}\n\n${body}\n\n${(0, _routerPrompt.voiceRules)(state.persona.languageName)}${brandLine ? `\n${brandLine}` : ''}`;
  let routeKind = null;
  let skillLoaded = null;
  /** Every skill this turn ran, in order. One entry unless the multi-subject
   *  arm queued more. */
  const skillsLoaded = [];
  /** Skills the route leg asked for beyond the first, waiting their turn. */
  const queuedSkills = [];
  /** THE ANSWER COMES FIRST: the skill that answers the message's question, run before the routed one. */
  let answeringSkill = null;
  /** The skill that runs after the answer may have nothing to offer, so it is never forced. */
  let offerMayBeEmpty = false;
  /** What it said, held apart so no later card, trip question or claim check rewrites it. */
  let answer = '';
  /** Per-segment outcome, collected only when more than one segment ran. */
  const segmentReplies = [];
  const segmentTerminals = [];
  /** The segment whose ask_choice is waiting. A tap resumes THAT skill. */
  let askingSkill = null;
  let proposedAny = false;
  /** True when this turn RESUMED the skill that asked the question, instead of
   *  spending a leg routing a chip tap as if it were a fresh intent. */
  let resumedSkill = false;

  // ---- a chip tap CONTINUES the turn that asked -----------------------------
  // A disambiguation answer is not a new intent, and routing it as one loses
  // the subject the question was about.
  //
  // MEASURED ON DEVICE, and the worst data-loss path found so far: "my
  // girlfriend's parents live in Porto Santo" routed correctly to
  // `facts/family` and asked which Porto Santo. The tap came back as an
  // ordinary message, the router saw a bare place name against a persona with
  // a residence fact, and sent it to `facts/residence`. That skill has no idea
  // whose home it is, so it proposed "Lives in Vila Baleira" and offered it as
  // a REPLACEMENT for the user's own Amsterdam home.
  //
  // The subject guard on `replaces` cannot save this one: by then both
  // statements read as the user's own, because the model had already dropped
  // the girlfriend from the sentence. The subject has to survive the question,
  // which means resuming the skill rather than re-deciding.
  const forcedBody = params.forcedSkill ? loadSkillFn(params.forcedSkill) : null;
  if (forcedBody !== null) {
    // Like a resume, so the first leg is a skill leg and never a route.
    skillLoaded = params.forcedSkill;
    routeKind = routeKindFromSkill(skillLoaded);
    systemPrompt = skillPrompt(forcedBody, skillLoaded ?? '');
    resumedSkill = true;
    skillsLoaded.push(skillLoaded);
  } else if ((turn.resolvedChoice !== null || typedYesResume || saveAllOptions !== null) && turn.lastSkill !== null) {
    const body = deps.loadSkill(turn.lastSkill);
    if (body !== null) {
      skillLoaded = turn.lastSkill;
      routeKind = routeKindFromSkill(turn.lastSkill);
      systemPrompt = skillPrompt(body, skillLoaded ?? '');
      resumedSkill = true;
      skillsLoaded.push(turn.lastSkill);
    }
  }
  // MORE OPTIONS: the follow skill directly, one leg. Like a resume, so the
  // first leg is a skill leg and never a route.
  const moreOptionsMode = params.mode === 'moreOptions';
  if (moreOptionsMode) {
    const body = loadSkillFn(FOLLOW_STORY_SKILL);
    if (body !== null) {
      skillLoaded = FOLLOW_STORY_SKILL;
      routeKind = routeKindFromSkill(FOLLOW_STORY_SKILL);
      systemPrompt = skillPrompt(body, skillLoaded ?? '');
      resumedSkill = true;
      skillsLoaded.push(FOLLOW_STORY_SKILL);
    }
    // Two at most: a leg that only tried to search is refused, and the card
    // comes on the one more forced leg.
    maxLegsThisTurn = 2;
  }
  /** The note a More options leg ends on: the options on the card, escaped
   *  (labels are model text), and the room left. */
  const webNote = moreOptionsMode && params.moreOptions?.web ? 'The user tapped Regenerate with web search on the follow card. The device already searched the web: the ' + 'webSearch result above is everything, and you cannot search. Call proposeTrack with up to ' + `${Math.max(1, Math.min(4, params.moreOptions.room))} options for the story those results are about, each grounded in the results, ` + 'narrow event to broad story. ' + (params.moreOptions.shown.length > 0 ? 'Never repeat an option the card keeps: ' + params.moreOptions.shown.map(o => `"${(0, _stateLine.escapeUntrusted)(o.label, 80)}" (${(0, _stateLine.escapeUntrusted)(o.searchText, 120)})`).join('; ') + '. ' : '') + 'Write nothing else.' : null;
  const moreOptionsNote = webNote ?? (moreOptionsMode && params.moreOptions ? 'The user tapped More options on the follow card above. It already shows: ' + params.moreOptions.shown.map(o => `"${(0, _stateLine.escapeUntrusted)(o.label, 80)}" (${(0, _stateLine.escapeUntrusted)(o.searchText, 120)})`).join('; ') + `. Call proposeTrack with up to ${Math.max(1, params.moreOptions.room)} NEW options about the same story, each ` + 'different from every one shown: a narrower angle, a related thread or a wider frame. Never reword a shown one. ' + 'Write nothing else.' : null);
  // A place the chip resolved, carried for as long as the asking skill keeps
  // resuming. Any other turn starts clean.
  const tappedPlace = (0, _choiceBinding.placeFromPayload)(turn.resolvedChoice?.payload);
  if (tappedPlace) turn.confirmedPlace = tappedPlace;else if (!resumedSkill) turn.confirmedPlace = null;

  /** The route leg's acknowledgement. Kept apart from `reply` so it can never
   *  become the answer by default. */
  let acknowledgement = '';
  let reply = '';
  let legBudgetHit = false;
  /** One closing-sentence leg is allowed after a proposal, never a stream. */
  let silentLegAfterProposal = false;
  /** The closing leg after a silent forced offer: no tools, and any call it
   *  writes anyway is dropped (it would stage a second card). */
  let closingLegNow = false;
  /** Pushed AFTER the tool results on the closing leg, so the last thing the
   *  model reads is the instruction and not the staged save's JSON. */
  let closingNote = null;
  /** One more last step for a question turn whose last step said nothing. */
  let answerNowReasked = false;
  /** One re-ask for an about-mera leg that answered without the reference text. */
  let explainReasked = false;
  /** Prose written AFTER a skill loaded. The route leg's acknowledgement does
   *  not count: it says the turn began, not that the user was answered. */
  let answeredTheUser = false;
  /** Reply-gate budget and residue, reported so the rate stays measurable. */
  let replyRetries = 0;
  let replyClaimUnfixed = false;
  let replyLeakUnfixed = false;
  let processRetries = 0;
  let replyProcessUnfixed = false;
  /** WHY the turn stopped. Counted, so a failure shows up in the rows rather
   *  than as an ordinary settled turn that happened to do nothing. */
  let terminalReason = 'settled';
  /** Tool names the model invented. `add_fact` and `update_fact` were observed;
   *  they are not in the payload and executing nothing silently made them look
   *  like a normal turn. */
  const unknownTools = [];
  /** The status of the last lookup_place this turn, or null if none ran. */
  let lastLookupStatus = null;
  /** Words a single-place lookup could not use ("niew west" beside Amsterdam),
   *  with the place they belong to. The place service has no districts, so
   *  this is the only record of the finer area the user named. */
  let finerArea = null;
  /** An ask_choice about the home ran this turn, refused or not. The loop then
   *  offers no home of its own: never propose and ask on one fact. */
  let askedAboutHome = false;
  /** Everything the model wrote this turn, read only for its spelling of the
   *  finer area. */
  const modelTexts = [];
  /** A lookup this turn could not place what the user named. */
  let sawNoMatch = false;
  /** A removal card is on screen this turn; it is the question. */
  let deleteCardOffered = false;
  /** proposeTrack was refused: the message named no story. */
  let trackRefused = false;
  /** The device offers the card tools (filters and sources). */
  const cardsOffered = typeof deps.tools.proposeChanges === 'function';
  /** A card staged, applied or dropped earlier in THIS turn. The model never
   *  sees its own earlier calls, so the state line says so. */
  let cardThisTurn = null;
  /** applyProposal applied something with no errors: a change claim is true. */
  let appliedCleanly = false;
  /** The loaded skill may stage a card. */
  const stagesCards = () => skillLoaded !== null && ((0, _skillLoader.skillTools)(skillLoaded) ?? []).includes('proposeChanges');
  /** An unverified home was held back because it would replace the verified
   *  home on file; the chip offers the user's own words instead. */
  let heldBackUnverifiedHome = false;
  /** The loop put the "Save as I wrote it" chip on screen. */
  let saveAsWrittenOffered = false;
  /** An undated trip, held so the turn asks when it is (facts/interest's own
   *  rule, which the model skipped on device). */
  let heldTrip = null;
  /** A fact skill put its own chip question on screen this turn: it replaces the loop's trip questions. */
  let factSkillAsked = false;
  /** A dated trip whose departure waits for how they travel. */
  let tripToAskHow = null;
  /** Trips that need no question, stored at the end of the turn. */
  const tripsToStore = [];
  const ownTrip = deps.tools.saveTrip && !moreOptionsMode ? (0, _trip.ownTripIn)(userMessage) : null;
  const calledOff = (0, _trip.callsOffTrip)(userMessage);
  /** "in March 27": the month is stored and the loop asks when, whatever the model read into it. */
  const unclearWhen = ownTrip === null ? null : (0, _trip.monthOfUnclearYear)(ownTrip.words, deps.now?.() ?? Date.now());
  /**
   * Where a trip goes without a tap: over the stored trip its question is open for, over a stored one to the
   * same place that has no time yet, or in as a new fact when the reader stated it as their own. Null: a card.
   */
  const storeTarget = async (e, fromWords = false) => {
    if (!deps.tools.saveTrip || calledOff) return null;
    const facts = state.persona.facts;
    const statement = String(e.statement);
    const to = (0, _trip.destinationOf)(statement);
    if (!to || (0, _trip.isHomePlace)(to, facts) || !(0, _trip.statesOwnTrip)(statement)) return null;
    const next = String((0, _trip.departureEntry)(e, facts, null)?.statement ?? statement);
    /** Written over in place only when nothing the fact says is lost; else a card shows the change. */
    const over = id => (0, _trip.losesWords)(facts.find(f => f.id === id)?.statement ?? '', next) ? null : {
      tripId: id
    };
    if (openTrip !== null && (0, _trip.samePlace)(to, openTo)) return over(openTrip);
    if (ownTrip === null || (0, _trip.isTripUnderWayOrPast)(statement) || !/^\p{Lu}/u.test(to)) return null;
    // "Going to" alone, or a place the loop cut from the words itself, must be a real place.
    const filed = (0, _trip.tripOnFile)(to, facts);
    const sure = filed !== null || ownTrip.namesTravel && (!fromWords || userMessage.includes(to));
    if (!sure && !(await isRealPlace(to))) return null;
    if (filed === null) return typeof e.replaces === 'string' || (0, _trip.similarTripOnFile)(to, facts) ? null : {
      tripId: null
    };
    return (0, _trip.whenOf)(facts.find(f => f.id === filed).statement) === null ? over(filed) : null;
  };
  /** A country, or a town the place service knows by exactly this name. An unreachable service is a no. */
  const isRealPlace = async name => {
    if ((0, _countryUtils.isCountryName)(name)) return true;
    // Never `userTerm`: a prefix match carries the reader's own word there, whatever it was.
    const named = p => (0, _trip.samePlace)(p.locality, name);
    if ([...placeCandidates, ...resolvedPlacesThisTurn].some(named)) return true;
    const out = await deps.tools.lookupPlace({
      query: name
    });
    return out.status === 'resolved' && out.places.some(named);
  };
  /** A statement that turned out not to be offered: a later card for it must not read as a repeat. */
  const forgetOffer = statement => {
    const at = proposals.findIndex(p => p.statement === statement);
    if (at >= 0) proposals.splice(at, 1);
    proposedStatements.delete(statement.toLowerCase());
    const o = offeredThisTurn.indexOf(statement.toLowerCase());
    if (o >= 0) offeredThisTurn.splice(o, 1);
  };
  const withdrawEntry = (list, entry) => {
    list.splice(list.indexOf(entry), 1);
    forgetOffer(String(entry.statement));
  };
  const store = async (trip, mode, tripId) => {
    if (!(await storeTrip(params, legs, trip, mode, tripId))) return false;
    openTrip = turn.tripFactId ?? null;
    openTo = (0, _trip.destinationOf)(String(trip.statement));
    return true;
  };
  /** Departures the loop wrote itself this turn: never mistaken for the model's own. */
  const loopDepartures = new Set();
  /** Follow legs left: the card, then one required retry (the More options budget). */
  let followLegsLeft = 0;
  let followCardStaged = false;
  /** The forced leg after a follow leg that called nothing was spent. */
  let followRetried = false;

  /**
   * "SAVE AS I WROTE IT" (owner ruling): the user's own sentence, as a
   * fact, for the chip the UI adds under a question or after a failed lookup.
   * Written by the loop, never the model, and never an option of
   * `pendingChoice`: a chip there becomes `resolvedChoice`, which authorises
   * deletes and cross-key replaces. The UI commits it directly on tap. Only the
   * prefix is made third person ("I live in X" gives "Lives in X"); no content
   * word changes. The home key only on a residence turn about the user.
   */
  const saveAsWrittenEntry = () => {
    const original = (resumedSkill && turn.lastUserMessage ? turn.lastUserMessage : userMessage).trim();
    const shaped = (0, _factNormalise.asThirdPersonFact)({
      statement: original
    }).statement;
    const statement = typeof shaped === 'string' && shaped.trim() ? shaped.trim() : original;
    const topicSkill = routeKind && deps.skillIds().includes(`topics/${routeKind}`) ? `topics/${routeKind}` : undefined;
    return {
      statement,
      ...(skillLoaded === 'facts/residence' && !(0, _factSubject.isRelationalStatement)(original) ? {
        questionnaire_attribute: _combinedFact.CANONICAL_LOCATION_KEY
      } : {}),
      ...(topicSkill ? {
        topic_skill_id: topicSkill
      } : {})
    };
  };
  /** The district a loop-written home leads with: the looked-up neighbourhood,
   *  else the finer area in the model's spelling or the user's own words, else
   *  nothing (the locality alone). Never downgrades to the city while the user
   *  named something finer. */
  const districtFor = place => place.neighbourhood ?? (finerArea && finerArea.place.locality === place.locality && finerArea.place.countryCode === place.countryCode ? (0, _fuzzyPlace.correctedDistrict)(finerArea.words, modelTexts) : place.locality);
  /** The loop may offer a home of its own only when the message is about the
   *  USER's home. "My girlfriend's parents live in Porto Santo" on an origin
   *  turn was offered back as "Lives in Porto Santo" for the user. */
  const aboutOwnHome = !(0, _factSubject.isRelationalStatement)(userMessage) && !(0, _factNormalise.speaksOfCommuteNotHome)(userMessage) || /\b(?:i|we)(?:['’]m|\s+am|\s+are|['’]re)?\s+(?:(?:have\s+|just\s+|recently\s+)*moved|live|living|based|reside)\b/i.test(userMessage);
  /** A place the user named, up to a typo, by any of its names. */
  const userNamed = p => (0, _fuzzyPlace.userSaidPlace)(p.locality, userMessage) || p.neighbourhood !== undefined && (0, _fuzzyPlace.userSaidPlace)(p.neighbourhood, userMessage) || p.userTerm !== undefined && (0, _fuzzyPlace.userSaidPlace)(p.userTerm, userMessage);
  /** Every lookup this turn that resolved to exactly ONE place. A later
   *  lookup ("India") resets `placeCandidates`, so the end-of-turn offer
   *  reads this instead. */
  const resolvedPlacesThisTurn = [];
  let placeCandidates = resumedSkill && turn.confirmedPlace ? [turn.confirmedPlace] : [];
  let similarFactCount = null;
  const toolResultsThisTurn = [];
  const lookedUp = () => toolResultsThisTurn.some(tr => tr.name !== 'load_skill');
  if (moreOptionsMode && params.moreOptions?.web) toolResultsThisTurn.push({
    name: 'webSearch',
    result: params.moreOptions.web
  });
  /**
   * Continuation calls already made this turn, keyed name+arguments.
   *
   * A forcing tool repeated with IDENTICAL arguments has nothing new to tell
   * the model, so it must not buy another leg. Measured on device: asked "I
   * enjoy playing chess", the model called `load_skill('facts/generic')` on
   * every leg, each one forced a continuation, and the turn burned all four
   * legs and ended at the cap having produced one sentence and no fact. The
   * prose-settles rule was never reached because a forcing tool outranks it.
   */
  const continuationsSeen = new Set();
  /** Attempts to load a skill after one was already loaded this turn. Counted
   *  so a prompt that keeps re-routing is visible rather than merely slow. */
  let rerouteAttempts = 0;
  /** saveExtractedFacts / ask_choice / deleteUserFacts. A facts/* turn that
   *  settles without ONE of these produced nothing the user can act on: no
   *  card, no topics, no signal. Two device turns did exactly that. */
  let proposedSomething = false;
  let forcedProposal = false;
  let reProposals = 0;
  /** Replaces refused because the two facts are about different people. */
  let refusedReplaces = 0;
  /** Statements find_similar_facts returned, normalised. A proposal equal to
   *  one is a RE-proposal of a fact already on file, not a new fact. */
  // EVERY fact on file, not just what find_similar_facts returned: a forced
  // leg re-offered "Follows EU regulation" beside a reply saying it was
  // already on file, and that turn had never called the lookup.
  const existingStatements = new Set(state.persona.facts.map(f => (0, _prose.comparableStatement)(f.statement)).filter(Boolean));
  /** Statements already offered THIS TURN, so one fact cannot become two
   *  cards. Separate from `existingStatements`, which holds facts on file. */
  // Seeded on a resume: the cards the previous turn offered are still on
  // screen, so the resumed skill must not offer them a second time.
  const pendingCardList = (state.pendingCardStatements ?? []).filter(s => s.trim().length > 0);
  const proposedStatements = new Set([...(resumedSkill ? turn.offeredStatements : []), ...pendingCardList.map(s => s.trim().toLowerCase())]);
  /** What THIS turn offered, carried to the next turn for the same reason. */
  const offeredThisTurn = [];
  /** A home fact was already offered this turn (see the save handler). */
  let homeOfferedThisTurn = false;
  /** Facts a card already offers to replace this turn. A second offer for the
   *  same old fact is merged into the first card (same call) or dropped (later
   *  leg): the owner saw two "Replace this fact?" cards for one old fact. */
  const replaceTargetsThisTurn = new Set();
  let existingFacts = [];
  /** A retired combined origin-and-home fact still on file, if any. */
  const combinedFactOnFile = state.persona.facts.find(f => (0, _combinedFact.isCombinedOriginFact)(f.attribute)) ?? null;

  /** True for the ONE forced leg. */
  let forcingProposalNow = false;
  /** A message that only acknowledges states no fact (a typed yes resuming a
   *  question is not one: its subject is the question's). */
  const onlyAcknowledges = (0, _prose.isAcknowledgement)(userMessage) && !resumedSkill;
  /** A see-less request (stop, less, mute, hide): a filter, never a fact card.
   *  A typed ok resuming the question asked after one carries its subject. */
  const seeLess = (0, _prose.asksForLess)(userMessage) || resumedSkill && (0, _prose.asksForLess)(turn.lastUserMessage ?? '');
  /** "No new card" is the answer: an acknowledgement, an explicit empty save
   *  on a see-less request or beside a waiting card, or an offer that was a
   *  card still waiting on screen. Never forced after it: a forced leg after "stop showing me
   *  cricket" invented "No longer follows cricket news" as a replace of an
   *  unrelated fact. */
  let noOfferIsTheAnswer = onlyAcknowledges;
  /** Waiting cards by their compared form, so the note quotes them as shown. */
  const waitingCards = new Map(pendingCardList.map(s => [s.trim().toLowerCase(), s]));
  /** A waiting card that is a REWORDING of `statement` (the near-twin rule,
   *  with its guards: never a home, and the subject must agree): a staging run
   *  staged "Follows the NASA Artemis lunar program" beside the waiting
   *  "Follows NASA's Artemis lunar program". Two Amsterdam districts share
   *  most words and are two homes; "Father teaches in Bhopal" is not the
   *  user's "Teaches in Bhopal". */
  const waitingTwinOf = statement => {
    const a = (0, _prose.comparableStatement)(statement);
    return pendingCardList.find(card => {
      if (/^lives in\b/i.test(card.trim()) || !(0, _factSubject.mayReplace)(statement, card)) return false;
      const b = (0, _prose.comparableStatement)(card);
      return (0, _topicSimilarity.contentJaccard)(a, b) >= NEAR_TWIN_JACCARD || (0, _topicSimilarity.isSubsetTopic)(a, b) || (0, _topicSimilarity.isSubsetTopic)(b, a);
    });
  };
  /** One closing leg per turn points at a waiting card, whichever path asked. */
  let pointedAtCardThisTurn = false;
  /** Everything a forced offer may draw its subject from: this message, the
   *  question it answers and the message that question followed, a tapped
   *  chip, the places looked up this turn, and the facts on file (the loop's
   *  own expat status names the home's country, which nobody typed). */
  const groundingText = () => [userMessage, ...state.persona.facts.map(f => f.statement), lastQuestion, resumedSkill || lastQuestion !== null ? turn.lastUserMessage : null, turn.resolvedChoice?.text,
  // A message that points back may name a subject only the recent
  // conversation carries ("add that to my interests" after an answer).
  // Only then: otherwise a fact from an earlier message must never be
  // offered in this one.
  ...(recentOn && (0, _backReference.pointsBack)(userMessage) ? [...turn.lastSubjects, ...turn.recentExchanges.flatMap(x => [x.user, x.reply])] : []), ...[...placeCandidates, ...resolvedPlacesThisTurn].flatMap(p => [p.neighbourhood, p.userTerm, p.locality, p.admin1, p.countryName, p.bloc])].filter(Boolean).join(' ');
  const recentBlock = (0, _backReference.renderRecentBlock)(turn.recentExchanges, turn.lastSubjects);
  const recentMessage = recentBlock ? [{
    role: 'user',
    content: recentBlock
  }] : [];

  /** Route legs re-asked after producing no route. Raises this turn's leg
   *  ceiling so a re-ask does not cost the turn a leg of real work. */
  let formatRetries = 0;
  /** The violation named back to the model, consumed by the next leg. */
  let formatErrorNote = null;
  let nextLegIndex = 0;
  segments: while (true) {
    for (let index = nextLegIndex;; index++) {
      nextLegIndex = index + 1;
      // THE LAST LEG OF A FACTS TURN IS AN OFFER. Measured on device: "I also
      // follow the Champions League" spent route + three find_similar_facts
      // (each a different `kind`, so each bought a leg), hit the cap, and ended
      // `settled` on "Let me check what you already follow, then I can offer
      // this." with nothing offered. The forced leg used to run only when a leg
      // settled on prose, which a turn walking to the cap never does.
      if (index === maxLegsThisTurn + formatRetries - 1 && isFactSkill(skillLoaded) && !proposedSomething && !forcingProposalNow && !noOfferIsTheAnswer) {
        forcingProposalNow = true;
        forcedProposal = true;
      }
      if (index >= maxLegsThisTurn + formatRetries) {
        legBudgetHit = true;
        // RUNNING OUT OF LEGS IS NOT THE SAME AS FAILING. Measured in an evaluation run: 16 of
        // the 18 baseline turns labelled `leg-cap` had already called
        // saveExtractedFacts, and the commonest "capped" shape was
        // load_skill > find_similar_facts > lookup_place > saveExtractedFacts,
        // which is a correct residence turn. What that turn is missing is a
        // closing sentence, not its work. Reporting it as a cap failure inflated
        // the rate to 23% and buried the ~2 in 18 that are real.
        //
        // A USABLE REPLY COUNTS TOO, not just a proposal. On device, "I'm
        // travelling to Hawaii" produced exactly the right answer ("a trip rather
        // than your permanent home, I won't update your residence fact") and was
        // painted as a failure, because a turn that correctly proposes NOTHING
        // still failed the proposal test. Keying only on `proposedSomething`
        // makes every correct refusal look broken.
        terminalReason = proposedSomething || answeredTheUser || noOfferIsTheAnswer
        // A question with results in hand owes an answer or the plain "couldn't": never the step limit.
        || skillLoaded === QUESTION_SKILL && lookedUp() ? 'settled' : forcedProposal ? 'no-proposal' : 'leg-cap';
        break;
      }
      const stateLine = (0, _stateLine.buildStateLine)({
        routeKind,
        resolvedPlaces: placeCandidates.length > 0 ? placeCandidates : null,
        similarFactCount,
        // A message that asks something is not the answer to the last question.
        answerPending: answerPending && answeringSkill === null,
        resolvedChoiceText: turn.resolvedChoice?.text ?? null,
        existingFacts,
        forcedProposal: forcingProposalNow,
        lastQuestion: answeringSkill === null ? lastQuestion : null,
        answeredYesTo: typedYesResume && plainAnswer === 'yes' ? lastQuestion : null,
        answeredNoTo: typedYesResume && plainAnswer === 'no' ? lastQuestion : null,
        pendingCards: pendingCardList,
        pendingCard: pendingCard && (skillLoaded !== null ? stagesCards() : cardIsNewest) ? {
          summary: pendingCard.summary,
          chooseOne: pendingCard.chooseOne,
          appliable: pendingCard.appliable,
          multiSelect: pendingCard.multiSelect
        } : null,
        cardThisTurn,
        finerArea: finerArea?.words ?? null,
        segmentScope: skillsLoaded.length + queuedSkills.length > 1 && routeKind ? {
          mine: routeKind,
          others: [...skillsLoaded, ...queuedSkills].filter(id => id !== skillLoaded).map(id => routeKindFromSkill(id) ?? id),
          questionPending: askingSkill !== null
        } : null
      });

      // SLIM CONTEXT: system prompt, the user's message, the known facts, this
      // turn's tool results, the state line. No prior chat history.
      const messages = [{
        role: 'user',
        content: `<state>${stateLine}</state>`
      }, {
        role: 'user',
        content: `<known_facts>\n${formatKnownFacts(state.persona.facts)}\n</known_facts>`
      },
      // WHERE THE CHAT WAS OPENED: the hint only on the route leg, hint
      // and context on skill legs. Verbatim: the driver escaped its fields.
      ...surfaceBlock(state.surfaceContext ?? null, skillLoaded !== null),
      // STORIES ALREADY FOLLOWED from cards in this chat (labels are model text).
      ...((state.followedInChat ?? []).length > 0 ? [{
        role: 'user',
        content: `user followed: ${(state.followedInChat ?? []).slice(0, 12).map(l => (0, _stateLine.escapeUntrusted)(l, 80)).join(', ')}`
      }] : []),
      // TODAY, on the follow leg (a scope never names an ended year or season) and on a fact leg
      // (an end day is written as a date), and on a question leg (what is still on).
      ...(skillLoaded === FOLLOW_STORY_SKILL || skillLoaded === QUESTION_SKILL || isFactSkill(skillLoaded) ? [{
        role: 'user',
        content: `Today: ${localDayOf((deps.now ?? Date.now)())}${skillLoaded === QUESTION_SKILL ? searchDateNote((deps.now ?? Date.now)()) : ''}`
      }] : []),
      // THE USER'S FILTERS, on legs that can stage a card only:
      // `retire_suppression` must name a real id, and nothing else needs them.
      ...(stagesCards() && (state.activeFilters ?? []).length > 0 ? [{
        role: 'user',
        content: `<filters>\n${(state.activeFilters ?? []).slice(0, 20).map(f => `- [${(0, _stateLine.escapeUntrusted)(f.id, 60)}] ${(0, _stateLine.escapeUntrusted)(f.pattern, 120)}`).join('\n')}\n</filters>`
      }] : []),
      // THE MESSAGE THE QUESTION WAS ABOUT, on a resumed turn only.
      //
      // A chip tap arrives as its own label and nothing else, so the resumed
      // skill sees "Bhopal, Madhya Pradesh, India, Asia" with no idea whose
      // Bhopal it is. Measured: `facts/family` resumed correctly and then
      // proposed "Lives in Bhopal" for the USER, because the word "parents"
      // only ever existed in the previous turn's message. Resuming the skill
      // without the subject moves the bug rather than fixing it.
      ...(resumedSkill && forcedBody === null && turn.lastUserMessage ? [{
        role: 'user',
        content: `They were answering this: ${(0, _stateLine.escapeUntrusted)(turn.lastUserMessage, 2000)}`
      }] : []),
      // THE RECENT CONVERSATION, on every leg. The block carries its own
      // rule: read it only when the message points back.
      ...(recentOn ? recentMessage : []),
      // THE ANTECEDENT, on any turn that answers a question. The loop sends no
      // history, and the trailing question alone is often a pronoun: "Would
      // you like to keep an eye on any particular thread of this?" reached the
      // model with no subject, "Yes follow it" was read as consent, and the
      // forced offer guessed Israel for a Ukraine answer.
      ...(!recentOn && !resumedSkill && lastQuestion !== null && turn.lastUserMessage ? [{
        role: 'user',
        content: 'Their previous message, which your question followed. Use it to read this one; ' + `never offer a fact from it that this message does not ask for: ${(0, _stateLine.escapeUntrusted)(turn.lastUserMessage, 500)}`
      }] : []),
      // THE EARLIER EXCHANGE, on `conversation/*` turns only. Slim context sends
      // no history, which is right for fact turns (a fact from an earlier
      // message must never leak into this one) and wrong for a follow-up: "In
      // one sentence, which institution proposed it?" reached the model with no
      // "it". What the reader can see is context, so a conversation turn gets
      // the one previous exchange, bounded, under the same no-facts guard.
      ...(!recentOn && !resumedSkill && lastQuestion === null && skillLoaded?.startsWith('conversation/') && turn.lastUserMessage ? [{
        role: 'user',
        content: 'Earlier in this chat, so a follow-up such as "it" or "that" can be read. Use it only to ' + 'understand the message below; never offer or save a fact from it that the message does ' + `not ask for. They said: ${(0, _stateLine.escapeUntrusted)(turn.lastUserMessage, 500)}` + (turn.lastReply ? ` You replied: ${(0, _stateLine.escapeUntrusted)(turn.lastReply, 900)}` : '')
      }] : []), ...(moreOptionsMode ? [] : [{
        role: 'user',
        content: (0, _stateLine.escapeUntrusted)(userMessage, 2000)
      }])];
      // LAST, so it is the final thing read before the model answers. Not
      // escaped: the harness wrote it, and it is the one message in the turn that
      // is not user or tool content.
      if (formatErrorNote !== null) {
        messages.push({
          role: 'user',
          content: formatErrorNote
        });
        formatErrorNote = null;
      }
      for (const tr of toolResultsThisTurn) {
        messages.push({
          role: 'tool',
          // explainMera's sections run 1.3 to 2.8KB each and up to three come
          // back; the next leg answers ONLY from them, so a cut is a wrong answer.
          content: `${tr.name}: ${(0, _stateLine.escapeUntrusted)(JSON.stringify(tr.result), tr.name === 'explainMera' ? 12000 : 4000)}`
        });
      }
      if (closingNote !== null) {
        messages.push({
          role: 'user',
          content: closingNote
        });
        closingNote = null;
      }
      // Once the reference text is in, every later leg of the turn is the answer.
      const answerLegNow = skillLoaded === 'conversation/about-mera' && explainedFrom(toolResultsThisTurn);
      if (answerLegNow) messages.push({
        role: 'user',
        content: aboutMeraAnswerNote(userMessage, state.persona.languageName)
      });
      const answerNow = skillLoaded === QUESTION_SKILL && lookedUp() && index >= maxLegsThisTurn + formatRetries - 1;
      if (skillLoaded === QUESTION_SKILL && toolResultsThisTurn.some(tr => tr.name === 'webSearch')) {
        messages.push({
          role: 'user',
          content: resultsDateNote((deps.now ?? Date.now)())
        });
      }
      if (answerNow) messages.push({
        role: 'user',
        content: ANSWER_NOW_NOTE
      });
      // The subject to ask about is the loop's, from Known Facts, never the model's pick.
      if (skillLoaded === 'conversation/profile-setup') messages.push({
        role: 'user',
        content: (0, _profileGap.profileSetupNote)(state.persona.facts)
      });
      if (answer) messages.push({
        role: 'user',
        content: ANSWERED_NOTE
      });else if (answeringSkill !== null && skillLoaded === answeringSkill) messages.push({
        role: 'user',
        content: ANSWER_ONLY_NOTE
      });
      if (moreOptionsNote !== null) messages.push({
        role: 'user',
        content: moreOptionsNote
      });
      const inputTokens = estimateTokens(systemPrompt) + messages.reduce((n, m) => n + estimateTokens(m.content), 0);
      const legTools = moreOptionsMode ? deps.tools.proposeTrack ? [_toolContracts.PROPOSE_TRACK_TOOL] : [] : followLegsLeft > 0 ? [_toolContracts.PROPOSE_TRACK_TOOL] : closingLegNow || answerLegNow || answerNow ? [] : (0, _toolContracts.toolsForLeg)({
        skillLoaded,
        forcingProposal: forcingProposalNow,
        wideRouteLeg: !enforceRoute,
        // One question per turn: a later segment never gets ask_choice once an
        // earlier one is waiting on the user.
        allowChoice: askingSkill === null,
        webSearch: typeof deps.tools.webSearch === 'function',
        explainMera: typeof deps.tools.explainMera === 'function',
        skillTools: skillLoaded === null ? null : (0, _skillLoader.skillTools)(skillLoaded),
        cards: cardsOffered,
        tracks: typeof deps.tools.proposeTrack === 'function',
        searchNews: typeof deps.tools.searchNews === 'function',
        readProfile: typeof deps.tools.readProfile === 'function',
        pendingCard: cardThisTurn === null && pendingCard ? {
          appliable: pendingCard.appliable
        } : null,
        cardOnRouteLeg: cardIsNewest && index === 0 && !resumedSkill
      });
      // A search runs only on a leg that declared it.
      const declared = new Set(legTools.map(t => t.function?.name));

      // THROWS PROPAGATE. The runner throws from its own callModel for run-ending
      // conditions (a 402 spend limit is the live one), and recording those as leg
      // data instead of letting them abort writes a file of empty rows that reads
      // as a model failure.
      // A SAVE ALL TAP's first leg is written by the loop: the offer of every
      // option, through the ordinary save path, so every guard still applies.
      const called = index === 0 && saveAllOptions !== null ? saveAllLeg(saveAllOptions) : await deps.callModel({
        // A RESUMED turn's first leg is a skill leg, not a route: it carries the
        // skill body, and counting it as a route leg made two arms that resumed the
        // same skill read as one arm (re-run, RUNNER BUG false positive).
        role: index === 0 && !resumedSkill ? 'route' : 'tool',
        model,
        systemPrompt,
        messages,
        // STRUCTURAL: once a skill is loaded, `load_skill` leaves the payload for
        // the rest of the turn. Measured across 312 corpus turns, every one of
        // the 16 capped turns was a repeated load_skill -- three in a row, or a
        // re-load at leg 3 after the other tools had already run. Withholding the
        // tool is stronger than answering it, because a tool the model cannot
        // see is one it cannot spend a leg on.
        tools: legTools,
        // More options was asked for by a tap: a card is the answer, and staging
        // it changes nothing until the user ticks and taps Follow.
        // The first follow leg stays on auto: the sentence beside the card is
        // written there, and a required call measured 0 of 19 with one.
        toolChoice: forcingProposalNow || moreOptionsMode || followLegsLeft === 1 ? 'required' : 'auto',
        // OFF unless the loaded skill says `thinking: true`, and always off on the
        // route leg: measured, thinking on returned empty content on 8 of 10
        // route probes at 8-10s against 0.8-1.0s and a valid answer every time.
        enableThinking: skillLoaded === null ? false : params.thinking === true || (0, _skillLoader.skillThinking)(skillLoaded),
        // ONLY THE ROUTE LEG STREAMS. It is the acknowledgement and is never
        // replaced; every later leg's text used to stream into the same bubble
        // and was then swapped for the final reply, so the text the user was
        // reading changed under them and the bubble jumped. The answer arrives
        // whole at the end of the turn, as its own bubble.
        onDelta: index === 0 && !resumedSkill ? params.onDelta : undefined,
        streamToUser: index === 0 && !resumedSkill
      });
      const result = (closingLegNow || answerLegNow || answerNow) && called.toolCalls.length > 0 ? {
        ...called,
        toolCalls: [],
        // A call on the answer leg means the prose beside it is the skill's
        // holding line (under 200 characters), not an answer: staging shipped
        // "I'll pull Mera's reference..." and an echo of the question that way.
        // A longer text beside the call is the answer and stays.
        content: (answerLegNow || answerNow) && called.content.trim().length < 200 ? '' : called.content
      } : called;
      const leg = {
        index,
        // A RESUMED turn's first leg is a skill leg, not a route: it carries the
        // skill body, and counting it as a route leg made two arms that resumed the
        // same skill read as one arm (re-run, RUNNER BUG false positive).
        role: index === 0 && !resumedSkill ? 'route' : 'tool',
        systemPrompt,
        messages,
        toolCalls: result.toolCalls,
        toolResults: [],
        rawOutput: called.content,
        result,
        inputTokens,
        ...(forcingProposalNow ? {
          forced: true
        } : {})
      };
      legs.push(leg);
      modelTexts.push(result.content, ...result.toolCalls.map(c => c.argumentsRaw));

      // A LEG CUT BY THE TOKEN CAP ends at its last whole sentence. `truncated`
      // was never read, and "...Would you prefer" shipped as a bubble's tail
      // A leg with no whole sentence counts as silent.
      const legText = result.truncated ? (0, _prose.endAtLastSentence)(result.content) : result.content;

      // Cleaned here too, not only at the end: the acknowledgement is the FIRST
      // thing on screen and is exactly where the measured dashes appeared.
      if (legText.trim()) {
        const cleaned = (0, _prose.cleanProse)(legText);
        if (index === 0 && !resumedSkill) {
          // The ACKNOWLEDGEMENT. Kept apart from the answer: it said the turn
          // began, and when every later leg was silent it used to ship as the
          // whole reply.
          acknowledgement = cleaned;
        } else if (skillLoaded === QUESTION_SKILL && cleaned.length < 200 && result.toolCalls.some(c => c.name === 'webSearch')) {
          // The skill's holding line, in any language: the answer comes on the next leg.
        } else {
          reply = cleaned;
          // AN ANSWER, as distinct from the acknowledgement. Narration of the
          // loop's own process is not one: "Let me check what you already
          // follow" made a turn that offered nothing look complete.
          if (skillLoaded !== null && !(0, _prose.narratesProcess)(cleaned)) answeredTheUser = true;
        }
      }

      // A leg that RESOLVED with a transport error is terminal: continuing would
      // let an offline device run four hedged legs for nothing.
      if (result.error) {
        terminalReason = 'transport-error';
        params.onLeg?.(leg);
        break;
      }
      let sawContinuationTool = false;
      /** This leg's whole forced offer was negative interests, all dropped. */
      let settleOnProse = false;
      let terminatedByChoice = false;
      /** A card was staged on this leg: like ask_choice, it ends the turn. */
      let terminatedByCard = false;
      /** This leg's offer was a card already waiting (see the save handler). */
      let pointedAtWaitingCard = false;
      for (let call of result.toolCalls) {
        let args = parseArgs(call.argumentsRaw);
        // A MALFORMED call is never executed and is never forcing: a truncated
        // load_skill that counted as forcing would burn the whole cap retrying.
        if (args === null) {
          leg.toolResults.push({
            name: call.name,
            result: {
              error: 'malformed arguments'
            }
          });
          continue;
        }
        const callKey = `${call.name}:${call.argumentsRaw}`;
        const isRepeat = continuationsSeen.has(callKey);

        // A SEARCH THE LEG DID NOT DECLARE IS ANSWERED, NEVER RUN.
        if ((call.name === 'webSearch' || call.name === 'searchNews') && typeof deps.tools[call.name] === 'function' && !declared.has(call.name)) {
          const onFollow = skillLoaded === FOLLOW_STORY_SKILL;
          const out = {
            error: onFollow ? 'No search on this step. Call proposeTrack now.' : 'No search on this step. Carry on from what the user said.',
            refused: true,
            ...(call.name === 'webSearch' ? {
              searched: false
            } : {})
          };
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (!isRepeat) {
            sawContinuationTool = true;
            continuationsSeen.add(callKey);
          }
          // On the follow skill the next leg is the card, forced: a leg that only
          // tried to search has no card, and a second try with a new query would
          // walk to the leg cap.
          if (onFollow && !moreOptionsMode && followLegsLeft === 0 && cardThisTurn === null && pendingCard === null && typeof deps.tools.proposeTrack === 'function') {
            followLegsLeft = 2;
            maxLegsThisTurn = Math.max(maxLegsThisTurn, nextLegIndex + 1 - formatRetries);
          }
          continue;
        }

        // THE ROUTE LEG ONLY ROUTES. A call it was not offered (an ask_choice
        // re-asking the last question was seen) ran and ended the turn as
        // malformed-choice with nothing on screen; refused, the leg is re-asked
        // for a route like any other leg that produced none.
        if (index === 0 && !resumedSkill && enforceRoute && call.name !== 'load_skill' && !declared.has(call.name)) {
          leg.toolResults.push({
            name: call.name,
            result: {
              error: 'Not on this step. Call load_skill.',
              refused: true
            }
          });
          continue;
        }
        // A PLAIN NO STAGES NOTHING: "no" to "replace your role?" came back as a
        // card adding the new role beside the old one.
        if (plainAnswer === 'no' && !turn.resolvedChoice && STAGING_TOOLS.has(call.name)) {
          leg.toolResults.push({
            name: call.name,
            result: {
              error: 'They said no. Offer nothing; say in one short line that nothing changes.',
              refused: true
            }
          });
          noOfferIsTheAnswer = true;
          continue;
        }
        if (call.name === 'load_skill') {
          let id = typeof args.id === 'string' ? args.id : '';
          // A STAY IS NEVER RESIDENCE. "I'm travelling to china next month" was
          // routed here even with the router's own line, then looked up as a home
          // town and saved as "Lives in Chinautla".
          if (id === 'facts/residence' && (0, _factNormalise.speaksOfStayNotMove)(userMessage) && loadSkillFn('facts/interest') !== null) {
            id = 'facts/interest';
          }
          // ALREADY ACTIVE: answer, but do not buy a leg. Re-loading the skill
          // the loop is already running is a no-op, and treating it as progress
          // is what let the loop spin to the cap.
          if (skillLoaded !== null) {
            // SEVERAL SUBJECTS (multi-subject arm only): a further load_skill on
            // the ROUTE leg queues its skill as the next segment. Anywhere else,
            // or on any other arm, it is a reroute, answered and not followed.
            if (multiSubject && index === 0 && id !== skillLoaded && !queuedSkills.includes(id) && skillsLoaded.length + queuedSkills.length < MAX_SEGMENTS && loadSkillFn(id) !== null && !(id.startsWith('conversation/') && skillLoaded.startsWith('facts/'))) {
              queuedSkills.push(id);
              const out = {
                id,
                queued: true
              };
              leg.toolResults.push({
                name: call.name,
                result: out
              });
              continue;
            }
            // Belt to the payload's braces: a model can still emit a call for a
            // tool that is no longer declared.
            rerouteAttempts++;
            const out = {
              id,
              alreadyLoaded: true,
              activeSkill: skillLoaded
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            continue;
          }
          const parts = Array.isArray(args.parts) ? args.parts : [];
          const asks = answeringSkillFor(parts);
          const tells = parts.includes('tells_about_them');
          const answersItself = id === QUESTION_SKILL || id === ABOUT_MERA_SKILL;
          const answering = answersItself ? id : asks;
          // The catch-all takes what a message says beside a question the router sent straight to its answer.
          const after = !answersItself ? id : tells ? 'facts/interest' : '';
          // A question typed over Mera's own is read as its answer now and then: nothing is forced out of it.
          offerMayBeEmpty = !tells || lastQuestion !== null;
          if (asks && answering && runsAfterAnswer(after) && loadSkillFn(after) !== null && loadSkillFn(answering) !== null) {
            answeringSkill = answering;
            queuedSkills.push(after);
            id = answering;
          }
          const body = loadSkillFn(id);
          if (body === null) {
            const out = {
              error: 'unknown skill id',
              availableSkills: deps.skillIds().filter(sid => !hiddenSkills.includes(sid))
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
          } else {
            skillLoaded = id;
            skillsLoaded.push(id);
            routeKind = routeKindFromSkill(id);
            // The loaded body becomes the NEXT leg's system prompt. It is not a
            // tool result the model reads back: each leg is assembled from
            // scratch, so "which skill is loaded" is simply which prompt we build.
            systemPrompt = skillPrompt(body, skillLoaded ?? '');
            const out = {
              id,
              loaded: true
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
          }
          if (!isRepeat) {
            sawContinuationTool = true;
            continuationsSeen.add(callKey);
          }
          continue;
        }
        if (call.name === 'find_similar_facts') {
          const kind = typeof args.kind === 'string' ? args.kind : undefined;
          const out = await deps.tools.findSimilarFacts({
            kind
          });
          similarFactCount = out.candidates.length;
          existingFacts = out.candidates.map(c => ({
            factId: c.factId,
            statement: c.statement
          }));
          for (const c of out.candidates) {
            existingStatements.add((0, _prose.comparableStatement)(c.statement));
          }
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (!isRepeat) {
            sawContinuationTool = true;
            continuationsSeen.add(callKey);
          }
          continue;
        }
        if (call.name === 'read_profile' && deps.tools.readProfile) {
          const out = await deps.tools.readProfile();
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (!isRepeat) {
            sawContinuationTool = true;
            continuationsSeen.add(callKey);
          }
          continue;
        }
        if (call.name === 'lookup_place') {
          const query = typeof args.query === 'string' ? args.query : '';
          const countryHint = typeof args.countryHint === 'string' ? args.countryHint : undefined;
          const out = await deps.tools.lookupPlace({
            query,
            countryHint
          });
          placeCandidates = out.status === 'resolved' ? out.places : [];
          lastLookupStatus = out.status;
          if (out.status === 'no_match') sawNoMatch = true;
          if (out.status === 'resolved' && out.places.length === 1 && out.unmatched && out.unmatched.trim()) {
            finerArea = {
              words: out.unmatched.trim(),
              place: out.places[0]
            };
          }
          if (out.status === 'resolved' && out.places.length === 1) resolvedPlacesThisTurn.push(out.places[0]);
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (!isRepeat) {
            sawContinuationTool = true;
            continuationsSeen.add(callKey);
          }
          continue;
        }
        if (call.name === 'webSearch') {
          // The device searches. No port method means the setting is off.
          const queries = Array.isArray(args.queries) ? args.queries.filter(q => typeof q === 'string' && q.trim().length > 0).slice(0, 4) : [];
          subjectsThisTurn.push(...queries);
          const out = deps.tools.webSearch ? queries.length > 0 ? await deps.tools.webSearch({
            queries
          }) : {
            error: 'queries must be a non-empty array of strings',
            searched: false
          } : {
            error: 'web search is not available',
            searched: false
          };
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (!isRepeat) {
            sawContinuationTool = true;
            continuationsSeen.add(callKey);
          }
          continue;
        }
        if (call.name === 'searchNews') {
          // Mera's own index, from the device.
          const query = typeof args.query === 'string' ? args.query.trim().slice(0, 200) : '';
          if (query) subjectsThisTurn.push(query);
          const out = deps.tools.searchNews ? query ? await deps.tools.searchNews({
            query
          }) : {
            error: 'query must be a non-empty string'
          } : {
            error: 'searchNews is not available'
          };
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (!isRepeat) {
            sawContinuationTool = true;
            continuationsSeen.add(callKey);
          }
          continue;
        }
        if (call.name === 'explainMera') {
          // Mera's own reference text. No port method means it was not declared,
          // so a call is answered, never run.
          const topics = Array.isArray(args.topics) ? args.topics.filter(t => typeof t === 'string' && t.trim().length > 0).slice(0, 3) : [];
          subjectsThisTurn.push(...topics);
          const out = deps.tools.explainMera ? topics.length > 0 ? await deps.tools.explainMera({
            topics
          }) : {
            error: 'topics must be a non-empty array of topic ids'
          } : {
            error: 'explainMera is not available'
          };
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (!isRepeat) {
            sawContinuationTool = true;
            continuationsSeen.add(callKey);
          }
          continue;
        }

        // DISTINCT FACTS ARE NEVER A PICK-ONE (owner rule). Measured on the
        // Android dev build: "Which fact should I offer to save?" over "You are
        // an expat" / "You are from India" / "You live in New West, Amsterdam".
        // The question becomes the offer of all of them, through the ordinary
        // save path, and the prose that asked it is dropped.
        if (call.name === 'ask_choice' && skillLoaded !== null && skillLoaded.startsWith('facts/') && (0, _factPick.isFactPickChoice)(args.options, placeCandidates)) {
          const entries = args.options.map(o => ({
            statement: (0, _factPick.factPickStatement)(o)
          }));
          call = {
            ...call,
            name: 'saveExtractedFacts',
            argumentsRaw: JSON.stringify({
              extracted_user_information: entries
            })
          };
          args = {
            extracted_user_information: entries
          };
          if (result.content.trim() && !(index === 0 && !resumedSkill)) reply = '';
        }
        if (call.name === 'ask_choice' && cardThisTurn === 'staged') {
          // The card already asks; one question per turn.
          const out = {
            error: 'A card is already on screen. Ask nothing more.'
          };
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          continue;
        }
        if (call.name === 'ask_choice' && deleteCardOffered) {
          // The delete card already asks; a chip question would ask twice.
          const out = {
            error: 'The removal card already asks the user. Ask nothing more.'
          };
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          continue;
        }
        if (call.name === 'ask_choice') {
          const question = typeof args.question === 'string' ? args.question : '';
          // Recorded BEFORE any refusal below: a refused question still reached
          // the model's prose, so a loop offer for the same home would put a card
          // under a question about it.
          if (skillLoaded === 'facts/residence' || skillLoaded === 'facts/origin') askedAboutHome = true;
          // A PLACE THAT RESOLVED TO ONE MATCH IS NOT A QUESTION (owner ruling:
          // the card is the consent for a replacement). Measured on staging,
          // "Berlin" resolved to one place and the model still asked "Berlin
          // replaces your Amsterdam fact?", ending the turn with no card. On a
          // home or origin turn that question is refused and the leg continues,
          // as is any question after the home card is already offered ("Should
          // I replace your Amsterdam address?", measured the same way).
          // After a TAPPED place, a BACKGROUND question is refused too: the NSW tap resumed facts/residence, the model asked "Are you an
          // expat in Australia, or originally from there?", and the turn ended
          // with no card. Expat status is added by the loop (addExpatStatus) and
          // origin is only offered when said, so the question buys nothing. A
          // question that narrows the tapped place ("Which part?") still asks.
          const askedText = [question, ...(Array.isArray(args?.options) ? args.options : [])].filter(x => typeof x === 'string').join(' ');
          const backgroundQuestion = /\b(?:expat|originally|born|grew up|from there|where (?:are|were) you from)\b/i.test(askedText);
          if ((skillLoaded === 'facts/residence' || skillLoaded === 'facts/origin') && (lastLookupStatus === 'resolved' && placeCandidates.length === 1 || homeOfferedThisTurn || resumedSkill && tappedPlace !== null && backgroundQuestion)) {
            const out = {
              error: 'Only an ambiguous place is asked here. Offer the facts now with saveExtractedFacts; ' + 'the card asks the user about any replacement.'
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            sawContinuationTool = true;
            continue;
          }
          // A PLACE IS ASKED AT MOST ONCE PER FACT. Measured on device: "I live in
          // Manhattan, New York" asked "Which New York do you mean?" three times with
          // different options, because each answer resumed the skill, looked up again
          // and asked again. After one answer or one skip the model saves.
          // A question that narrows the answer ("Which part?") binds to no candidate and still asks.
          if ((skillLoaded === 'facts/residence' || skillLoaded === 'facts/origin') && (resumedSkill || choiceWasWaiting) && Array.isArray(args.options) && (0, _choiceBinding.bindChoicePayloads)(args.options, placeCandidates).some(o => o.payload !== null)) {
            const out = {
              error: 'The user already answered or skipped this place question. Offer the fact now with saveExtractedFacts, in their own words.'
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            sawContinuationTool = true;
            continue;
          }
          // NO PLACE QUESTION BEFORE A LOOKUP on a residence turn (owner ruling;
          // residence.md already says so). Measured on staging: "Where exactly
          // in Berlin do you live?" with nothing looked up ended the turn with
          // no card. A tapped place carried into a resumed turn counts as looked up.
          if (skillLoaded === 'facts/residence' && lastLookupStatus === null && placeCandidates.length === 0) {
            const out = {
              error: 'Look the place up with lookup_place first. Ask only if it is ambiguous or not found.'
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            sawContinuationTool = true;
            continue;
          }
          // TWO QUESTIONS AT MOST PER FACT (owner rule). Each answer resumes the
          // skill; after two the fact is offered with what they answered.
          if (isFactSkill(skillLoaded) && (resumedSkill || choiceWasWaiting) && (turn.detailAsks ?? 0) >= 2) {
            const out = {
              error: 'You already asked twice. Offer the fact now with saveExtractedFacts, with their answers written into the statement.'
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            sawContinuationTool = true;
            continue;
          }
          // Four or more chips: the first three, rather than a turn that ends
          // malformed with no question on screen (staging: "I like to read about").
          if (Array.isArray(args.options) && args.options.length > _toolContracts.MAX_CHOICE_OPTIONS) args.options = args.options.slice(0, _toolContracts.MAX_CHOICE_OPTIONS);
          if (!(0, _toolContracts.validateChoiceOptions)(args.options) || !question) {
            // A COUNTED terminal state, never a settled prose question: letting
            // this fall through to the settled branch ends the turn as a question
            // with no chips, which is the two-questions failure the loop forbids.
            const out = {
              error: 'options must be 2 or 3'
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            terminatedByChoice = true;
            terminalReason = 'malformed-choice';
            // NOT `break`: see below.
            continue;
          }
          if (terminatedByChoice) {
            // One question per turn. A second ask_choice in the same leg is
            // answered with an error rather than overwriting the first.
            leg.toolResults.push({
              name: call.name,
              result: {
                error: 'one question per turn'
              }
            });
            continue;
          }
          // THE SKILL ASKS ABOUT A TRIP IT HAS NOT OFFERED: the trip is stored first, in the reader's own words, so
          // leaving now loses nothing. Its answer rewords that fact.
          const told = isFactSkill(skillLoaded) && ownTrip !== null && openTrip === null && heldTrip === null && tripToAskHow === null ? (0, _trip.tripFromWords)(ownTrip.words) : null;
          const target = told ? await storeTarget(told, true) : null;
          if (told && routeKind && deps.skillIds().includes(`topics/${routeKind}`)) told.topic_skill_id = `topics/${routeKind}`;
          if (told && target && unclearWhen !== null) {
            // One question a turn, and when it is comes first.
            leg.toolResults.push({
              name: call.name,
              result: {
                error: 'The app asks when the trip is. Write nothing.'
              }
            });
            const when = (0, _trip.whenOf)(String(told.statement));
            heldTrip = when ? {
              ...told,
              statement: String(told.statement).replace(`, ${when}`, '')
            } : told;
            continue;
          }
          const storedFirst = told !== null && target !== null && (await store(told, (0, _trip.travelModeOf)(userMessage), target.tripId));
          proposedSomething = true;
          if (isFactSkill(skillLoaded)) {
            turn.detailAsks = (resumedSkill || choiceWasWaiting ? turn.detailAsks ?? 0 : 0) + 1;
            factSkillAsked = true;
          }
          const chips = (0, _choiceBinding.expandChoiceLabels)((0, _choiceBinding.bindChoicePayloads)(args.options, placeCandidates));
          turn.pendingChoice = {
            question,
            options: chips
          };
          turn.choiceTurn = turn.turnNumber;
          // The THREAD draws its chips from this call's arguments and sends the
          // tapped text back, so it carries the same texts as pendingChoice.
          const shownOptions = chips.map(c => c.text);
          const modelOptions = args?.options ?? [];
          if (storedFirst || shownOptions.some((t, i) => t !== modelOptions[i])) {
            // With no "Save as I wrote it", the free answer is asked for by name.
            args = {
              ...(args ?? {}),
              options: shownOptions,
              ...(storedFirst ? {
                somethingElse: true
              } : {})
            };
            const at = leg.toolCalls.indexOf(call);
            call = {
              ...call,
              argumentsRaw: JSON.stringify(args)
            };
            if (at >= 0) leg.toolCalls[at] = call;
          }
          leg.toolResults.push({
            name: call.name,
            result: isFactSkill(skillLoaded) && !storedFirst ? {
              awaiting: 'user',
              saveAsWritten: saveAsWrittenEntry()
            } : {
              awaiting: 'user'
            }
          });
          terminatedByChoice = true;
          // ENDS THE TURN, BUT NOT THE LEG. This used to `break` out of the
          // tool-call loop, so any saveExtractedFacts the model placed after the
          // question in the same leg was never executed: "I'm 34, a product
          // manager in Berlin, from Bangalore" asked which Berlin and dropped
          // the job and the age. The rest of the leg still runs; the turn ends
          // after it.
          continue;
        }
        if (call.name === 'saveExtractedFacts') {
          args = {
            ...args,
            extracted_user_information: factListOf(args.extracted_user_information)
          };
          // THREE FACTS, NEVER ONE (owner decision): a combined
          // origin-and-home entry is expanded into origin, expat status and
          // residence before anything else looks at it, and every entry of
          // those three kinds gets its EXACT key, since the model shortens keys.
          const list = (Array.isArray(args.extracted_user_information) ? args.extracted_user_information : []).map(_factNormalise.asThirdPersonFact).flatMap(e => (0, _factNormalise.expandCombinedEntry)(e, placeCandidates)).map(_factNormalise.withExactKey);
          // AN EXPLICIT EMPTY SAVE ON A SEE-LESS REQUEST, OR BESIDE A WAITING
          // CARD, IS THE SKILL'S ANSWER: facts/interest offers nothing for "I
          // stopped following X", and beside a waiting Artemis card a forced leg
          // after "follow this" staged "Follows the Artemis program".
          // Anywhere else it is often a placeholder (measured: "I'm originally
          // from India and I live in Berlin now" saved [] and wrote nothing), so
          // the forced leg still rescues it.
          // Beside a card, only a message that says nothing new or points back
          // makes it final: on device every untapped card waits, and a genuine
          // new fact beside an unrelated one still needs the rescue.
          if (!forcingProposalNow && (seeLess || pendingCardList.length > 0 && (onlyAcknowledges || (0, _prose.isPlainYes)(userMessage) || (0, _backReference.pointsBack)(userMessage))) && Array.isArray(args.extracted_user_information) && args.extracted_user_information.length === 0) {
            noOfferIsTheAnswer = true;
          }
          // A HOME THE MODEL DID NOT LOOK UP is looked up by the loop, once:
          // an unresolved "Nieuw-West, Amsterdam" has no country, so it can
          // anchor nothing and carries no expat status. Only when the country is
          // needed (an origin offered this turn, or an expat status on file that
          // a border move updates), and only a single match is used; anything
          // else is left as the model wrote it.
          const needsCountry = list.some(e => e.questionnaire_attribute === _combinedFact.ORIGIN_KEY) || state.persona.facts.some(f => f.attribute === _combinedFact.EXPAT_KEY || (0, _combinedFact.isExpatStatement)(f.statement));
          for (const e of needsCountry ? list : []) {
            if (!(0, _factNormalise.isHomeEntry)(e) || (0, _combinedFact.countryOf)(String(e.statement), placeCandidates) !== null) continue;
            const where = String(e.statement).replace(/^lives\s+in\s+/i, '').trim();
            if (where.length < 2) continue;
            const found = await deps.tools.lookupPlace({
              query: where
            });
            if (found.status === 'resolved' && found.places.length === 1) {
              placeCandidates = found.places;
              e.statement = (0, _factNormalise.chainStatement)(where, found.places[0]);
            }
          }
          // A RESOLVED HOME THE MODEL LEFT OUT (owner ruling): a lookup on this
          // turn resolved one place the user named, and the list has no home,
          // so the loop offers it as a card (never a silent save). Never a place
          // in the origin's own country: "I grew up in Delhi" is not a home.
          const onlyPlace = lastLookupStatus === 'resolved' && placeCandidates.length === 1 ? placeCandidates[0] : null;
          if (onlyPlace && (skillLoaded === 'facts/residence' || skillLoaded === 'facts/origin') && !homeOfferedThisTurn && !askedAboutHome && aboutOwnHome && !list.some(e => (0, _factNormalise.isHomeEntry)(e)) && userNamed(onlyPlace)) {
            const originEntry = list.find(e => e.questionnaire_attribute === _combinedFact.ORIGIN_KEY);
            const originFact = state.persona.facts.find(f => f.attribute === _combinedFact.ORIGIN_KEY || (0, _combinedFact.isOriginStatement)(f.statement));
            const from = (0, _combinedFact.originCountry)(String(originEntry?.statement ?? originFact?.statement ?? ''));
            if (!(0, _combinedFact.sameCountry)(onlyPlace.countryName, from)) {
              list.push({
                statement: (0, _factNormalise.chainStatement)(districtFor(onlyPlace), onlyPlace),
                questionnaire_attribute: _combinedFact.CANONICAL_LOCATION_KEY
              });
            }
          }
          // AN EXPAT ORIGIN BRINGS ITS STATUS: "From India" plus "Expat in
          // <country>" when the current home's country is known and differs.
          (0, _factNormalise.addExpatStatus)(list, state.persona.facts, placeCandidates);
          // A BARE "Expat." says nothing an expat status does not: dropped when
          // one is offered or on file, kept when it is the only expat card.
          const hasExpatStatus = list.some(e => e.questionnaire_attribute === _combinedFact.EXPAT_KEY) || state.persona.facts.some(f => f.attribute === _combinedFact.EXPAT_KEY || (0, _combinedFact.isExpatStatement)(f.statement));
          for (let i = list.length - 1; hasExpatStatus && i >= 0; i--) {
            if (/^expat\.?$/i.test(String(list[i].statement ?? '').trim())) list.splice(i, 1);
          }
          // THE LIST THE APP ACTUALLY READS. `handleSaveExtractedFacts` builds
          // the cards from `extracted_user_information`, not from `proposals`,
          // so a decision made only on the parallel array is a decision the user
          // never sees. Both the duplicate drop and the refused replace below
          // have to land HERE or they are cosmetic. Same failure shape as
          // `runAgentTurn` having no callers and `legCapped` being hardcoded.
          const sanitised = [];
          /** Offers dropped because that card is still waiting on screen. */
          const alreadyWaiting = [];
          let droppedNegativeOffer = false;
          // ONE CURRENT HOME PER TURN. The model offered "Lives in Porto,
          // Portugal, EU" and "Lives in Porto, Porto, Portugal, EU" as two
          // Replace cards on device. Within a call the richest chain
          // is kept; a home offered on a later leg is dropped.
          const homes = list.filter(e => (0, _factNormalise.isHomeEntry)(e));
          const bestHome = homes.length > 1 ? homes.reduce((a, b) => (0, _factNormalise.placeRungs)(String(b.statement)) > (0, _factNormalise.placeRungs)(String(a.statement)) ? b : a) : null;
          for (const entry of list) {
            if ((0, _factNormalise.isHomeEntry)(entry)) {
              if (homeOfferedThisTurn || bestHome !== null && entry !== bestHome) {
                reProposals++;
                continue;
              }
            }
            const rawStatement = typeof entry.statement === 'string' ? entry.statement.trim() : '';
            // "Lives in Porto, Porto, Portugal, EU" (city and region share a
            // name) reads as a stutter on the card. Then the chain is
            // checked against what the lookup returned: an invented rung goes
            // and the user's own term for an alias match comes first.
            // The reader's own words, not the chip tap that answered a question about them.
            const wording = resumedSkill && turn.lastUserMessage ? turn.lastUserMessage : userMessage;
            const knownPlaces = [...placeCandidates, ...resolvedPlacesThisTurn];
            const guarded = (0, _fuzzyPlace.guardPlaceRungs)((0, _factNormalise.isHomeEntry)(entry) ? (0, _factNormalise.withHomeVerb)((0, _factNormalise.collapseRepeatedRungs)(rawStatement), knownPlaces) : rawStatement, knownPlaces, wording, (0, _combinedFact.isOriginStatement)(rawStatement) || entry.questionnaire_attribute === _combinedFact.ORIGIN_KEY);
            // A home's first rung in the hyphenated spelling this turn used
            // elsewhere.
            const statement = (0, _factNormalise.isHomeEntry)(entry) ? guarded.replace(/^(lives in )([^,(]+)/i, (_m, lead, rung) => `${lead}${(0, _fuzzyPlace.hyphenatedSpelling)(rung.trim(), modelTexts)}`)
            // A trip gets its dates below.
            : (0, _trip.isTripEntry)(entry) || (0, _trip.isDepartureStatement)(guarded) ? guarded : (0, _writtenDates.withReaderDates)(guarded, entry.ends_at, wording);
            if (!statement) continue;
            // A HOME KEY ON WHAT IS NOT A HOME. "Commutes to Haarlem" and "Rents an
            // apartment" came back under the home key, and the key alone made
            // them a move that replaced the home on file. A place they go to
            // stays a place (secondary location); anything else is general.
            if ((0, _factNormalise.isHomeEntry)(entry) && !(0, _factNormalise.statesHome)(statement) && !(0, _factSubject.isRelationalStatement)(statement)) {
              const lower = statement.toLowerCase();
              const namesPlace = [...placeCandidates, ...resolvedPlacesThisTurn].some(p => !!p.locality && lower.includes(p.locality.toLowerCase()));
              entry.questionnaire_attribute = namesPlace ? _combinedFact.SECONDARY_LOCATION_KEY : _combinedFact.GENERAL_INTEREST_KEY;
            }
            // A FORCED OFFER NAMES SOMETHING THAT WAS SAID. `tool_choice:
            // 'required'` makes the model produce a fact even when it has none,
            // and with no subject in view it invents one: after "Which one are
            // you following?" the forced leg offered "Follows the current
            // geopolitical conflict in the region of Israel" for a Ukraine
            // answer. Precision first: ONE shared subject word with
            // anything the user or Mera said this exchange keeps the entry.
            // Facts are written in English, so overlap with a message in another
            // language is always empty and says nothing: Dutch "Ik ben gek op
            // wielrennen" lost "Follows cycling" this way. There the check narrows to
            // the leak it guards against, a subject from the turn before. A word or
            // two answering a question names nothing in any language, so that keeps
            // the whole rule: a yes must never buy an invented subject.
            // shortcut: the app language stands in for the message's, so Dutch typed
            // in an English app keeps the old drop; upgrade with a language detector.
            const overlapCanTell = plainAnswer !== null || lastQuestion !== null && userMessage.trim().split(/\s+/).length <= 2 || /\p{Script=Latin}/u.test(userMessage) && (state.persona.languageName ?? 'English') === 'English';
            if (groundForcedOffer && forcingProposalNow && !namesSomethingSaid(statement, groundingText()) && (overlapCanTell || (0, _topicSimilarity.namesFact)(statement, turn.lastSubjects.join(' ')))) continue;
            // A NEGATIVE INTEREST IS NEVER OFFERED on a see-less turn, forced
            // or not ("Does not want The Hindu included in news updates" after
            // "Mute The Hindu"): stop, less, mute and hide are a filter, not a
            // fact (owner ruling), so ANY negative or reduced interest goes,
            // interest word or not ("Not a fan of cricket"). Elsewhere only a
            // forced leg's is dropped, by the narrow predicate ("Avoids gluten"
            // is a fact), and "Not interested in X" stays: the user said it.
            if (seeLess ? (0, _factSubject.isSeeLessOffer)(statement) : forcingProposalNow && (0, _factSubject.isNegativeInterest)(statement) && !(0, _factSubject.isNotInterested)(statement)) {
              droppedNegativeOffer = true;
              continue;
            }
            // A RE-PROPOSAL. find_similar_facts showed the model this exact
            // statement as something already on file; offering it back is a
            // duplicate card, and on device it read as a "confirmation" of a
            // fact the user had already replaced.
            if (existingStatements.has((0, _prose.comparableStatement)(statement))) {
              reProposals++;
              continue;
            }
            // THE HOME ON FILE, WRITTEN AGAIN: "Add where I live" beside the same
            // city offered a replace card of it with ", EU" added or a region
            // respelled. Already on file is the answer.
            if ((0, _factNormalise.isHomeEntry)(entry) && state.persona.facts.some(f => (0, _factNormalise.isHomeFact)(f) && (0, _factNormalise.sameHome)(statement, f.statement))) {
              reProposals++;
              noOfferIsTheAnswer = true;
              continue;
            }
            // "I commute to Haarlem" came back as "Lives in Haarlem" (replaces
            // home) even with the commute line in the skill: the message said no home.
            if ((0, _factNormalise.isHomeEntry)(entry) && (0, _factNormalise.statesHome)(statement) && (0, _factNormalise.speaksOfCommuteNotHome)(userMessage)) {
              refusedReplaces++;
              continue;
            }
            const place = (0, _choiceBinding.reconcilePlaceChain)(entry.placeChain ?? null, placeCandidates, userMessage);
            // THE SAME CARD TWICE. `existingStatements` only holds facts already
            // ON FILE, so a model that proposes one statement on two legs — or
            // twice in one call — got two identical cards, both blocking the
            // composer. Measured from TestFlight: two "Which one did you mean?"
            // cards offering the same two readings of the same Bhopal fact.
            // A rewording of a card still waiting counts as that card.
            const waiting = waitingCards.get(statement.toLowerCase()) ?? ((0, _factNormalise.isHomeEntry)(entry) ? undefined : waitingTwinOf(statement));
            if (proposedStatements.has(statement.toLowerCase()) || waiting !== undefined) {
              if (waiting !== undefined && !alreadyWaiting.includes(waiting)) alreadyWaiting.push(waiting);
              reProposals++;
              continue;
            }
            proposedStatements.add(statement.toLowerCase());
            // `replaces` requires a CONFIRMED choice, never merely that a question
            // was asked: those are different facts, and treating one as the other
            // destroys a fact on a turn nobody consented to.
            const wantsReplace = typeof entry.replaces === 'string' ? entry.replaces : null;
            const replaceTarget = wantsReplace ? state.persona.facts.find(f => f.id === wantsReplace) : undefined;
            const entryAttribute = typeof entry.questionnaire_attribute === 'string' ? entry.questionnaire_attribute : null;
            // THE CARD IS THE CONSENT for a same-key replace (owner ruling).
            // A replacement card names the fact and the topics it removes
            // and needs its own tap, so asking first through ask_choice made a
            // move take two confirmations for one decision. The chip is still
            // required for anything ELSE: a replace across keys is a judgement
            // the user has to make before the card, not on it.
            // A MULTI-VALUED INTEREST KEY is not consent on its own: a person holds
            // many facts under `topics`, and "No longer follows cricket news" was
            // offered as a replace of "Follows the war in Ukraine" on the key
            // alone. There the new fact must name the old one's subject, its interest verb aside.
            const sameKey = !!replaceTarget && (0, _factSubject.sameAttributeKey)(entryAttribute, replaceTarget.attribute) && (!(0, _factSubject.isInterestKey)(entryAttribute) || (0, _topicSimilarity.namesFact)((0, _factSubject.interestSubject)(statement), (0, _factSubject.interestSubject)(replaceTarget.statement)));
            let replaces = wantsReplace && (turn.resolvedChoice || sameKey) ? wantsReplace : null;
            // THE OLD COMBINED FACT GOES WITH ITS OWN ORIGIN HALF. An origin element
            // offered while a combined origin-and-home fact is on file replaces it
            // the split and the skill's own offer are then ONE card, not
            // two cards saying "Expat from India".
            if (replaces === null && entryAttribute === _combinedFact.ORIGIN_KEY && combinedFactOnFile) {
              replaces = combinedFactOnFile.id;
            }
            // A HOME FACT IS ONLY REPLACED BY A HOME FACT. Demoted, never dropped.
            if (replaces !== null && replaceTarget && !(0, _factSubject.mayReplaceKey)(entryAttribute, replaceTarget.attribute)) {
              refusedReplaces++;
              replaces = null;
            }
            // SUBJECT AGREEMENT. A replace is a destroy, and the confirmed-choice
            // guard above does not speak to WHOSE fact is being destroyed: the
            // user confirming which Porto Santo they meant is not consent to
            // delete their own home. Demoted to a plain new proposal rather than
            // dropped, so the fact still reaches them.
            if (replaces !== null) {
              const target = state.persona.facts.find(f => f.id === replaces);
              if (target && !(0, _factSubject.mayReplace)(statement, target.statement)) {
                refusedReplaces++;
                replaces = null;
              }
            }
            // A MOVE REPLACES THE CURRENT HOME, found by the loop rather than
            // left to the model. On device "I moved to Porto" beside "Lives in
            // Berlin..." came back as a plain Add ("I did not find any existing
            // residence fact"), which would leave two current homes. A new home
            // with no target takes the one home on file: under any home key,
            // short or canonical, or a residence statement with no key at all,
            // and never a relative's.
            // ONLY A HOME REPLACES A HOME: a commute or a tenancy the model
            // aimed at the home on file is offered beside it instead.
            if (replaces !== null && !(0, _factNormalise.statesHome)(statement)) {
              const target = state.persona.facts.find(f => f.id === replaces);
              if (target && (0, _factNormalise.isHomeFact)(target)) {
                refusedReplaces++;
                replaces = null;
              }
            }
            if (replaces === null && (0, _factNormalise.isHomeEntry)(entry) && (0, _factNormalise.statesHome)(statement)) {
              const home = (0, _factNormalise.currentHomeFact)(state.persona.facts, statement);
              if (home) replaces = home.id;
            }
            // A NEAR-IDENTICAL FACT ON FILE IS THE TARGET:
            // "Now building an AI news app" beside "Building an AI news app" came
            // back as a plain Add, two copies of one fact. The card still offers
            // Keep both, so a wrong target costs nothing.
            if (replaces === null && !(0, _factNormalise.isHomeEntry)(entry)) {
              const twin = state.persona.facts.find(f => !(0, _factSubject.isLocationKey)(f.attribute) && ((0, _topicSimilarity.contentJaccard)(statement, f.statement) >= NEAR_TWIN_JACCARD || (0, _topicSimilarity.isSubsetTopic)(f.statement, statement) || (0, _topicSimilarity.isSubsetTopic)(statement, f.statement)) && (0, _factSubject.mayReplace)(statement, f.statement));
              if (twin) replaces = twin.id;
            }
            if (replaces !== null && replaceTargetsThisTurn.has(replaces)) {
              // ONE CARD PER OLD FACT (owner). In the same call the readings
              // join the first card as alternatives; a later leg's is dropped,
              // since its card is already on screen.
              const into = sanitised.find(e => e.replaces === replaces);
              if (into) {
                const seen = new Set([(0, _prose.comparableStatement)(String(into.statement))]);
                const merged = [];
                for (const alt of [...(Array.isArray(into.alternatives) ? into.alternatives : []), statement, ...(Array.isArray(entry.alternatives) ? entry.alternatives : [])]) {
                  if (typeof alt !== 'string' || !alt.trim()) continue;
                  const key = (0, _prose.comparableStatement)(alt);
                  if (seen.has(key)) continue;
                  seen.add(key);
                  merged.push(alt.trim());
                }
                into.alternatives = merged.slice(0, 3);
              }
              reProposals++;
              continue;
            }
            if (replaces !== null) replaceTargetsThisTurn.add(replaces);
            // AN UNVERIFIED PLACE NEVER REPLACES A VERIFIED HOME:
            // "I live in Zzqq" found nothing, and the card offered to
            // replace "Lives in Berlin" with it. Held back; the chip offers the
            // user's own words, which never replace anything.
            const nothingFound = (sawNoMatch || lastLookupStatus === 'unavailable') && resolvedPlacesThisTurn.length === 0 && placeCandidates.length === 0;
            if ((0, _factNormalise.isHomeEntry)(entry) && replaces !== null && nothingFound) {
              heldBackUnverifiedHome = true;
              reProposals++;
              continue;
            }
            if ((0, _factNormalise.isHomeEntry)(entry)) homeOfferedThisTurn = true;
            proposals.push({
              statement,
              kind: routeKind,
              place,
              replaces
            });
            offeredThisTurn.push(statement.toLowerCase());
            // Carry the entry through with the loop's verdict on `replaces`
            // applied, and nothing else touched: `alternatives` and
            // `questionnaire_attribute` are the card's own and are not this
            // loop's to rewrite.
            // THE ROUTE THE TURN ALREADY CHOSE, handed to topic generation.
            // Without it `startTopicGeneration` finds no `skillId`, every fact
            // falls to the shipped one-size prompt, and all six `topics/*`
            // skills are dead code in the app -- authored, unit-tested, and
            // never once run on a user's phone.
            // Checked against the real id list, never assumed from the route.
            // `conversation/correction` also saves facts, and its route kind is
            // "correction", for which there is no topics leaf: stamping
            // `topics/correction` would hand the job a skill that cannot load
            // and turn every correction into a failed topic run.
            const candidateSkill = routeKind ? `topics/${routeKind}` : null;
            const topicSkill = candidateSkill && deps.skillIds().includes(candidateSkill) ? candidateSkill : undefined;
            sanitised.push({
              ...entry,
              statement,
              replaces: replaces === null ? undefined : replaces,
              ...(topicSkill ? {
                topic_skill_id: topicSkill
              } : {})
            });
          }
          // A MOVE ACROSS A BORDER also moves the expat status: the residence
          // card is joined by one updating "Expat in <country>", replacing the
          // expat fact on file. Never offered for the country the user is from.
          for (const e of [...sanitised]) {
            const target = typeof e.replaces === 'string' ? state.persona.facts.find(f => f.id === e.replaces) : undefined;
            if (!(0, _factNormalise.isHomeEntry)(e) || !target) continue;
            const newCountry = (0, _combinedFact.countryOf)(String(e.statement), placeCandidates);
            const oldCountry = (0, _combinedFact.countryOf)(target.statement);
            if (!newCountry || !oldCountry || (0, _combinedFact.sameCountry)(newCountry, oldCountry)) continue;
            const expatFact = state.persona.facts.find(f => f.attribute === _combinedFact.EXPAT_KEY || (0, _combinedFact.isExpatStatement)(f.statement));
            const originFact = state.persona.facts.find(f => f.attribute === _combinedFact.ORIGIN_KEY || (0, _combinedFact.isOriginStatement)(f.statement));
            if (!expatFact) continue;
            if (originFact && (0, _combinedFact.sameCountry)(newCountry, (0, _combinedFact.originCountry)(originFact.statement))) continue;
            if (sanitised.some(x => x.replaces === expatFact.id)) continue;
            const statement = (0, _combinedFact.expatStatement)(newCountry);
            sanitised.push({
              statement,
              questionnaire_attribute: _combinedFact.EXPAT_KEY,
              replaces: expatFact.id,
              ...(deps.skillIds().includes('topics/origin') ? {
                topic_skill_id: 'topics/origin'
              } : {})
            });
            proposals.push({
              statement,
              kind: 'origin',
              place: null,
              replaces: expatFact.id
            });
            proposedStatements.add(statement.toLowerCase());
            offeredThisTurn.push(statement.toLowerCase());
          }
          // A TRIP CARRIES ITS DATES AND LEAVES FROM HOME. An undated trip is
          // held and the turn asks when; a dated one brings "Travelling from
          // <home> to <destination>" as its own card (topics come from one fact
          // alone, so news about getting there needs its own fact), narrowed when
          // the message says how, else asked how at the end of the turn. Left to
          // the prompt, the departure came 0 times in 9 and the when question
          // was skipped. Only the first trip, and never after the loop already
          // asked about one last turn.
          // A TRIP THEY CALLED OFF is never offered or asked about; one on file is offered for removal at the end.
          for (const e of calledOff ? [...sanitised] : []) {
            if (!(0, _trip.isTripEntry)(e) && !(0, _trip.isDepartureStatement)(String(e.statement))) continue;
            withdrawEntry(sanitised, e);
            droppedNegativeOffer = true;
          }
          for (const e of [...sanitised]) {
            if (!(0, _trip.isTripEntry)(e) || heldTrip !== null || tripToAskHow !== null) continue;
            // "Sister is travelling to Rome" stays hers: no departure of the reader's stands in for it.
            if ((0, _factSubject.isRelationalStatement)(String(e.statement)) && !(0, _trip.statesOwnTrip)(String(e.statement))) continue;
            // shortcut: the time words are English, so only an English message in an English chat is judged undated; upgrade with time words per language.
            const timeReadable = (state.persona.languageName ?? 'English') === 'English' && ((0, _trip.readsAsEnglish)(userMessage) || (0, _trip.whenOf)(userMessage) !== null);
            // A time in the trip the message never gave was made up ("next weekend" for no time at all): it goes.
            // Not on an answer to a question about the trip: its time came in an earlier message.
            const said = unclearWhen !== null ? null : (0, _trip.whenOf)(userMessage);
            const written = (0, _trip.whenOf)(String(e.statement));
            if (timeReadable && tripAsk === null && !choiceWasWaiting && said === null && written !== null) {
              const was = String(e.statement);
              if (unclearWhen !== null) delete e.ends_at;
              e.statement = was.replace(written, '').replace(/[\s,]+$/, '').replace(/\s{2,}/g, ' ').trim();
              const p = proposals.find(x => x.statement === was);
              if (p) p.statement = String(e.statement);
              proposedStatements.delete(was.toLowerCase());
              proposedStatements.add(String(e.statement).toLowerCase());
              const o = offeredThisTurn.indexOf(was.toLowerCase());
              if (o >= 0) offeredThisTurn[o] = String(e.statement).toLowerCase();
            }
            const tripStatement = String(e.statement);
            const when = (0, _trip.whenOf)(tripStatement) ?? said;
            // An end day, or an answer to a question already asked, is never asked when again.
            const answered = choiceWasWaiting || typeof e.ends_at === 'string';
            // The model's own departure to this trip's place (never one the loop built for another trip).
            const ownDeparture = () => {
              const to = (0, _trip.destinationOf)(String(e.statement))?.toLocaleLowerCase();
              return to === undefined ? undefined : sanitised.find(x => !loopDepartures.has(x) && (0, _trip.isDepartureStatement)(String(x.statement)) && (0, _trip.destinationOf)(String(x.statement))?.toLocaleLowerCase() === to);
            };
            if (!when && timeReadable && tripAsk === null && !answered && !(0, _trip.isTripUnderWayOrPast)(`${userMessage} ${tripStatement}`)) {
              // The when answer writes the departure, so the model's undated one goes with the trip.
              const undated = ownDeparture();
              if (undated) withdrawEntry(sanitised, undated);
              withdrawEntry(sanitised, e);
              heldTrip = e;
              continue;
            }
            // The message's own time words, when the model left them out of the trip.
            if (when && !(0, _trip.whenOf)(tripStatement)) {
              e.statement = String((0, _trip.withWhen)(e, when).statement);
              const p = proposals.find(x => x.statement === tripStatement);
              if (p) p.statement = String(e.statement);
              proposedStatements.add(String(e.statement).toLowerCase());
              offeredThisTurn.push(String(e.statement).toLowerCase());
            }
            // The model wrote the departure itself: it stands for the trip, so the trip card goes.
            const own = ownDeparture();
            if (own) {
              if (typeof e.ends_at === 'string' && typeof own.ends_at !== 'string') own.ends_at = e.ends_at;
              if (typeof e.replaces === 'string' && typeof own.replaces !== 'string') own.replaces = e.replaces;
              // The trip's time words, when the model's departure left them out: the one fact keeps its when.
              const tripWhen = (0, _trip.whenOf)(String(e.statement));
              const ownWas = String(own.statement);
              if (tripWhen && !(0, _trip.whenOf)(ownWas)) {
                own.statement = String((0, _trip.withWhen)(own, tripWhen).statement);
                const p = proposals.find(x => x.statement === ownWas);
                if (p) p.statement = String(own.statement);
                proposedStatements.delete(ownWas.toLowerCase());
                proposedStatements.add(String(own.statement).toLowerCase());
                const o = offeredThisTurn.indexOf(ownWas.toLowerCase());
                if (o >= 0) offeredThisTurn[o] = String(own.statement).toLowerCase();
              }
              withdrawEntry(sanitised, e);
              continue;
            }
            // A stay under way or over has no getting there: the trip stands as it is.
            if ((0, _trip.isTripUnderWayOrPast)(`${userMessage} ${String(e.statement)}`)) continue;
            const mode = (0, _trip.travelModeOf)(`${userMessage} ${String(e.statement)}`);
            const from = (0, _trip.departureEntry)(e, state.persona.facts, mode);
            if (!from) continue;
            // The departure names both ends, so it REPLACES the trip: two cards
            // for one trip read as a duplicate. Held until the reader says how.
            withdrawEntry(sanitised, e);
            // In another language a trip that is only offered goes on its card now: nothing waits behind a question.
            if (mode === null && tripAsk === null && (timeReadable || (await storeTarget(e)) !== null)) {
              tripToAskHow = e;
              continue;
            }
            const statement = String(from.statement);
            if (proposedStatements.has(statement.toLowerCase()) || existingStatements.has((0, _prose.comparableStatement)(statement))) continue;
            sanitised.push(from);
            loopDepartures.add(from);
            proposals.push({
              statement,
              kind: routeKind,
              place: null,
              replaces: null
            });
            proposedStatements.add(statement.toLowerCase());
            offeredThisTurn.push(statement.toLowerCase());
          }
          // THE MODEL'S OWN TRIP OR DEPARTURE UPDATES a saved trip to the same place, as the loop's does.
          for (const x of sanitised) {
            if (loopDepartures.has(x) || typeof x.replaces === 'string' || !((0, _trip.isTripEntry)(x) || (0, _trip.isDepartureStatement)(String(x.statement)))) continue;
            const to = (0, _trip.destinationOf)(String(x.statement));
            const filed = to ? (0, _trip.tripOnFile)(to, state.persona.facts) : null;
            if (filed) x.replaces = filed;
          }
          // THE READER'S OWN TRIP IS STORED, NOT OFFERED: it never waits for a tap.
          for (const x of [...sanitised]) {
            if (!(0, _trip.isTripEntry)(x) && !(0, _trip.isDepartureStatement)(String(x.statement))) continue;
            const target = await storeTarget(x);
            if (!target) continue;
            sanitised.splice(sanitised.indexOf(x), 1);
            // A departure the model wrote with no mode is asked how, as the loop's own is.
            const asked = heldTrip === null && tripToAskHow === null && tripAsk === null && !loopDepartures.has(x) && (0, _trip.isDepartureStatement)(String(x.statement)) && (0, _trip.travelModeOf)(`${userMessage} ${String(x.statement)}`) === null ? (0, _trip.tripOfDeparture)(x) : null;
            if (asked) {
              // Not offered, so it does not count as the departure the question below waits for.
              forgetOffer(String(x.statement));
              tripToAskHow = asked;
              continue;
            }
            tripsToStore.push({
              trip: x,
              tripId: target.tripId
            });
          }
          // ONLY A HELD TRIP: nothing to stage, and the port's empty-list answer
          // reads as staged. The loop writes the question after this leg.
          if (sanitised.length === 0 && (heldTrip !== null || tripToAskHow !== null || tripsToStore.length > 0)) {
            const out = {
              staged: false,
              note: heldTrip !== null ? 'The app asks when the trip is. Write nothing.' : tripToAskHow !== null ? 'The app asks how they travel. Write nothing.' : 'The app saves the trip and shows it. Write nothing.'
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            continue;
          }
          // THE OFFER IS ALREADY A CARD ON SCREEN ("follow this" after the card
          // that offers it). The port is not called: its empty-list answer reads
          // as `staged: true`, and the next leg said "I'm on it". The model is
          // told to point at the card, on a closing leg (below).
          if (sanitised.length === 0 && alreadyWaiting.length > 0) {
            noOfferIsTheAnswer = true;
            pointedAtWaitingCard = true;
            const out = {
              staged: false,
              alreadyWaiting
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            continue;
          }
          // NOTHING LEFT BUT DROPPED NEGATIVE INTERESTS: the port is not called
          // (its empty-list answer reads as staged) and the turn settles on the
          // prose written so far. With none (a resumed turn's silent first leg
          // has no acknowledgement either) the next leg writes it, unforced.
          // After the waiting-card branch, so a call that also re-offered a
          // waiting card still points at it.
          if (sanitised.length === 0 && droppedNegativeOffer) {
            noOfferIsTheAnswer = true;
            forcingProposalNow = false;
            settleOnProse = reply.trim().length > 0;
            const out = {
              staged: false
            };
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            continue;
          }
          const out = await deps.tools.saveExtractedFacts({
            extracted_user_information: sanitised,
            proposals
          });
          // A PROPOSAL IS A CARD THE DEVICE STAGED, not entries sent: the device
          // drops what it judges a duplicate or meta, and a turn that counted
          // those as proposed ended with nothing on screen. No `pendingFacts`
          // field means the port does not report it, and the entries count.
          if (sanitised.length > 0 && (!Array.isArray(out?.pendingFacts) || out.pendingFacts.length > 0)) {
            proposedSomething = true;
          }
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          continue;
        }
        if (call.name === 'deleteUserFacts') {
          // GATED. Model-triggered, irreversible, and it cascades to topics.
          if (!turn.resolvedChoice) {
            // THE CARD IS THE CONFIRMATION (owner-approved). A
            // delete is never run from the model's call: the loop resolves what
            // it names (ids, attribute keys, statements, or `all`) against the
            // persona and hands the card that list, with Remove and Keep. The
            // count comes from the data (the model said "all 18" of 20), and the
            // text, never ids, is what the user reads.
            const resolved = (0, _factNormalise.resolveDeleteTargets)(args, state.persona.facts);
            const pending = groundedDeleteTargets(resolved, [userMessage, state.surfaceContext?.context ?? '', state.surfaceContext?.hint ?? ''].join('\n'));
            const out = pending.length > 0 ? {
              error: 'The card asks the user to confirm this removal. Do not ask again.',
              pendingFactIds: pending.map(f => f.id),
              pendingStatements: pending.map(f => f.statement)
            } : resolved.length > 0 ? {
              error: 'Their message does not say which fact. Remove nothing; ask which one, in one short question.'
            } : {
              error: 'No fact on file matches. Say you cannot find it and quote what you hold on that subject.'
            };
            if (pending.length > 0) {
              deleteCardOffered = true;
              proposedSomething = true;
            }
            leg.toolResults.push({
              name: call.name,
              result: out
            });
            toolResultsThisTurn.push({
              name: call.name,
              result: out
            });
            continue;
          }
          const ids = Array.isArray(args.fact_ids) ? args.fact_ids : [];
          proposedSomething = true;
          const out = await deps.tools.deleteUserFacts({
            fact_ids: ids
          });
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          continue;
        }

        // ---- CARDS: filters and source preferences --------------------------
        // Staged by the port (its sanitizer decides what the card holds); applied
        // by the user's tap, or by applyProposal when the user agrees in words to
        // a card that may be applied that way.
        if (call.name === 'proposeChanges') {
          const out = !deps.tools.proposeChanges ? {
            error: 'proposeChanges is not available'
          } : terminatedByChoice || deleteCardOffered || cardThisTurn !== null ? {
            error: 'One card or question per turn. Ask nothing more.'
          }
          // "More news about X" staged a filter that hides X under a card
          // that said it boosts.
          : hidesWhatTheyWantMoreOf(args, userMessage) ? {
            error: 'They asked for more of it. A filter hides it, so stage none. Offer to follow it as a story instead.',
            refused: true
          } : await deps.tools.proposeChanges(args);
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (typeof out.error !== 'string') {
            proposedSomething = true;
            cardThisTurn = 'staged';
            for (const a of Array.isArray(args.actions) ? args.actions : []) {
              const subject = a?.suppressionPattern ?? a?.publicationId ?? a?.scopeCountry;
              if (typeof subject === 'string') subjectsThisTurn.push(subject);
            }
            terminatedByCard = true;
            turn.lastCard = {
              proposalId: typeof out.proposalId === 'string' ? out.proposalId : null,
              skill: skillLoaded ?? cardSkill,
              turn: turn.turnNumber
            };
          }
          continue;
        }

        // ---- FOLLOW A STORY: a card of stories to follow ----------------------
        // Staged by the device (its parser decides what the card holds); followed
        // only by the user's ticks and Follow tap, or by a typed yes to a card
        // with one option. Same one-card-per-turn rule as proposeChanges.
        if (call.name === 'proposeTrack') {
          const card = withoutRepeatedWords(args);
          // A card needs a story the user named. Beside a follow card still
          // waiting, a yes or "the first two" is about that card's ticks.
          const followCardWaiting = pendingCard?.multiSelect === true;
          const noStory = !moreOptionsMode && (onlyAcknowledges || (0, _prose.namesNoStory)(userMessage) || followCardWaiting && (0, _prose.isPlainYes)(userMessage));
          const staged = !deps.tools.proposeTrack ? {
            error: 'proposeTrack is not available'
          } : terminatedByChoice || deleteCardOffered || cardThisTurn !== null ? {
            error: 'One card or question per turn. Ask nothing more.'
          } : noStory ? {
            refused: true,
            error: followCardWaiting ? 'The follow card is already on screen. Stage no other. Tell them to tick the ones they want on it, then tap Follow.' : 'The message names no story. Stage no card. If they want to follow one, ask which story in one short question.'
          } : await deps.tools.proposeTrack(card);
          if (noStory) trackRefused = true;
          const out = staged;
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (typeof out.error !== 'string') {
            proposedSomething = true;
            cardThisTurn = 'staged';
            followCardStaged = !moreOptionsMode;
            for (const o of Array.isArray(card.options) ? card.options : []) {
              if (typeof o?.label === 'string') subjectsThisTurn.push(o.label);
            }
            terminatedByCard = true;
            turn.lastCard = {
              proposalId: typeof out.proposalId === 'string' ? out.proposalId : null,
              skill: skillLoaded ?? FOLLOW_STORY_SKILL,
              turn: turn.turnNumber
            };
          }
          continue;
        }
        if (call.name === 'applyProposal' || call.name === 'cancelProposal') {
          const applying = call.name === 'applyProposal';
          const run = applying ? deps.tools.applyProposal : deps.tools.cancelProposal;
          const out = !run || !pendingCard || cardThisTurn !== null ? {
            error: 'No card is waiting.'
          }
          // Agreement or thanks never drops a card: "yes" and "Thanks" dropped the
          // waiting follow card, where cancel was its one card tool.
          : !applying && ((0, _prose.isPlainYes)(userMessage) || (0, _prose.isAcknowledgement)(userMessage)) ? {
            error: 'They did not decline. Leave the card; it stays on screen for them to tap.',
            refused: true
          } : applying && !pendingCard.appliable ? {
            error: 'Only a tap on the card applies it. Tell them to tap the one they want on the card above.'
          } : await run();
          leg.toolResults.push({
            name: call.name,
            result: out
          });
          toolResultsThisTurn.push({
            name: call.name,
            result: out
          });
          if (typeof out.error !== 'string') {
            proposedSomething = true;
            cardThisTurn = applying ? 'applied' : 'cancelled';
            const errors = Array.isArray(out.errors) ? out.errors : [];
            appliedCleanly = applying && Number(out.applied ?? 0) > 0 && errors.length === 0;
            // ON THE ROUTE LEG: the reply answered the card, so the skill that
            // staged it writes the closing sentence on the next leg.
            if (skillLoaded === null) {
              const body = loadSkillFn(cardSkill);
              if (body !== null) {
                skillLoaded = cardSkill;
                skillsLoaded.push(cardSkill);
                routeKind = routeKindFromSkill(cardSkill);
                systemPrompt = skillPrompt(body, skillLoaded ?? '');
                sawContinuationTool = true;
              }
            }
          }
          continue;
        }

        // An INVENTED tool name. `add_fact` and `update_fact` were both observed
        // on the corpus. Recorded and counted, never a silent no-op: an
        // unrecognised call that produced an error nobody reads is
        // indistinguishable from a turn that simply did nothing, which is how a
        // model drifting off the declared payload stays invisible.
        unknownTools.push(call.name);
        leg.toolResults.push({
          name: call.name,
          result: {
            error: `unknown tool: ${call.name}`
          }
        });
      }
      params.onLeg?.(leg);

      // A FOLLOW LEG THAT CALLED NOTHING AND ASKED NOTHING wrote words where the
      // card belongs ("Now you can pick."). It gets the one forced leg. A question
      // stays the answer: with no story named the skill asks which one.
      if (skillLoaded === FOLLOW_STORY_SKILL && !moreOptionsMode && followLegsLeft === 0 && !followRetried && !trackRefused && result.toolCalls.length === 0 && cardThisTurn === null && pendingCard === null && typeof deps.tools.proposeTrack === 'function' && !/[?\uFF1F\u061F]/.test(reply)) {
        followRetried = true;
        followLegsLeft = 1;
        reply = '';
        answeredTheUser = false;
        maxLegsThisTurn = Math.max(maxLegsThisTurn, nextLegIndex + 1 - formatRetries);
        continue;
      }
      if (followLegsLeft > 0) {
        followLegsLeft--;
        if (!terminatedByCard) {
          reply = '';
          if (followLegsLeft > 0 && sawContinuationTool) continue;
          break;
        }
      }

      // MORE OPTIONS: a card ends it; a leg that only looked the story up gets
      // the one more forced leg; anything else ends it. Prose is discarded, and a
      // re-ask or a closing leg would spend calls on words nobody reads.
      if (moreOptionsMode) {
        reply = '';
        if (terminatedByCard) {
          terminalReason = 'awaiting-user';
          break;
        }
        if (sawContinuationTool && index === 0) continue;
        break;
      }

      // A HELD TRIP ENDS THE TURN: the loop asks when (or how), and a later leg
      // would only be forced to offer the same trip again, as a second card.
      if ((heldTrip !== null || tripToAskHow !== null || tripsToStore.length > 0) && !terminatedByChoice && !terminatedByCard) break;
      if (terminatedByChoice || terminatedByCard) {
        if (terminalReason === 'settled') terminalReason = 'awaiting-user';
        // THE SENTENCE BESIDE A CARD IS THE REPLY, and the card ends the turn
        // before the reply gate, so a false "I've muted it" is caught here: one
        // tool-free leg rewrites it.
        const cardReply = (0, _prose.cleanProse)(reply);
        if (terminatedByCard && replyRetries < MAX_REPLY_RETRIES && ((0, _prose.claimsChangeHappened)(cardReply) || (0, _prose.claimsFactChange)(cardReply))) {
          replyRetries++;
          formatErrorNote = replyFormatError('change-claim');
          closingLegNow = true;
          maxLegsThisTurn = Math.max(maxLegsThisTurn, nextLegIndex + 1);
          continue;
        }
        break;
      }
      // A leg carrying an acknowledgement AND a forcing call must CONTINUE: the
      // `forced` check runs before the settled branch, or the preamble design
      // turns every fact turn into a one-leg turn with no skill loaded.
      // NO ROUTE YET. Re-ask rather than end the turn: this is mini-swe-agent's
      // FormatError, and it covers every shape of the failure at once, including
      // an unparseable or unknown id, because from the loop's side they are the
      // same thing -- the leg was asked for a route and did not produce one.
      if (enforceRoute && skillLoaded === null && !forcingProposalNow) {
        if (formatRetries < MAX_FORMAT_RETRIES) {
          formatRetries++;
          formatErrorNote = routeFormatError(deps.skillIds());
          continue;
        }
        terminalReason = 'no-route';
        break;
      }

      // POINTED AT A WAITING CARD: one tool-free leg that reads the note. On
      // device the dropped offer came with prose written BEFORE the result
      // ("Sounds good, I'm on it."), so settling on this leg ships that claim.
      if (pointedAtWaitingCard) {
        pointedAtCardThisTurn = true;
        reply = '';
        forcingProposalNow = false;
        closingLegNow = true;
        closingNote = WAITING_CARD_NOTE;
        maxLegsThisTurn = Math.max(maxLegsThisTurn, nextLegIndex + 1 - formatRetries);
        continue;
      }
      if (sawContinuationTool) continue;
      // The answer stands without a closing line: what follows it is a card or nothing.
      if (answer && (proposedSomething || noOfferIsTheAnswer)) break;
      if (!legText.trim() && !settleOnProse) {
        if (answerNow && !answerNowReasked) {
          answerNowReasked = true;
          maxLegsThisTurn++;
        }
        // A leg that acted and said nothing owes the user a closing sentence, and
        // is given exactly ONE leg to write it. Unbounded, this is how a finished
        // turn walks to the cap: the proposal lands, the leg is silent, the loop
        // buys another leg, and the turn is charged for a sentence the model was
        // never going to add.
        if (proposedSomething) {
          if (silentLegAfterProposal) {
            // A reply-gate re-ask that came back silent leaves the flagged reply
            // in place: count it, as the gate's own survivor path does.
            if (replyRetries > 0 && (0, _prose.claimsSaveHappened)((0, _prose.cleanProse)(reply))) replyClaimUnfixed = true;
            break;
          }
          silentLegAfterProposal = true;
          // A SILENT FORCED OFFER NEVER GETS ITS SENTENCE LEG (forced-offer-closing
          // arm fixes it): `forcingProposalNow` is never reset, so that leg is
          // forced AGAIN (screen: 5 of 5 came back `accepted: []`), and on the
          // budget's last leg the cap swallows it outright. Under the arm it is a
          // tool-free sentence leg, with one more leg only when the budget is spent.
          if (closeForcedOffer && forcingProposalNow) {
            forcingProposalNow = false;
            closingLegNow = true;
            closingNote = CLOSING_LINE_NOTE;
            if (nextLegIndex >= maxLegsThisTurn + formatRetries) maxLegsThisTurn++;
          }
        }
        continue;
      }

      // A facts/* skill ran and the turn is about to settle having proposed
      // NOTHING. On device that is exactly what happened twice: chess loaded
      // facts/interest and then produced two legs of prose and no card, and the
      // residence turn asked four prose questions and "confirmed" a stale fact.
      // Prose is not a proposal, so one forced leg runs before settling.
      // A reply that says there is nothing to add is an answer, not a missing
      // offer: forcing an offer after it put a card under "that's already on
      // file".
      if (isFactSkill(skillLoaded) && !proposedSomething && !forcingProposalNow && !noOfferIsTheAnswer && !(0, _prose.declaresNothingToAdd)((0, _prose.cleanProse)(reply))) {
        forcingProposalNow = true;
        forcedProposal = true;
        continue;
      }
      if (forcingProposalNow && !proposedSomething) {
        terminalReason = 'no-proposal';
        break;
      }
      if (skillLoaded === 'conversation/about-mera' && typeof deps.tools.explainMera === 'function' && !explainReasked && !toolResultsThisTurn.some(tr => tr.name === 'explainMera')) {
        explainReasked = true;
        formatErrorNote = EXPLAIN_FIRST_NOTE;
        maxLegsThisTurn++;
        continue;
      }

      // AN ACKNOWLEDGEMENT BESIDE A WAITING CARD points at the card, on one
      // tool-free leg (owner ruling). A plain yes with NO question outstanding
      // reads the same; a yes to a conversation question routes normally and
      // keeps its answer (an older card can wait in the thread for days).
      if (!pointedAtCardThisTurn && pendingCardList.length > 0 && !proposedSomething && (onlyAcknowledges || (0, _prose.isPlainYes)(userMessage) && !resumedSkill && lastQuestion === null)) {
        pointedAtCardThisTurn = true;
        reply = '';
        forcingProposalNow = false;
        closingLegNow = true;
        closingNote = ACK_WAITING_CARD_NOTE;
        maxLegsThisTurn = Math.max(maxLegsThisTurn, nextLegIndex + 1 - formatRetries);
        continue;
      }

      // ---- THE REPLY GATE -------------------------------------------------
      // Runs HERE and only here, so it sees the FINAL reply. An intermediate
      // leg's prose is overwritten by the next leg that produces content: 12 of
      // the occurrences in an evaluation corpus were on legs no user ever saw, and correcting those
      // would spend legs rewriting discarded text.
      //
      // On CLEANED text, because that is what reaches the bubble.
      const finalReply = (0, _prose.cleanProse)(reply);
      // PROCESS NARRATION, checked after the leak test and before the save
      // claim. On a facts turn that has offered nothing, the fix is the offer
      // itself, not better wording: the forced leg runs instead of a re-ask.
      if (!(0, _prose.leaksInternals)(finalReply) && ((0, _prose.narratesProcess)(finalReply) || (0, _prose.endsOnHoldingLine)(finalReply))) {
        if (isFactSkill(skillLoaded) && !proposedSomething && !forcingProposalNow && !noOfferIsTheAnswer) {
          forcingProposalNow = true;
          forcedProposal = true;
          continue;
        }
        if (processRetries < MAX_PROCESS_RETRIES) {
          processRetries++;
          formatErrorNote = replyFormatError('process');
          maxLegsThisTurn++;
          continue;
        }
      }
      // `conversation/about-mera` proposes nothing, and its answer describes what
      // Mera stores in the very words a save claim uses ("saved on your phone").
      // A change claim is checked wherever a card could be on screen; both claims
      // are TRUE after an apply that went through and staged nothing new.
      const gateKind = (0, _prose.leaksInternals)(finalReply) ? 'leak' : appliedCleanly ? null : skillLoaded !== 'conversation/about-mera' && (0, _prose.claimsSaveHappened)(finalReply) ? 'save-claim' : (cardThisTurn !== null || stagesCards()) && (0, _prose.claimsChangeHappened)(finalReply) || (proposedSomething || isFactSkill(skillLoaded)) && (0, _prose.claimsFactChange)(finalReply) ? 'change-claim' : null;
      if (gateKind !== null) {
        if (replyRetries < MAX_REPLY_RETRIES) {
          replyRetries++;
          formatErrorNote = replyFormatError(gateKind);
          // Like the route re-ask, this raises the ceiling rather than spending a
          // leg of real work: the turn should not lose a proposal to a wording
          // mistake. `legBudgetHit` therefore stays untouched.
          maxLegsThisTurn++;
          continue;
        }
        // It survived its correction. A leak is REPLACED, because showing the
        // user the scaffolding is worse than showing a generic line. A save
        // claim is KEPT and counted: a slightly wrong word beside a visible card
        // beats a mangled sentence, and the residue stays measurable.
        if (gateKind === 'leak') {
          // A card on screen speaks for itself: the fallback's "anything else?"
          // beside a choice still waiting asked for more at the wrong moment
          // (seen on a device).
          reply = proposedSomething ? '' : leakFallback;
          replyLeakUnfixed = true;
        } else {
          replyClaimUnfixed = true;
        }
      }
      break;
    }

    // ---- NEXT SEGMENT (multi-subject arm) ------------------------------
    // The segment that just ended keeps its proposals, its question and its
    // reply; the next one starts from its own guideline with a clean slate
    // of lookups, so it never reads the previous subject's tool results.
    proposedAny = proposedAny || proposedSomething;
    if (queuedSkills.length > 0 && terminalReason !== 'transport-error' && terminalReason !== 'no-route') {
      if (answeringSkill !== null) {
        const said = (0, _prose.withoutTurnClaims)((0, _prose.cleanProse)(reply).trim());
        answer = (0, _prose.leaksInternals)(said) || (0, _prose.narratesProcess)(said) ? '' : said;
      }
      segmentReplies.push({
        text: answeringSkill === null ? reply : '',
        asked: terminalReason === 'awaiting-user'
      });
      segmentTerminals.push(terminalReason);
      if (terminalReason === 'awaiting-user') askingSkill = skillLoaded;
      const next = queuedSkills.shift();
      const body = loadSkillFn(next);
      if (body !== null) {
        skillLoaded = next;
        skillsLoaded.push(next);
        routeKind = routeKindFromSkill(next);
        systemPrompt = skillPrompt(body, skillLoaded ?? '');
        placeCandidates = [];
        similarFactCount = null;
        existingFacts = [];
        toolResultsThisTurn.length = 0;
        continuationsSeen.clear();
        forcingProposalNow = false;
        silentLegAfterProposal = false;
        closingLegNow = false;
        closingNote = null;
        answeredTheUser = false;
        proposedSomething = false;
        noOfferIsTheAnswer = onlyAcknowledges || answer !== '' && offerMayBeEmpty;
        reply = '';
        formatErrorNote = null;
        terminalReason = 'settled';
        maxLegsThisTurn = nextLegIndex + SEGMENT_LEGS - formatRetries;
        continue segments;
      }
    }
    break;
  }

  // ---- ONE ANSWER FOR SEVERAL SEGMENTS ---------------------------------
  // Each segment's reply in order, the one whose question is waiting LAST,
  // so the bubble ends on the question its chips answer.
  if (segmentReplies.length > 0) {
    segmentReplies.push({
      text: reply,
      asked: terminalReason === 'awaiting-user'
    });
    segmentTerminals.push(terminalReason);
    if (terminalReason === 'awaiting-user') askingSkill = skillLoaded;
    reply = [...segmentReplies.filter(r => !r.asked), ...segmentReplies.filter(r => r.asked)].map(r => r.text.trim()).filter(t => t.length > 0).join(' ');
    terminalReason = segmentTerminals.includes('awaiting-user') ? 'awaiting-user' : segmentTerminals.find(t => t !== 'settled') ?? 'settled';
    proposedSomething = proposedAny;
    // The skill a chip tap must resume is the one that asked.
    if (askingSkill !== null) {
      skillLoaded = askingSkill;
      routeKind = routeKindFromSkill(askingSkill);
    }
    if (answer) reply = '';
  }

  /**
   * Origin and residence are no longer combined into one fact (owner ruling). A persona that still holds a combined fact is offered its split
   * ONCE, on the first origin or residence turn, as an ordinary card: the
   * origin half replaces the combined fact, and the home half is added when
   * no home fact exists yet. Written by the loop, not asked of the model: the
   * combined shape is the loop's own old output, so splitting it is mechanical.
   */
  /**
   * Owner ruling: a facts turn that ends on PROSE with nothing offered,
   * after a lookup this turn resolved exactly one place the user named, gets
   * that residence as a card from the loop (never a silent save). An origin
   * the message states plainly ("I'm an expat from india") comes with it,
   * through the same normalisation, so the expat status follows. Measured on
   * staging: the model resolved Nieuw-West and then asked "is India the
   * country you originally come from?" with no card.
   */
  async function offerResolvedPlaceAtEnd() {
    if (moreOptionsMode) return;
    if (terminalReason === 'transport-error' || terminalReason === 'awaiting-user') return;
    if (turn.pendingChoice !== null || proposedSomething || homeOfferedThisTurn || askedAboutHome) return;
    // A trip's destination is never the home: "I'm travelling to Amsterdam" was offered "Lives in Amsterdam".
    if (!aboutOwnHome || heldTrip !== null || (0, _factNormalise.speaksOfStayNotMove)(userMessage)) return;
    if (!skillsLoaded.some(id => id.startsWith('facts/'))) return;
    const named = resolvedPlacesThisTurn.filter(userNamed);
    const distinct = [...new Map(named.map(p => [`${p.neighbourhood ?? ''}|${p.locality}|${p.countryCode}`, p])).values()];
    if (distinct.length !== 1) return;
    const place = distinct[0];
    const origin = plainOriginOf(userMessage);
    const originOnFile = state.persona.facts.find(f => f.attribute === _combinedFact.ORIGIN_KEY || (0, _combinedFact.isOriginStatement)(f.statement));
    const from = origin ?? (originOnFile ? (0, _combinedFact.originCountry)(originOnFile.statement) : null);
    if ((0, _combinedFact.sameCountry)(place.countryName, from)) return;
    const list = [{
      statement: (0, _fuzzyPlace.guardPlaceRungs)((0, _factNormalise.chainStatement)(districtFor(place), place), [place], resumedSkill && turn.lastUserMessage ? turn.lastUserMessage : userMessage),
      questionnaire_attribute: _combinedFact.CANONICAL_LOCATION_KEY
    }];
    if (origin && !originOnFile) list.push({
      statement: `From ${origin}`,
      questionnaire_attribute: _combinedFact.ORIGIN_KEY
    });
    (0, _factNormalise.addExpatStatus)(list, state.persona.facts, [place]);
    const topicSkill = kind => deps.skillIds().includes(`topics/${kind}`) ? `topics/${kind}` : undefined;
    const entries = list.filter(e => {
      const statement = String(e.statement);
      return !existingStatements.has((0, _prose.comparableStatement)(statement)) && !proposedStatements.has(statement.trim().toLowerCase());
    }).map(e => {
      const kind = e.questionnaire_attribute === _combinedFact.CANONICAL_LOCATION_KEY ? 'residence' : 'origin';
      return {
        ...e,
        ...(topicSkill(kind) ? {
          topic_skill_id: topicSkill(kind)
        } : {})
      };
    });
    if (entries.length === 0) return;
    const endProposals = entries.map(e => ({
      statement: String(e.statement),
      kind: e.questionnaire_attribute === _combinedFact.CANONICAL_LOCATION_KEY ? 'residence' : 'origin',
      place: e.questionnaire_attribute === _combinedFact.CANONICAL_LOCATION_KEY ? place : null,
      replaces: null
    }));
    const out = await deps.tools.saveExtractedFacts({
      extracted_user_information: entries,
      proposals: endProposals
    });
    const callRaw = JSON.stringify({
      extracted_user_information: entries
    });
    const leg = {
      index: legs.length,
      role: 'tool',
      systemPrompt: '',
      messages: [],
      toolCalls: [{
        name: 'saveExtractedFacts',
        argumentsRaw: callRaw
      }],
      toolResults: [{
        name: 'saveExtractedFacts',
        result: out
      }],
      rawOutput: '',
      result: {
        content: '',
        toolCalls: [{
          name: 'saveExtractedFacts',
          argumentsRaw: callRaw
        }],
        finishReason: 'synthetic',
        truncated: false,
        usage: null,
        modelSent: null,
        latencyMs: 0,
        error: null
      },
      inputTokens: 0,
      synthetic: true
    };
    legs.push(leg);
    proposals.push(...endProposals);
    for (const p of endProposals) {
      proposedStatements.add(p.statement.toLowerCase());
      offeredThisTurn.push(p.statement.toLowerCase());
    }
    proposedSomething = true;
    homeOfferedThisTurn = true;
    // THE TURN PROPOSED SOMETHING, so it did not end without a proposal: the
    // "didn't find anything to add" line showed beside this very card.
    if (terminalReason === 'no-proposal' || terminalReason === 'leg-cap') terminalReason = 'settled';
    // The cards answer the question the prose was asking; it is not left
    // above them.
    if (/\?\s*$/.test((0, _prose.cleanProse)(reply))) reply = '';
    params.onLeg?.(leg);
  }
  async function offerCombinedFactSplit() {
    if (moreOptionsMode || terminalReason === 'transport-error') return null;
    // Never while a question is waiting: the split card used to land under
    // "Which Porto did you mean?" before the move itself was settled.
    // The resumed turn that answers the question offers it instead.
    if (terminalReason === 'awaiting-user' || turn.pendingChoice !== null) return null;
    const kinds = skillsLoaded.map(id => routeKindFromSkill(id));
    if (!kinds.includes('origin') && !kinds.includes('residence')) return null;
    const combined = combinedFactOnFile;
    if (!combined) return null;
    const parts = (0, _combinedFact.threeFactsOf)(combined.statement);
    if (!parts) return null;
    // The skill's own origin card already replaces it (see the save handler).
    const originDone = proposals.some(p => p.replaces === combined.id);
    if (!originDone && deps.combinedFactRewrite && (await deps.combinedFactRewrite.wasOffered(combined.id))) {
      return null;
    }
    const topicSkill = kind => deps.skillIds().includes(`topics/${kind}`) ? `topics/${kind}` : undefined;
    const hasHome = state.persona.facts.some(f => f.id !== combined.id && (0, _factSubject.isLocationKey)(f.attribute)) || proposals.some(p => p.kind === 'residence');
    const hasExpat = state.persona.facts.some(f => f.attribute === _combinedFact.EXPAT_KEY || (0, _combinedFact.isExpatStatement)(f.statement)) || proposals.some(p => (0, _combinedFact.isExpatStatement)(p.statement));
    const candidates = [];
    if (!originDone) {
      candidates.push({
        statement: parts.origin,
        questionnaire_attribute: _combinedFact.ORIGIN_KEY,
        replaces: combined.id,
        ...(topicSkill('origin') ? {
          topic_skill_id: topicSkill('origin')
        } : {})
      });
    }
    if (parts.expat && !hasExpat) {
      candidates.push({
        statement: parts.expat,
        questionnaire_attribute: _combinedFact.EXPAT_KEY,
        ...(topicSkill('origin') ? {
          topic_skill_id: topicSkill('origin')
        } : {})
      });
    }
    if (!hasHome) {
      candidates.push({
        statement: parts.residence,
        questionnaire_attribute: _combinedFact.CANONICAL_LOCATION_KEY,
        ...(topicSkill('residence') ? {
          topic_skill_id: topicSkill('residence')
        } : {})
      });
    }
    // Same duplicate rules as any other offer: never a statement already on
    // file or already offered this turn.
    const entries = candidates.filter(e => {
      const statement = String(e.statement);
      return !existingStatements.has((0, _prose.comparableStatement)(statement)) && !proposedStatements.has(statement.trim().toLowerCase());
    });
    if (entries.length === 0) {
      if (originDone) await deps.combinedFactRewrite?.markOffered(combined.id);
      return originDone ? combined.id : null;
    }
    const splitProposals = entries.map(e => ({
      statement: String(e.statement),
      kind: e.questionnaire_attribute === _combinedFact.CANONICAL_LOCATION_KEY ? 'residence' : 'origin',
      place: null,
      replaces: typeof e.replaces === 'string' ? e.replaces : null
    }));
    const out = await deps.tools.saveExtractedFacts({
      extracted_user_information: entries,
      proposals: splitProposals
    });
    const callRaw = JSON.stringify({
      extracted_user_information: entries
    });
    const leg = {
      index: legs.length,
      role: 'tool',
      systemPrompt: '',
      messages: [],
      toolCalls: [{
        name: 'saveExtractedFacts',
        argumentsRaw: callRaw
      }],
      toolResults: [{
        name: 'saveExtractedFacts',
        result: out
      }],
      rawOutput: '',
      result: {
        content: '',
        toolCalls: [{
          name: 'saveExtractedFacts',
          argumentsRaw: callRaw
        }],
        finishReason: 'synthetic',
        truncated: false,
        usage: null,
        modelSent: null,
        latencyMs: 0,
        error: null
      },
      inputTokens: 0,
      synthetic: true
    };
    legs.push(leg);
    proposals.push(...splitProposals);
    for (const p of splitProposals) {
      proposedStatements.add(p.statement.toLowerCase());
      offeredThisTurn.push(p.statement.toLowerCase());
    }
    proposedSomething = true;
    if (terminalReason === 'no-proposal' || terminalReason === 'leg-cap') terminalReason = 'settled';
    await deps.combinedFactRewrite?.markOffered(combined.id);
    params.onLeg?.(leg);
    return combined.id;
  }
  if (unknownTools.length > 0 && terminalReason === 'settled') {
    terminalReason = 'unknown-tool';
  }

  // ---- THE BACKSTOP ---------------------------------------------------
  // The gate above sits just before the settle `break`, so it sees the reply
  // on exactly ONE of the loop's exits. Every other terminal — leg-cap,
  // no-route, no-proposal, unknown-tool, malformed-choice, awaiting-user —
  // leaves the loop by its own `break` and returned whatever prose the last
  // leg happened to produce, unchecked.
  //
  // That is not theoretical. Reported from TestFlight: a turn answered with an
  // invented copy of its own system prompt, several hundred words of "You are
  // a skilled assistant... Strict Rules... call saveExtractedFacts with an
  // empty array", rendered as a chat bubble. `leaksInternals` matches that
  // text twice over, on `saveExtractedFacts` and on "the user"; it simply
  // never ran, because the turn did not settle.
  //
  // Deterministic and terminal: the loop is over, so there is no leg left to
  // re-ask with, and for a leak replacement was already the policy when a
  // re-ask failed. A save claim is left alone here for the same reason it is
  // left alone above.
  if ((0, _prose.leaksInternals)((0, _prose.cleanProse)(reply))) {
    reply = proposedSomething ? '' : leakFallback;
    replyLeakUnfixed = true;
  } else if ((0, _prose.narratesProcess)((0, _prose.cleanProse)(reply))) {
    // Same placement rule as the leak check: every exit, not just the settle
    // break. A card on screen needs no words; otherwise one plain line.
    reply = proposedSomething ? '' : processFallback;
    replyProcessUnfixed = true;
  } else if ((['leg-cap', 'no-proposal', 'unknown-tool', 'malformed-choice', 'awaiting-user'].includes(terminalReason) || heldTrip !== null || tripToAskHow !== null) && !appliedCleanly && skillLoaded !== 'conversation/about-mera') {
    // These exits skip the reply gate, and the thread renders their own
    // sentence: "I'll update your residence" on a turn that offered nothing
    // is dropped, and the closing leg below may still answer. An open question
    // (a held trip's too) has stored nothing yet either. Only the claim goes:
    // an answer beside it stays.
    const said = (0, _prose.cleanProse)(reply).trim();
    const kept = (0, _prose.withoutTurnClaims)(said);
    if (kept !== said) {
      reply = kept;
      replyClaimUnfixed = true;
    }
  }
  // The acknowledgement is rendered too, so it gets the same two checks. It is
  // dropped rather than replaced: the reply below it carries the turn.
  if ((0, _prose.leaksInternals)(acknowledgement) || (0, _prose.narratesProcess)(acknowledgement)) {
    acknowledgement = '';
  }
  // A CARD STAGED WITH NO SENTENCE BESIDE IT SHOWS ALONE. The acknowledgement
  // restates the request ("Got it, nothing about Bollywood in your feed."), and
  // beside a card nobody has confirmed it reads as done; the card says what it
  // will do. No detector catches a claim made without a verb (device pass).
  if (cardThisTurn === 'staged' && !(0, _prose.cleanProse)(reply).trim()) {
    acknowledgement = '';
  }

  // A required slot beats prose emphasis: a card leg writes its sentence on about
  // one turn in fifty, and now and then a wrong one ("The card didn't appear."). The
  // line beside a follow card is the app's.
  if (followCardStaged) {
    reply = params.fallbacks?.followCard ?? REPLY_FOLLOW_CARD_FALLBACK;
  }

  // A failed turn keeps the trip question it read, so the next message still finishes the trip.
  if (terminalReason === 'transport-error' && tripAsk && !turn.tripAsk) turn.tripAsk = tripAsk;
  if (terminalReason === 'transport-error') turn.tripFactId = openTrip;
  // ---- A TRIP: asked when, asked how, or what an unanswered question held --
  if (!moreOptionsMode && terminalReason !== 'transport-error') {
    const copy = params.tripCopy ?? TRIP_COPY;
    const tripOffered = proposals.some(p => (0, _trip.isTripEntry)({
      statement: p.statement
    }));
    const departureOffered = proposals.some(p => (0, _trip.isDepartureStatement)(p.statement));
    const late = [];
    // The reader moved on from last turn's question: what it held, as it stands,
    // unless this turn offered a trip to the same place (another trip does not count).
    const heldTo = (0, _trip.destinationOf)(String(tripAsk?.trip.statement ?? ''))?.toLocaleLowerCase() ?? null;
    const sameTripOffered = heldTo === null ? tripOffered || departureOffered : proposals.some(p => ((0, _trip.isTripEntry)({
      statement: p.statement
    }) || (0, _trip.isDepartureStatement)(p.statement)) && (0, _trip.destinationOf)(p.statement)?.toLocaleLowerCase() === heldTo);
    // The trip the loop asks about is stored before the question, as far as it is known.
    const asking = heldTrip ?? tripToAskHow;
    const target = asking ? await storeTarget(asking) : null;
    for (const {
      trip,
      tripId
    } of tripsToStore) {
      if (await store(trip, null, tripId)) proposedSomething = true;else {
        forgetOffer(String(trip.statement));
        late.push(trip);
      }
    }
    if (tripsToStore.length > 0 && !(0, _prose.cleanProse)(reply).trim()) acknowledgement = '';
    const storedAsking = asking !== null && target !== null && (await store((0, _trip.withWhen)(asking, heldTrip !== null ? unclearWhen : null), (0, _trip.travelModeOf)(userMessage), target.tripId));
    if (storedAsking) proposedSomething = true;
    // Nothing was kept: the trip goes on a card with nothing asked first, and no sentence says it is saved.
    const notKept = asking !== null && target !== null && !storedAsking;
    if (notKept) late.push((0, _trip.departureEntry)(asking, state.persona.facts, (0, _trip.travelModeOf)(userMessage)) ?? asking);
    if (late.length > 0) reply = (0, _prose.withoutTurnClaims)((0, _prose.cleanProse)(reply).trim());
    if (tripAsk && !tripWasStored && !sameTripOffered) late.push((0, _trip.departureEntry)(tripAsk.trip, state.persona.facts, tripAsk.mode) ?? tripAsk.trip);
    let askWhen = false;
    // The skill asked its own question: the trip waits for that answer, and the loop asks nothing.
    if (heldTrip !== null && !factSkillAsked && !notKept) {
      // One question per turn: beside a chip question the trip goes as it stands.
      if (turn.pendingChoice === null) askWhen = true;else if (!storedAsking) late.push((0, _trip.departureEntry)(heldTrip, state.persona.facts, (0, _trip.travelModeOf)(userMessage)) ?? heldTrip);
    }
    let askHow = false;
    // Another trip's departure this turn does not answer this one.
    const askTo = (0, _trip.destinationOf)(String(tripToAskHow?.statement ?? ''))?.toLocaleLowerCase() ?? null;
    const askedTripOffered = askTo === null ? departureOffered : proposals.some(p => (0, _trip.isDepartureStatement)(p.statement) && (0, _trip.destinationOf)(p.statement)?.toLocaleLowerCase() === askTo);
    if (tripToAskHow !== null && !askedTripOffered && !notKept) {
      if (turn.pendingChoice === null && !askWhen) askHow = true;else if (!storedAsking) late.push((0, _trip.departureEntry)(tripToAskHow, state.persona.facts, null) ?? tripToAskHow);
    }
    const entries = late.filter(e => {
      const statement = String(e.statement);
      return !existingStatements.has((0, _prose.comparableStatement)(statement)) && !proposedStatements.has(statement.toLowerCase());
    });
    if (entries.length > 0) {
      const lateProposals = entries.map(e => ({
        statement: String(e.statement),
        kind: 'interest',
        place: null,
        replaces: null
      }));
      const out = await deps.tools.saveExtractedFacts({
        extracted_user_information: entries,
        proposals: lateProposals
      });
      const leg = syntheticLeg(legs.length, 'saveExtractedFacts', {
        extracted_user_information: entries
      }, out);
      legs.push(leg);
      params.onLeg?.(leg);
      proposals.push(...lateProposals);
      for (const p of lateProposals) {
        proposedStatements.add(p.statement.toLowerCase());
        offeredThisTurn.push(p.statement.toLowerCase());
      }
      proposedSomething = true;
    }
    if (askWhen) {
      reply = copy.when;
      turn.tripAsk = {
        stage: 'when',
        trip: heldTrip,
        mode: (0, _trip.travelModeOf)(userMessage),
        ...(unclearWhen !== null ? {
          when: unclearWhen
        } : {})
      };
    }
    if (askHow) {
      askTripHow(params, legs, tripToAskHow);
      proposedSomething = true;
      terminalReason = 'awaiting-user';
      // The chips ask; a question in the bubble above them would ask twice.
      const said = (0, _prose.cleanProse)(reply).trim();
      const asked = (0, _prose.trailingQuestion)(said);
      if (asked) reply = said.slice(0, -asked.length).trim();
    }
    if ((entries.length > 0 || askWhen || storedAsking || tripsToStore.length > 0) && (terminalReason === 'no-proposal' || terminalReason === 'leg-cap')) terminalReason = 'settled';
    turn.tripFactId = turn.pendingChoice !== null || turn.tripAsk ? openTrip : null;
    // A STORED TRIP THEY CALLED OFF: the delete card, when nothing else is on screen.
    const dropped = deleteCardOffered || proposedSomething || turn.pendingChoice !== null || cardThisTurn !== null ? [] : (0, _trip.tripsCalledOff)(userMessage, state.persona.facts);
    if (dropped.length > 0) {
      const leg = syntheticLeg(legs.length, 'deleteUserFacts', {
        fact_ids: dropped.map(f => f.id)
      }, {
        error: 'The card asks the user to confirm this removal. Do not ask again.',
        pendingFactIds: dropped.map(f => f.id),
        pendingStatements: dropped.map(f => f.statement)
      });
      legs.push(leg);
      params.onLeg?.(leg);
      deleteCardOffered = true;
      proposedSomething = true;
      reply = (0, _prose.withoutTurnClaims)((0, _prose.cleanProse)(reply).trim());
      if (terminalReason === 'no-proposal' || terminalReason === 'leg-cap') terminalReason = 'settled';
    }
  }

  // ---- A RESOLVED PLACE THE TURN NEVER OFFERED -----------------------------
  await offerResolvedPlaceAtEnd();

  // ---- A PLACE NOBODY COULD FIND: the user's own words, as a chip ---------
  // After a `no_match` on a facts turn that put nothing on screen, the chip is
  // the one way to keep what the user said. A loop-written leg, like
  // the offers above, so the UI renders it from the thread like any call.
  if ((sawNoMatch || heldBackUnverifiedHome) && (!proposedSomething || heldBackUnverifiedHome) && heldTrip === null && turn.pendingChoice === null && terminalReason !== 'transport-error' && skillsLoaded.some(id => id.startsWith('facts/'))) {
    const out = {
      saveAsWritten: saveAsWrittenEntry()
    };
    const leg = {
      index: legs.length,
      role: 'tool',
      systemPrompt: '',
      messages: [],
      toolCalls: [{
        name: 'saveAsWritten',
        argumentsRaw: '{}'
      }],
      toolResults: [{
        name: 'saveAsWritten',
        result: out
      }],
      rawOutput: '',
      result: {
        content: '',
        toolCalls: [{
          name: 'saveAsWritten',
          argumentsRaw: '{}'
        }],
        finishReason: 'synthetic',
        truncated: false,
        usage: null,
        modelSent: null,
        latencyMs: 0,
        error: null
      },
      inputTokens: 0,
      synthetic: true
    };
    legs.push(leg);
    saveAsWrittenOffered = true;
    if (terminalReason === 'no-proposal' || terminalReason === 'leg-cap') terminalReason = 'settled';
    params.onLeg?.(leg);
  }

  // ---- THE ONE-TIME SPLIT OF A COMBINED FACT -------------------------------
  const combinedRewriteOffered = await offerCombinedFactSplit();

  // ---- THE ANSWER, THEN WHAT FOLLOWS IT ------------------------------------
  if (answer) {
    const rest = (0, _prose.cleanProse)(reply).trim();
    const alone = !rest && !proposedSomething && turn.pendingChoice === null;
    // One question per turn: the card, the chips or the line below asks it.
    const asked = alone ? null : (0, _prose.trailingQuestion)(answer);
    const kept = asked && asked.length < answer.length ? answer.slice(0, -asked.length).trim() : answer;
    reply = [kept, rest].filter(Boolean).join('\n\n');
    // Only the answer is on screen, so its question is the one the next message replies to.
    if (alone) {
      skillLoaded = answeringSkill;
      routeKind = routeKindFromSkill(answeringSkill);
    }
  }

  // ---- NEVER SILENT -------------------------------------------------------
  // A skill turn with no reply, nothing staged and no question waiting showed
  // the acknowledgement, the tool rows and then nothing (replayed
  // from staging: "Do not show me anything about Bollywood"). Branches that
  // count on "the next leg writes the sentence" reach the budget's last leg
  // with no next leg. ONE rule, after every end-of-turn offer: one tool-free
  // closing leg, and the canned line if that is empty or claims a change.
  // Never on a stopped or failed turn: the app shows those itself.
  let closingLegFired = false;
  let noAnswerFallbackUsed = false;
  let closingClaim = false;
  /** The terminals the thread renders as a sentence of their own. */
  const renderableTerminal = ['leg-cap', 'no-proposal', 'unknown-tool', 'malformed-choice'].includes(terminalReason) ? terminalReason : null;
  if (!moreOptionsMode && skillLoaded !== null && !(0, _prose.cleanProse)(reply).trim() && !proposedSomething && !saveAsWrittenOffered && turn.pendingChoice === null && terminalReason !== 'transport-error') {
    closingLegFired = true;
    const last = [...legs].reverse().find(l => !l.synthetic);
    const messages = [...(last?.messages ?? []), ...(last?.toolResults ?? []).map(tr => ({
      role: 'tool',
      content: `${tr.name}: ${(0, _stateLine.escapeUntrusted)(JSON.stringify(tr.result), 4000)}`
    })), {
      role: 'user',
      content: NO_ANSWER_NOTE
    }];
    const called = await deps.callModel({
      role: 'tool',
      model,
      systemPrompt,
      messages,
      tools: [],
      toolChoice: 'auto',
      enableThinking: false
    });
    const leg = {
      index: legs.length,
      role: 'tool',
      systemPrompt,
      messages,
      toolCalls: [],
      toolResults: [],
      rawOutput: called.content,
      result: {
        ...called,
        toolCalls: []
      },
      inputTokens: estimateTokens(systemPrompt) + messages.reduce((n, m) => n + estimateTokens(m.content), 0)
    };
    legs.push(leg);
    params.onLeg?.(leg);
    const text = called.error ? '' : (0, _prose.cleanProse)(called.truncated ? (0, _prose.endAtLastSentence)(called.content) : called.content);
    closingClaim = (0, _prose.claimsSaveHappened)(text) || (0, _prose.claimsChangeHappened)(text) || (0, _prose.claimsFactChange)(text);
    if (text.trim() && !closingClaim && !(0, _prose.leaksInternals)(text) && !(0, _prose.narratesProcess)(text)) {
      reply = text;
      // The turn answered: running out of legs or offering nothing is no
      // longer the news, and the box would say so beside the answer.
      if (terminalReason === 'no-proposal' || terminalReason === 'leg-cap') terminalReason = 'settled';
    } else if (renderableTerminal === null) {
      reply = noAnswerFallback;
      noAnswerFallbackUsed = true;
    }
    // else: the box already says why the turn ended; a second line repeats it.
  }

  // The acknowledgement may not say the card's change is made ("Amsterdam,
  // noted.", "I'll update your profile"): beside a card nobody has tapped, that
  // is false. With no card, no reply and no box saying why the turn ended it is
  // the turn's only words, so it stays. Here, after the fact card handed back from a follow turn.
  const ackText = (0, _prose.cleanProse)(acknowledgement);
  if (!appliedCleanly && (proposedSomething || renderableTerminal !== null || (0, _prose.cleanProse)(reply).trim()) && ((0, _prose.claimsSaveHappened)(ackText) || (0, _prose.claimsChangeHappened)(ackText) || (0, _prose.claimsFactChange)(ackText))) {
    acknowledgement = '';
  }
  // "One moment." beside a card, chips or the box that says why the turn ended reads as still working.
  if ((0, _prose.endsOnHoldingLine)(ackText) && !(0, _prose.cleanProse)(reply).trim() && terminalReason !== 'transport-error') {
    acknowledgement = '';
  }
  turn.turnActive = false;
  turn.offeredStatements = resumedSkill ? [...new Set([...turn.offeredStatements, ...offeredThisTurn])] : offeredThisTurn;
  // The app's own spelling of its name, after every check above.
  // Only on a turn that answered about Mera itself: facts are stored in
  // English, so "मीरा" the user's daughter cannot be told from a misspelt
  // brand on any other turn.
  if (skillsLoaded.includes('conversation/about-mera')) {
    const brandContext = [userMessage, ...state.persona.facts.map(f => f.statement)].join('\n');
    reply = (0, _routerPrompt.fixBrandSpelling)(reply, state.persona.languageName, brandContext);
    acknowledgement = (0, _routerPrompt.fixBrandSpelling)(acknowledgement, state.persona.languageName, brandContext);
  }
  turn.lastTurnAskedQuestion = turn.pendingChoice !== null || /\?\s*$/.test(reply);
  // The chip question wins over the prose one: when both exist the chips are
  // what is on screen, so they are what the next message answers.
  turn.lastQuestion = turn.pendingChoice ? turn.pendingChoice.question : (0, _prose.trailingQuestion)((0, _prose.cleanProse)(reply));
  turn.lastRoute = routeKind;
  turn.lastSkill = skillLoaded;
  if (turn.pendingChoice === null) turn.choiceTurn = null;
  if (turn.pendingChoice === null) turn.detailAsks = 0;
  // Held for the turn that answers, which arrives carrying only a chip label.
  turn.lastUserMessage = userMessage;
  turn.lastReply = reply.trim() || acknowledgement.trim() || null;
  // The exchange the reader just saw, and what it was about.
  turn.recentExchanges = (0, _backReference.withExchange)(turn.recentExchanges, userMessage, turn.lastReply ?? '');
  turn.lastSubjects = (0, _backReference.subjectsOf)([...subjectsThisTurn, ...proposals.map(p => p.statement)]);
  // CONSUMED. `resolvedChoice` was set and never cleared, so it stayed true for
  // the rest of the conversation and everything gated on it silently widened
  // from "the user confirmed this turn" to "the user has confirmed something,
  // once, at some point".
  //
  // That is almost certainly the TestFlight replace: the destructive `replaces`
  // gate reads it, so after any single chip tap every later turn was free to
  // offer a replacement. It also made the skill resume fire on every subsequent
  // turn, which is how "I am interested in music festivals" routed to
  // `facts/profession` on the simulator.
  //
  // Cleared HERE, at the end of the turn that consumed it, rather than where it
  // is read: the read sites are the resume, the state line, the `replaces` gate
  // and the delete gate, and one of them forgetting would put the bug straight
  // back.
  turn.resolvedChoice = null;
  return {
    legs,
    // Deterministic dash removal. Invariant 7 is unenforceable on model output
    // by prompt alone: 25% of measured prose rows carried one despite the ban.
    reply: (0, _prose.cleanProse)(reply),
    acknowledgement,
    closingLegFired,
    noAnswerFallbackUsed,
    closingClaim,
    stagedSomething: proposedSomething || saveAsWrittenOffered,
    processRetries,
    replyProcessUnfixed,
    typedYesResume,
    combinedRewriteOffered,
    terminalReason,
    unknownTools,
    // The PRIMARY route, so routing accuracy scores what the route leg chose
    // first; `skillsLoaded` carries the rest.
    routeKind: skillsLoaded.length > 0 ? routeKindFromSkill(skillsLoaded[0]) : routeKind,
    skillLoaded: skillsLoaded[0] ?? skillLoaded,
    skillsLoaded: [...skillsLoaded],
    proposals,
    legBudgetHit,
    // WHAT THE UI SHOWS. `legBudgetHit` is the raw budget signal the eval reads;
    // `legCapped` is the FAILURE, and a turn that proposed something or answered
    // the user is not one. Both halves matter: a correct refusal proposes
    // nothing and is still a complete turn.
    legCapped: legBudgetHit && terminalReason === 'leg-cap',
    rerouteAttempts,
    forcedProposal,
    formatRetries,
    replyRetries,
    replyClaimUnfixed,
    replyLeakUnfixed,
    reProposals,
    refusedReplaces,
    resumedSkill,
    state: turn
  };
}
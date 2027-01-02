import {
  APPEND_BRIEF,
  EMPTY_RETRY_NUDGE,
  JUDGEMENT_NUDGE,
  MAX_TOPICS_PER_FACT,
  buildTopicUserMessage,
  capitalizePlaceNames,
  generateTopicsForFact,
  parseTopics,
  parseTopicsDetailed,
  topicSkillForAttribute,
} from '@/lib/mera-harness/core/topic-call';
import type { AgentModelResult } from '@/lib/mera-harness/core/types';

function res(content: string): AgentModelResult {
  return {
    content, toolCalls: [], finishReason: 'stop', truncated: false,
    usage: null, modelSent: 'fake', latencyMs: 1, error: null,
  };
}

type Req = { systemPrompt: string; role: string; enableThinking: boolean; maxTokens: number; messages: { content: string }[] };

function depsReturning(content: string) {
  const callModel = jest.fn(async (_req: Req) => res(content));
  return { callModel, loadSkill: (id: string) => `SKILL:${id}` };
}

// Not a residence statement: a residence fact also gets its "<place> news" topic, which these cases are not about.
const FACT = { statement: 'Works in Alkmaar, North Holland, Netherlands', questionnaireAttribute: 'location: residence' };

describe('the terminal topic call', () => {
  it('uses the composed guideline for the kind chosen UPSTREAM as the whole system prompt', async () => {
    const deps = depsReturning('["Alkmaar housing", "Netherlands rail strikes"]');
    await generateTopicsForFact({ fact: FACT, skillId: 'topics/residence', deps });
    const req = deps.callModel.mock.calls[0][0];
    expect(req.systemPrompt).toBe('SKILL:topics/residence');
    expect(req.role).toBe('topicgen');
    // Thinking OFF, measured: ON returned empty content on 8 of 10 probes.
    expect(req.enableThinking).toBe(false);
    expect(req.maxTokens).toBe(600);
  });

  it('an UNKNOWN skillId falls back to the group generic rather than failing', async () => {
    // inference_jobs is durable: a job enqueued before an OTA outlives the
    // build that named its skill.
    const deps = { callModel: jest.fn(async (_req: Req) => res('["x y"]')), loadSkill: (id: string) => (id === 'topics/generic' ? 'GENERIC' : null) };
    const out = await generateTopicsForFact({ fact: FACT, skillId: 'topics/from-the-future', deps });
    const req = deps.callModel.mock.calls[0][0];
    expect(req.systemPrompt).toBe('GENERIC');
    expect(out.topics).toEqual(['x y']);
  });

  it('a MISSING skillId also falls back, with no throw', async () => {
    const deps = { callModel: jest.fn(async (_req: Req) => res('["x y"]')), loadSkill: (id: string) => (id === 'topics/generic' ? 'GENERIC' : null) };
    await expect(generateTopicsForFact({ fact: FACT, deps })).resolves.toBeDefined();
  });
});

describe('exclusions reach the prompt', () => {
  it('existing AND declined texts both land in the exclusion block', async () => {
    const deps = depsReturning('[]');
    await generateTopicsForFact({
      fact: FACT,
      skillId: 'topics/residence',
      existingTopics: ['Alkmaar hospital news', 'Netherlands energy prices'],
      declinedTopics: ['Alkmaar weather', 'Dutch football'],
      deps,
    });
    const req = deps.callModel.mock.calls[0][0];
    const body = req.messages[0].content;
    for (const t of ['Alkmaar hospital news', 'Netherlands energy prices', 'Alkmaar weather', 'Dutch football']) {
      expect(body).toContain(t);
    }
  });

  it('emits NO exclusion block when there is nothing to exclude', () => {
    const msg = buildTopicUserMessage({ fact: FACT, deps: { callModel: jest.fn() } } as never);
    expect(msg).not.toContain('Do NOT repeat');
  });
});

// A non-residence guideline, so the residence place-term guarantee (tested on
// its own below) does not add a topic to what these cases count.
const VETO_SKILL = 'topics/interest';

describe('THE VETO: the database is advisory, this is the guarantee', () => {
  it('a declined text the model returns ANYWAY never reaches the caller', async () => {
    // The failure this guards is precisely "the model ignored the prompt":
    // shown an exclude list it still returns an existing topic with a scope
    // word bolted on.
    const deps = depsReturning('["Alkmaar weather", "Alkmaar housing pressure"]');
    const out = await generateTopicsForFact({
      fact: FACT,
      skillId: VETO_SKILL,
      declinedTopics: ['Alkmaar weather'],
      deps,
    });
    expect(out.topics).toEqual(['Alkmaar housing pressure']);
    expect(out.dropped.veto).toBe(1);
  });

  it('matches on NORMALISED form, or the veto silently passes everything', async () => {
    const deps = depsReturning('["  ALKMAAR   Weather  "]');
    const out = await generateTopicsForFact({
      fact: FACT, skillId: VETO_SKILL, declinedTopics: ['alkmaar weather'], deps,
    });
    expect(out.topics).toEqual([]);
    expect(out.dropped.veto).toBe(1);
  });

  it('reports veto and filter drops SEPARATELY so "done with zero" is explainable', async () => {
    const deps = depsReturning('["Alkmaar weather", "Rotterdam port logistics", "Rotterdam logistics port"]');
    const out = await generateTopicsForFact({
      fact: FACT, skillId: VETO_SKILL, declinedTopics: ['Alkmaar weather'], deps,
    });
    expect(out.dropped).toEqual({ veto: 1, filter: 1 });
    expect(out.topics).toEqual(['Rotterdam port logistics']);
    expect(out.filterDrops[0].duplicateOf).toBe('Rotterdam port logistics');
  });
});

describe('ceiling and parsing', () => {
  it('caps at MAX_TOPICS_PER_FACT and nowhere lower', async () => {
    const many = Array.from({ length: 20 }, (_, i) => `subject${i} news item`);
    const out = await generateTopicsForFact({
      fact: FACT, skillId: VETO_SKILL, deps: depsReturning(JSON.stringify(many)),
    });
    expect(out.topics).toHaveLength(MAX_TOPICS_PER_FACT);
  });

  it('asks a family fact for 3 to 8 topics and caps it at 8', async () => {
    const deps = depsReturning(JSON.stringify(Array.from({ length: 12 }, (_, i) => `place${i} water supply`)));
    const out = await generateTopicsForFact({ fact: FACT, skillId: 'topics/family', deps });
    expect(deps.callModel.mock.calls[0][0].messages[0].content).toContain('Generate between 3 and 8 topics.');
    expect(out.topics).toHaveLength(8);
  });

  it('asks an origin fact for 6 to 8 topics and caps it at 8', async () => {
    const deps = depsReturning(JSON.stringify(Array.from({ length: 16 }, (_, i) => `place${i} trade deal`)));
    const out = await generateTopicsForFact({ fact: FACT, skillId: 'topics/origin', deps });
    expect(deps.callModel.mock.calls[0][0].messages[0].content).toContain('Generate between 6 and 8 topics.');
    expect(out.topics).toHaveLength(8);
  });

  it('honours a skill body asking for 10 without clamping to something smaller', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => `distinct${i} subject here`);
    const out = await generateTopicsForFact({
      fact: FACT, skillId: VETO_SKILL, deps: depsReturning(JSON.stringify(ten)),
    });
    expect(out.topics).toHaveLength(10);
  });

  it('the dedupe arm can be switched OFF for measurement', async () => {
    const dup = '["Rotterdam port logistics", "Rotterdam logistics port"]';
    const on = await generateTopicsForFact({ fact: FACT, deps: depsReturning(dup) });
    const off = await generateTopicsForFact({ fact: FACT, deps: depsReturning(dup), dedupe: 'off' });
    expect(on.topics).toHaveLength(1);
    expect(off.topics).toHaveLength(2);
  });

  it('recovers a JSON array embedded in prose, and returns [] on junk', () => {
    expect(parseTopics('Sure! ["a b", "c d"] hope that helps')).toEqual(['a b', 'c d']);
    expect(parseTopics('no json at all')).toEqual([]);
    expect(parseTopics('')).toEqual([]);
  });
});

describe('a fact that names a product or a service', () => {
  const PRODUCT = { statement: 'Edits photos in Affinity', home: 'Tartu, Estonia' };

  const ask = (deps: ReturnType<typeof depsReturning>) => deps.callModel.mock.calls[0][0].messages[0].content;

  it('may end short of ten: a flat count is what padded it with the town and the trade', async () => {
    const six = ['Affinity news', 'Canva news', 'Canva price changes', 'Canva data breach', 'Affinity licence changes', 'Canva layoffs'];
    const deps = depsReturning(JSON.stringify(six));
    const out = await generateTopicsForFact({ fact: PRODUCT, skillId: 'topics/generic', deps });
    expect(ask(deps)).toContain('service or company: 6 to 12 topics and no more, every one about it or its maker.');
    // A short answer is an answer: nothing asks for more.
    expect(deps.callModel).toHaveBeenCalledTimes(1);
    expect(out.topics).toEqual(six);
  });

  it('a top-up may add nothing rather than leave the subject', async () => {
    const deps = depsReturning('[]');
    const out = await generateTopicsForFact({ fact: PRODUCT, skillId: 'topics/generic', existingTopics: ['Canva news'], append: true, ceiling: 3, deps });
    expect(ask(deps)).toContain('Generate at most 3 topics. If all the fact names is a product');
    expect(ask(deps)).toContain('[] when the list covers it');
    expect(out.topics).toEqual([]);
  });

  it('a top-up is told where the reader lives only when the fact already has topics there', async () => {
    const more = (existingTopics: string[]) => buildTopicUserMessage({ fact: PRODUCT, existingTopics, append: true, deps: depsReturning('[]') });
    expect(more(['Canva news', 'Affinity price changes'])).not.toContain('Home:');
    expect(more(['Canva news', 'Tartu print fair'])).toContain('Home: Tartu, Estonia');
    // A first run always is: nothing says yet whether the fact plays out at home.
    expect(buildTopicUserMessage({ fact: PRODUCT, deps: depsReturning('[]') })).toContain('Home: Tartu, Estonia');
  });

  it('leaves a narrow kind its own count', async () => {
    const deps = depsReturning('["Tartu floods"]');
    await generateTopicsForFact({ fact: FACT, skillId: 'topics/family', deps });
    expect(ask(deps)).not.toContain('names is a product');
  });

  it('every guideline carries the rule, whatever kind the fact was filed under', async () => {
    for (const skillId of ['topics/generic', 'topics/interest', 'topics/profession']) {
      const callModel = jest.fn(async (_req: Req) => res('["Affinity news"]'));
      await generateTopicsForFact({ fact: PRODUCT, skillId, deps: { callModel } });
      const system = callModel.mock.calls[0][0].systemPrompt;
      expect(system).toContain('## A named product, service or company');
      expect(system).not.toContain('organisation the fact does not name');
    }
  });
});

describe('decoding, with the discipline the scoring decoder uses', () => {
  it('a BARE array parses and is not flagged as prose-wrapped', () => {
    const d = parseTopicsDetailed('["a b", "c d"]');
    expect(d.topics).toEqual(['a b', 'c d']);
    expect(d.proseAroundArray).toBe(false);
  });

  it('recovers an array WRAPPED IN PROSE and flags it', () => {
    // 42% of skill-arm rows looked like this and the old decoder scored them
    // as no usable set.
    const d = parseTopicsDetailed(
      'Let me think about the ladder first.\n\nHere are the topics:\n["Alkmaar housing", "Spain rail strikes"]\n\nThat covers both rungs.',
    );
    expect(d.topics).toEqual(['Alkmaar housing', 'Spain rail strikes']);
    expect(d.proseAroundArray).toBe(true);
  });

  it('takes the LAST array, not the first, when the model reasons out loud', () => {
    // The old non-greedy regex matched the FIRST bracket run and returned the
    // model's scratch list as if it were the answer.
    const d = parseTopicsDetailed(
      'I considered ["Alkmaar", "Hoorn"] but settled on ["Alkmaar housing", "Alkmaar transport"]',
    );
    expect(d.topics).toEqual(['Alkmaar housing', 'Alkmaar transport']);
  });

  it('FAILS CLOSED on a truncated array rather than returning a partial set', () => {
    const d = parseTopicsDetailed('Here they are:\n["Alkmaar housing", "Spain rail str');
    expect(d.topics).toEqual([]);
    expect(d.proseAroundArray).toBe(false);
  });

  it('a bracket INSIDE a topic string does not unbalance the scan', () => {
    const d = parseTopicsDetailed('Answer: ["housing [draft] rules", "rail strikes"]');
    expect(d.topics).toEqual(['housing [draft] rules', 'rail strikes']);
  });

  it('surfaces proseAroundArray on the outcome so the eval can count it', async () => {
    const deps = depsReturning('Thinking...\n["Alkmaar housing"]');
    const out = await generateTopicsForFact({ fact: FACT, skillId: 'topics/residence', deps });
    expect(out.proseAroundArray).toBe(true);
    expect(out.topics).toEqual(['Alkmaar housing']);
  });
});

describe('isolated per fact', () => {
  it('the prompt carries this fact only, never other facts or a location line', async () => {
    const deps = depsReturning('["a"]');
    await generateTopicsForFact({
      fact: FACT,
      skillId: 'topics/residence',
      // A caller that still passes other facts must not reach the prompt.
      ...({ otherFacts: ['Works as a nurse', 'From India'] } as object),
      deps,
    });
    const msg = deps.callModel.mock.calls[0][0].messages[0].content;
    expect(msg).not.toMatch(/Other user facts|nurse|India|User location/);
    expect(msg).toContain('Alkmaar');
  });

  it('picks the topic guideline from the attribute when the caller named none', () => {
    expect(topicSkillForAttribute('location: neighborhood/area, city, and country (preserve specifics)')).toBe('topics/residence');
    expect(topicSkillForAttribute('background: country of origin')).toBe('topics/origin');
    expect(topicSkillForAttribute('profession: job role and industry')).toBe('topics/profession');
    expect(topicSkillForAttribute('family: parents location')).toBe('topics/family');
    expect(topicSkillForAttribute('teams_following')).toBe('topics/interest');
    expect(topicSkillForAttribute(null)).toBe('topics/generic');
    expect(topicSkillForAttribute('something else')).toBe('topics/generic');
  });

  it('a residence fact always gets a topic in the user\'s own place term', async () => {
    const deps = depsReturning('["Vila Baleira safety", "Madeira ferry strikes"]');
    const out = await generateTopicsForFact({
      fact: { statement: 'Lives in Porto Santo (Vila Baleira), Madeira, Portugal, EU' },
      skillId: 'topics/residence',
      deps,
    });
    expect(out.topics.some((t) => t.includes('Porto Santo'))).toBe(true);
  });

  it('a residence fact gets "<neighbourhood> news" even when another topic already names the neighbourhood', async () => {
    const deps = depsReturning('["Nieuw-West housing", "Amsterdam news", "Netherlands energy prices"]');
    const out = await generateTopicsForFact({
      fact: { statement: 'Lives in Nieuw-West, Amsterdam, Netherlands' },
      skillId: 'topics/residence',
      deps,
    });
    expect(out.topics[0]).toBe('Nieuw-West news');
    expect(out.topics).toContain('Nieuw-West housing');
  });

  it('a residence fact gets it whatever skill ran', async () => {
    const deps = depsReturning('["Amsterdam housing", "Netherlands energy prices"]');
    const out = await generateTopicsForFact({
      fact: { statement: 'Lives in Nieuw-West, Amsterdam, Netherlands' },
      skillId: 'topics/generic',
      deps,
    });
    expect(out.topics[0]).toBe('Nieuw-West news');
  });

  it('adds nothing when a topic already names the user\'s term', async () => {
    const deps = depsReturning('["Porto Santo ferry"]');
    const out = await generateTopicsForFact({
      fact: { statement: "Girlfriend's parents live in Porto Santo (Vila Baleira), Madeira, Portugal, EU" },
      skillId: 'topics/family',
      deps,
    });
    expect(out.topics).toEqual(['Porto Santo ferry']);
  });
});

describe('an isolated set never settles empty', () => {
  function seq(...outputs: string[]) {
    let i = 0;
    const callModel = jest.fn(async (_req: Req) => res(outputs[Math.min(i++, outputs.length - 1)]));
    return { callModel, loadSkill: (id: string) => `SKILL:${id}` };
  }

  it('retries a well-formed [] once, with a nudge, on the same guideline', async () => {
    const deps = seq('[]', '["marathon entry rules", "running shoe recalls", "park run safety"]');
    const out = await generateTopicsForFact({ fact: { statement: 'Runs three times a week' }, skillId: 'topics/interest', deps });
    expect(deps.callModel).toHaveBeenCalledTimes(2);
    expect(deps.callModel.mock.calls[1][0].systemPrompt).toBe('SKILL:topics/interest');
    expect(deps.callModel.mock.calls[1][0].messages[0].content).toMatch(/at least 3 topics about this fact/);
    expect(out.topics).toHaveLength(3);
    expect(out.result.content).toContain('marathon');
  });

  it('falls back to topics/generic when the retry is empty too', async () => {
    const deps = seq('[]', '[]', '["Polish language exams", "Dutch integration exam changes", "EU language rights"]');
    const out = await generateTopicsForFact({ fact: { statement: 'Speaks Polish, Dutch and English' }, skillId: 'topics/origin', deps });
    expect(deps.callModel).toHaveBeenCalledTimes(3);
    expect(deps.callModel.mock.calls[2][0].systemPrompt).toBe('SKILL:topics/generic');
    expect(deps.callModel.mock.calls[2][0].messages[0].content).toContain(JUDGEMENT_NUDGE);
    expect(deps.callModel.mock.calls[2][0].messages[0].content).not.toContain(EMPTY_RETRY_NUDGE);
    expect(out.topics).toHaveLength(3);
  });

  it('a guideline that IS generic still gets the judgement attempt, then settles empty', async () => {
    const deps = seq('[]', '[]', '[]');
    const out = await generateTopicsForFact({ fact: { statement: 'x' }, skillId: 'topics/generic', deps });
    expect(deps.callModel).toHaveBeenCalledTimes(3);
    expect(deps.callModel.mock.calls[2][0].messages[0].content).toContain(JUDGEMENT_NUDGE);
    expect(out.topics).toEqual([]);
    expect(out.malformed).toBe(false);
  });

  it('prose with no array is malformed, never an empty answer', async () => {
    const deps = seq('I could not think of any.', 'Sorry.', 'Still none.');
    const out = await generateTopicsForFact({ fact: { statement: 'x' }, skillId: 'topics/interest', deps });
    expect(deps.callModel).toHaveBeenCalledTimes(3);
    expect(out.malformed).toBe(true);
  });

  it('the null control runs the ladder as it shipped', async () => {
    const deps = seq('[]', '[]');
    await generateTopicsForFact({ fact: { statement: 'x' }, skillId: 'topics/generic', promptArm: 'null-control', deps });
    expect(deps.callModel).toHaveBeenCalledTimes(2);
    expect(deps.callModel.mock.calls[1][0].messages[0].content).not.toContain('negative or a placeholder');
  });

  it('an ERROR result is not retried: the caller records the failure', async () => {
    const callModel = jest.fn(async (_req: Req) => ({ ...res(''), error: 'timeout' }));
    await generateTopicsForFact({ fact: FACT, skillId: 'topics/residence', deps: { callModel, loadSkill: (id: string) => id } });
    expect(callModel).toHaveBeenCalledTimes(1);
  });
});

describe('Generate more', () => {
  function seq(...outputs: string[]) {
    let i = 0;
    const callModel = jest.fn(async (_req: Req) => res(outputs[Math.min(i++, outputs.length - 1)]));
    return { callModel, loadSkill: (id: string) => `SKILL:${id}` };
  }
  const CHESS = { statement: 'Plays chess' };

  it('lists every own topic and asks for new angles, while a first run keeps the names-the-fact filter', async () => {
    const existingTopics = ['chess world championship', 'Poland news'];
    const more = buildTopicUserMessage({ fact: CHESS, existingTopics, append: true, deps: seq('[]') });
    expect(more).toContain('Poland news');
    expect(more).toContain(APPEND_BRIEF);
    const first = buildTopicUserMessage({ fact: CHESS, existingTopics, deps: seq('[]') });
    expect(first).not.toContain('Poland news');
    expect(first).not.toContain(APPEND_BRIEF);
  });

  it('re-asks once naming the repeats, then stops', async () => {
    const deps = seq('["chess world championship"]', '["Chess World Championship"]');
    const out = await generateTopicsForFact({ fact: CHESS, skillId: 'topics/interest', append: true, existingTopics: ['chess world championship'], deps });
    expect(deps.callModel).toHaveBeenCalledTimes(2);
    expect(deps.callModel.mock.calls[1][0].messages[0].content).toMatch(/only repeated:\n- chess world championship/);
    expect(out.topics).toEqual([]);
  });

  it('an empty answer gets the same one re-ask, not the empty ladder', async () => {
    const deps = seq('[]', '["chess engine research"]');
    const out = await generateTopicsForFact({ fact: CHESS, skillId: 'topics/interest', append: true, deps });
    expect(deps.callModel).toHaveBeenCalledTimes(2);
    expect(out.topics).toEqual(['chess engine research']);
  });

  it('a reworded own or declined topic is a repeat, and a run with one new topic does not re-ask', async () => {
    const deps = seq('["chess world championship 2027", "chess boxing bans", "FIDE rating rules"]');
    const out = await generateTopicsForFact({
      fact: CHESS, skillId: 'topics/interest', append: true,
      existingTopics: ['chess world championship'], declinedTopics: ['Chess boxing bans'], deps,
    });
    expect(deps.callModel).toHaveBeenCalledTimes(1);
    expect(out.topics).toEqual(['FIDE rating rules']);
  });

  it('does not spend a place on "<home> news" when the fact has it already', async () => {
    const out = await generateTopicsForFact({
      fact: { statement: 'Lives in De Pijp, Amsterdam' }, skillId: 'topics/residence', append: true, ceiling: 2,
      existingTopics: ['De Pijp news'], deps: seq('["Amsterdam ferry timetable", "Dutch pension age"]'),
    });
    expect(out.topics).toEqual(['Amsterdam ferry timetable', 'Dutch pension age']);
  });

  it('a transport error is not re-asked', async () => {
    const callModel = jest.fn(async (_req: Req) => ({ ...res(''), error: 'timeout' }));
    await generateTopicsForFact({ fact: CHESS, append: true, deps: { callModel, loadSkill: (id: string) => id } });
    expect(callModel).toHaveBeenCalledTimes(1);
  });
});

describe('the guideline follows what the attribute means', () => {
  it.each([
    ['location: residence', 'topics/residence'],
    ['location: neighborhood/area, city, and country (preserve specifics)', 'topics/residence'],
    ['profession: job', 'topics/profession'],
    ['profession: job role and industry', 'topics/profession'],
    ['background: origin', 'topics/origin'],
    ['background: country of origin', 'topics/origin'],
    ['background: expat in country of residence', 'topics/origin'],
    ['background: languages', 'topics/generic'],
    ['family: status', 'topics/family'],
    ['family: children', 'topics/family'],
    ['parents_location: where parents live', 'topics/family'],
    ['property: home', 'topics/generic'],
    ['finance: mortgage', 'topics/generic'],
    ['finance: investing', 'topics/generic'],
    ['interest: sport', 'topics/interest'],
    ['interest: topic', 'topics/interest'],
    ['lifestyle: exercise', 'topics/interest'],
    ['lifestyle: diet', 'topics/generic'],
    ['lifestyle: transport', 'topics/generic'],
    ['community: volunteering', 'topics/generic'],
    ['concern: employment', 'topics/generic'],
    ['education: plans', 'topics/generic'],
    ['concern: environment', 'topics/generic'],
    ['travel: frequent', 'topics/generic'],
    ['frequent_destinations: frequent travel', 'topics/generic'],
    ['teams_following', 'topics/interest'],
    ['sports_playing', 'topics/interest'],
    ['hobbies', 'topics/interest'],
    ['topics: general interests', 'topics/interest'],
  ])('%s -> %s', (attribute, skill) => {
    expect(topicSkillForAttribute(attribute)).toBe(skill);
  });
});

describe('the exclusion list is a dedupe list, never a source of subjects', () => {
  it('drops an existing topic that shares no word with this fact', () => {
    const msg = buildTopicUserMessage({
      fact: { statement: 'Child attends a bilingual primary school' },
      existingTopics: ['Poland news', 'Bilingual schooling', 'Polish community events'],
      declinedTopics: [],
      deps: { callModel: jest.fn() },
    });
    expect(msg).not.toMatch(/Poland|Polish/);
    expect(msg).toContain('Bilingual schooling');
  });

  it('phrases the block as a dedupe list', () => {
    const msg = buildTopicUserMessage({
      fact: FACT,
      existingTopics: ['Alkmaar cheese market'],
      declinedTopics: ['alkmaar weather'],
      deps: { callModel: jest.fn() },
    });
    expect(msg).toMatch(/Already covered, do not repeat these \(a dedupe list, not a hint about the person\)/);
    expect(msg).not.toMatch(/existing topics/i);
  });

  it('declined topics are still passed whatever their words: the veto needs them', () => {
    const msg = buildTopicUserMessage({
      fact: FACT, existingTopics: [], declinedTopics: ['Poland news'], deps: { callModel: jest.fn() },
    });
    expect(msg).toContain('Poland news');
  });
});

describe('the Place line and place capitalization', () => {
  const fact = (places?: string) => ({ statement: 'Interested in water supply', ...(places ? { places } : {}) });
  const msg = (places?: string) => buildTopicUserMessage({ fact: fact(places), deps: { callModel: jest.fn() } } as never);

  it('adds a Place line only when places are set', () => {
    expect(msg('Bhopal, Madhya Pradesh, India')).toContain('Place: Bhopal, Madhya Pradesh, India');
    expect(msg()).not.toContain('Place:');
  });

  it('capitalizes whole-word place names only', () => {
    expect(capitalizePlaceNames(['bhopal water cuts', 'bhopali food', 'the european union rules', 'india tax'], 'Bhopal, Madhya Pradesh, India; the European Union'))
      .toEqual(['Bhopal water cuts', 'bhopali food', 'the European Union rules', 'India tax']);
    expect(capitalizePlaceNames(['world cup news'], 'anywhere in the world')).toEqual(['world cup news']);
    expect(capitalizePlaceNames(['x'], null)).toEqual(['x']);
  });

  it('applies it to the generated topics', async () => {
    const deps = depsReturning('["bhopal water cuts"]');
    const out = await generateTopicsForFact({ fact: fact('Bhopal, Madhya Pradesh, India'), deps });
    expect(out.topics).toEqual(['Bhopal water cuts']);
  });
});

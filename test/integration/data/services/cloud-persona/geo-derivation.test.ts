// The recurring geo sweep: a deterministic first pass that writes `locations`, and names-only model
// calls that decide each due fact's PLACE (and, when the fact names the place itself, a location).
// Real in-memory DB, real location, fact and change-log services, the account call through MSW, the
// model through the gateway mock (real E2EE).
//
// The no-churn contract is first-class here: a fact is sent only when its place is due, a user's place
// is never sent, and two runs over an unchanged persona send and write nothing.
import { addFact, deleteAllFacts, getFacts, markFactPlacesWrong, patchMetadata, setFactPlaces } from '@/lib/database/services/fact-service';
import { GEO_SWEEP_COOLDOWN_MS, runGeoDerivationSweep } from '@/lib/database/services/geo-derivation-service';
import * as locationService from '@/lib/database/services/location-service';
import { deleteUserLocation } from '@/lib/database/services/location-persona-actions';
import { getRecent } from '@/lib/database/services/persona-change-log-service';
import { getSetting, setSetting } from '@/lib/database/services/setting-service';
import * as topicReplacement from '@/lib/database/services/topic-replacement-service';
import {
  advanceUntilDone,
  gatewayCalls,
  mockGateway,
  mockGql,
  mockGqlError,
  server,
  testHost,
  useFakeClock,
} from '@/test/helpers';
import type { GatewayCall } from '@/test/helpers';

import { DAY, T0, quietLogger, resetCloudPersonaMemory, setMode, systemMessage, userMessage } from './support';
import { SCORING_HEAD } from '@/test/helpers/models';
import { seedOlderPlace } from '@/test/helpers/older-place';

const AMSTERDAM = 'Lives in Amsterdam, Netherlands';
const BANGALORE = 'Works at a startup in Bangalore';
const PENSION = 'Pensioner';
const CLIMATE = 'Follows climate science';
const LONDON = 'Daughter studies in London';
const LAST_RUN = 'geo_derivation_last_run_at';
const FINGERPRINT = 'geo_derivation_fact_fingerprint';

let logs: ReturnType<typeof quietLogger>;

type Named = { level: string; country?: string; region?: string; city?: string; bloc?: string; named?: boolean };
/** A model that answers by statement: every `[id] statement` line containing a key gets that answer. */
const placesModel = (answers: Record<string, Named>) => (call: GatewayCall) => {
  const rows = userMessage(call)
    .split('\n')
    .flatMap((line) => {
      const m = /^\[([^\]]+)\] (.*)$/.exec(line);
      const key = m && Object.keys(answers).find((k) => m[2].includes(k));
      return m && key ? [{ id: m[1], ...answers[key] }] : [];
    });
  return JSON.stringify({ facts: rows });
};
const ANSWERS: Record<string, Named> = {
  Amsterdam: { level: 'country', country: 'Netherlands', named: true },
  // An answer finer than a country, as an older prompt allowed: stored as its country.
  Bangalore: { level: 'city', country: 'India', region: 'Karnataka', city: 'Bangalore', named: true },
  Pensioner: { level: 'country', country: 'Netherlands', named: false },
  climate: { level: 'anywhere' },
  London: { level: 'country', country: 'United Kingdom', named: true },
};

beforeEach(async () => {
  logs = quietLogger();
  resetCloudPersonaMemory();
  useFakeClock(T0);
  server.use(...mockGateway(() => '{"facts":[]}'));
});
afterEach(() => {
  logs.restore();
  jest.restoreAllMocks();
});

const sweep = (opts: Parameters<typeof runGeoDerivationSweep>[0] = { now: T0 }) => advanceUntilDone(runGeoDerivationSweep(opts));
const facts = async (...statements: string[]) => Promise.all(statements.map((s) => addFact(s)));
const locations = async () =>
  (await locationService.getAll()).map((l) => ({
    countryCode: l.countryCode,
    city: l.city,
    role: l.role,
    weight: l.weight,
    provenance: l.provenance,
  }));
/** A place as older builds stored it (city, role, weight); nothing writes one any more. */
const storedPlace = async (input: Parameters<typeof seedOlderPlace>[0], weight: number) => seedOlderPlace({ ...input, weight });
const meta = async (id: string) => ((await getFacts()).find((f) => f.id === id)?.metadata ?? {}) as Record<string, unknown>;
const placesOf = async (id: string) => (await meta(id)).places;
const sentLines = (calls = gatewayCalls()) => calls.flatMap((c) => userMessage(c).split('\n').filter((l) => l.startsWith('[')));

describe('without Mera AI access', () => {
  afterEach(() => {
    delete testHost.meraAiAllowed;
  });

  it('is an ordinary skip: no model call, no location, no stamp, topics unchanged', async () => {
    await facts(AMSTERDAM);
    const regenerate = jest.spyOn(topicReplacement, 'regenerateTopicsForFact');
    testHost.meraAiAllowed = () => false;

    const res = await sweep({ now: T0, force: true });

    expect(res).toMatchObject({ ran: false, reason: 'no_ai_access' });
    expect(gatewayCalls()).toEqual([]);
    expect(await locations()).toEqual([]);
    expect(await getSetting(LAST_RUN)).toBeNull();
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('runs as before once access begins', async () => {
    await facts(AMSTERDAM);
    testHost.meraAiAllowed = () => false;
    await sweep({ now: T0, force: true });
    testHost.meraAiAllowed = () => true;
    expect(await sweep({ now: T0, force: true })).toMatchObject({ ran: true, added: 1 });
  });
});

describe('the deterministic pass and the location write', () => {
  it('adds a derived country with provenance llm and a change-log row naming the source fact', async () => {
    const [fact] = await facts(AMSTERDAM);

    const res = await sweep();

    expect(res).toMatchObject({ ran: true, added: 1 });
    expect(await locations()).toEqual([{ countryCode: 'NL', city: null, role: 'place', weight: 0.5, provenance: 'llm' }]);
    const [location] = await locationService.getAll();
    expect(location.sourceFactId).toBe(fact.id);
    const log = (await getRecent()).filter((r) => r.actionType === 'add_location');
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ source: 'llm', summary: 'Detected location: NL' });
    expect(JSON.parse(log[0].actionJson)).toEqual({
      targetId: location.id,
      city: null,
      countryCode: 'NL',
      sourceFactId: fact.id,
    });
    expect(await getSetting(LAST_RUN)).toBe(String(T0));
    expect(await getSetting(FINGERPRINT)).toMatch(/^1:/);
  });

  it('never touches a hand-added place, whatever the facts say', async () => {
    await storedPlace({ countryCode: 'NL', city: 'Amsterdam', role: 'interest', provenance: 'user' }, 0.2);
    await facts(AMSTERDAM);

    expect(await sweep()).toMatchObject({ ran: true, added: 0 });
    expect(await locations()).toEqual([{ countryCode: 'NL', city: 'Amsterdam', role: 'interest', weight: 0.2, provenance: 'user' }]);
  });

  it('a residence in a country the reader already gave adds no second row and leaves theirs unlinked', async () => {
    const own = await storedPlace({ countryCode: 'US', city: null, role: 'home', provenance: 'user' }, 1);
    await facts('I live in Manhattan, New York');
    server.use(...mockGateway(placesModel({ Manhattan: { level: 'city', country: 'United States', region: 'New York', city: 'New York', named: true } })));

    await sweep();

    expect(await locations()).toEqual([{ countryCode: 'US', city: null, role: 'home', weight: 1, provenance: 'user' }]);
    expect((await locationService.getAll())[0].sourceFactId).toBeNull();
    expect(own.id).toBe((await locationService.getAll())[0].id);
  });

  it('a city the fact names is stored as its country, on the fact and as a row with no role', async () => {
    const [friend] = await facts('My friend lives in De Pijp, Amsterdam');
    server.use(...mockGateway(placesModel({ 'De Pijp': { level: 'city', country: 'Netherlands', region: 'North Holland', city: 'De Pijp', named: true } })));

    await sweep();

    expect(await placesOf(friend.id)).toEqual(['NL']);
    expect(await locations()).toEqual([{ countryCode: 'NL', city: null, role: 'place', weight: 0.5, provenance: 'llm' }]);
  });

  it('a place the reader removed is not derived again, even though its removal made the fact due', async () => {
    await facts('I live in Amsterdam, Netherlands');
    await sweep();
    const [row] = await locationService.getAll();
    await deleteUserLocation({ id: row.id, city: row.city, countryCode: row.countryCode });
    await facts('I use public transport in Amsterdam, Netherlands');

    await sweep({ now: T0 + DAY * 2, force: true });

    expect(await locations()).toEqual([]);
  });

  it('a removal an older build stored under a city key still keeps its country out', async () => {
    await setSetting('removed_places', JSON.stringify(['NL|amsterdam']));
    await facts('I live in Amsterdam, Netherlands');

    await sweep();

    expect(await locations()).toEqual([]);
  });

  it('leaves an older derived row and its stored weight alone, with no change-log row', async () => {
    await storedPlace({ countryCode: 'NL', city: 'Amsterdam', role: 'interest', provenance: 'migration' }, 0.4);
    await facts(AMSTERDAM);

    const res = await sweep();
    expect(res).toMatchObject({ ran: true, added: 0 });
    expect(res).not.toHaveProperty('reweighted');
    expect(await locations()).toEqual([{ countryCode: 'NL', city: 'Amsterdam', role: 'interest', weight: 0.4, provenance: 'migration' }]);
    expect((await getRecent()).filter((r) => r.actionType === 'add_location')).toEqual([]);
  });

  it('one failing write does not abort the rest: the other country lands and both guards are stamped', async () => {
    await facts(AMSTERDAM, 'Follows Brazilian football');
    server.use(mockGql('AllCountries', { allCountries: ['NLD', 'BRA'] }));
    const spy = jest.spyOn(locationService, 'upsertLocation').mockRejectedValueOnce(new Error('db locked'));

    const res = await sweep();
    spy.mockRestore();

    expect(res).toMatchObject({ ran: true, added: 1 });
    expect(await locations()).toHaveLength(1);
    expect(logs.captureException.mock.calls[0][1]).toMatchObject({
      tags: { service: 'geo-derivation-service', method: 'executeSweep.apply.add' },
    });
    expect(await getSetting(LAST_RUN)).toBe(String(T0));
  });
});

describe('fact places: names in, codes stored', () => {
  it('places every fact, logs each change as llm, keeps first-fill topics, and adds a location only for a named place', async () => {
    const [pension, climate, london] = await facts(PENSION, CLIMATE, LONDON);
    server.use(mockGql('AllCountries', { allCountries: ['GBR', 'NLD'] }));
    server.use(...mockGateway(placesModel(ANSWERS)));
    const regen = jest.spyOn(topicReplacement, 'regenerateTopicsForFact');

    const res = await sweep();

    expect(res).toMatchObject({ ran: true, placed: 3, regenerated: 0, added: 1 });
    const calls = gatewayCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ route: 'batch', model: SCORING_HEAD, stream: false });
    expect(systemMessage(calls[0])).toContain('never as a code');
    expect(systemMessage(calls[0])).not.toMatch(/"(city|region|role)"/);
    expect(userMessage(calls[0])).not.toMatch(/\b(GB|NL|IN)\b/);
    expect(await placesOf(pension.id)).toEqual(['NL']);
    expect(await placesOf(climate.id)).toEqual(['GLOBAL']);
    expect(await placesOf(london.id)).toEqual(['GB']);
    expect(await meta(pension.id)).toMatchObject({ places_by: 'sweep', places_topics_for: ['NL'] });
    const rows = (await getRecent()).filter((r) => r.actionType === 'set_fact_places');
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.source === 'llm')).toBe(true);
    expect(await locations()).toEqual([{ countryCode: 'GB', city: null, role: 'place', weight: 0.5, provenance: 'llm' }]);
    expect(regen).not.toHaveBeenCalled();
  });

  it('writes a place the server has no feeds for, but no location for it', async () => {
    const [bangalore] = await facts(BANGALORE);
    server.use(mockGql('AllCountries', { allCountries: ['NLD'] }));
    server.use(...mockGateway(placesModel(ANSWERS)));

    await sweep();

    expect(await placesOf(bangalore.id)).toEqual(['IN']);
    expect(await locations()).toEqual([]);
  });

  it('NO CHURN: a second run over an unchanged persona sends nothing and writes nothing', async () => {
    await facts(PENSION, CLIMATE, 'Collects stamps');
    server.use(...mockGateway(placesModel(ANSWERS))); // stamps gets no answer
    await sweep({ now: T0 });
    const calls = gatewayCalls().length;
    const logRows = (await getRecent()).length;

    const again = await sweep({ now: T0 + 2 * DAY });

    expect(again).toMatchObject({ ran: false, reason: 'unchanged' });
    expect(gatewayCalls()).toHaveLength(calls);
    expect(await getRecent()).toHaveLength(logRows);
  });

  it('re-sends only the edited fact', async () => {
    const [pension] = await facts(PENSION, CLIMATE);
    server.use(...mockGateway(placesModel(ANSWERS)));
    await sweep({ now: T0 });
    const before = gatewayCalls().length;

    const [added] = await facts('Follows Dutch politics');
    await sweep({ now: T0 + 2 * DAY });

    const lines = sentLines(gatewayCalls().slice(before));
    expect(lines).toEqual([`[${added.id}] Follows Dutch politics`]);
    expect(lines.some((l) => l.includes(pension.id))).toBe(false);
  });

  it('never sends or overwrites a place the reader set', async () => {
    const [mine] = await facts(PENSION);
    await advanceUntilDone(setFactPlaces(mine.id, ['IN'], 'user', { regenerate: false }));
    server.use(...mockGateway(placesModel(ANSWERS)));

    await sweep();

    expect(sentLines()).toEqual([]);
    expect(await placesOf(mine.id)).toEqual(['IN']);
  });

  it('a wrong-place mark re-sends the fact naming the rejected place; a new answer replaces it', async () => {
    const [pension] = await facts(PENSION);
    server.use(...mockGateway(placesModel(ANSWERS)));
    await sweep({ now: T0 });
    await markFactPlacesWrong(pension.id);
    server.use(...mockGateway(placesModel({ Pensioner: { level: 'country', country: 'India' } })));

    await sweep({ now: T0 + 2 * DAY });

    expect(sentLines(gatewayCalls().slice(1))).toEqual([
      `[${pension.id}] ${PENSION} (the reader said this place is wrong: Netherlands)`,
    ]);
    expect(await placesOf(pension.id)).toEqual(['IN']);
    expect((await meta(pension.id)).places_wrong).toBeUndefined();
  });

  it('a repeated rejected answer clears the place (unknown), so the location rule leaves the fact alone', async () => {
    const [pension] = await facts(PENSION);
    server.use(...mockGateway(placesModel(ANSWERS)));
    await sweep({ now: T0 });
    await markFactPlacesWrong(pension.id);

    await sweep({ now: T0 + 2 * DAY });

    expect(await placesOf(pension.id)).toEqual([]);
    expect((await meta(pension.id)).places_wrong).toBeUndefined();
  });

  it('sends 10 facts per call and at most 40 per sweep; the rest go next sweep', async () => {
    await facts(...Array.from({ length: 45 }, (_, i) => `Collects stamps number ${i}`));

    await sweep({ now: T0 });
    expect(gatewayCalls()).toHaveLength(4);
    expect(sentLines()).toHaveLength(40);

    await sweep({ now: T0 + 2 * DAY });
    expect(sentLines(gatewayCalls().slice(4))).toHaveLength(5);
  });

  it('a failed call writes no place and stamps nothing, so the facts are sent again', async () => {
    const [pension] = await facts(PENSION);
    server.use(...mockGateway(() => ({ status: 400, body: { error: 'refused' } })));

    await sweep({ now: T0 });

    expect(await meta(pension.id)).toEqual({});
    expect(await getSetting(LAST_RUN)).toBeNull();
    server.use(...mockGateway(placesModel(ANSWERS)));
    await sweep({ now: T0 + 1000 });
    expect(await placesOf(pension.id)).toEqual(['NL']);
  });

  it('a reply that is not a place list writes no place but settles the facts', async () => {
    const [pension] = await facts(PENSION);
    server.use(...mockGateway(() => 'Somewhere in India, probably.'));

    await sweep({ now: T0 });

    expect(await placesOf(pension.id)).toBeUndefined();
    expect(typeof (await meta(pension.id)).places_source).toBe('string');
    expect(await sweep({ now: T0 + 2 * DAY })).toMatchObject({ ran: false, reason: 'unchanged' });
  });
});

describe('topic regeneration for moved places', () => {
  it('regenerates facts whose place moved, at most 3 per sweep', async () => {
    const moved = await facts(...Array.from({ length: 4 }, (_, i) => `Pensioner number ${i}`));
    server.use(...mockGateway(placesModel(ANSWERS)));
    await sweep({ now: T0 });
    for (const f of moved) await markFactPlacesWrong(f.id);
    server.use(...mockGateway(placesModel({ Pensioner: { level: 'country', country: 'India' } })));
    const regen = jest
      .spyOn(topicReplacement, 'regenerateTopicsForFact')
      .mockResolvedValue({ ok: true, minted: 1, retired: 1, floorHeld: false });

    expect(await sweep({ now: T0 + 2 * DAY })).toMatchObject({ placed: 4, regenerated: 3 });
    expect(regen).toHaveBeenCalledTimes(3);
  });
});

describe('guards', () => {
  it('skips inside the 24h cooldown (no model, no write, no stamp), and runs once it has elapsed', async () => {
    await facts(AMSTERDAM);
    await setSetting(LAST_RUN, String(T0 - 1000));

    expect(await sweep({ now: T0 })).toMatchObject({ ran: false, reason: 'cooldown' });
    expect(await locations()).toEqual([]);
    expect(await getSetting(LAST_RUN)).toBe(String(T0 - 1000));

    await setSetting(LAST_RUN, String(T0 - GEO_SWEEP_COOLDOWN_MS - 1));
    expect(await sweep({ now: T0 })).toMatchObject({ ran: true, added: 1 });
  });

  it('skips with no facts', async () => {
    expect(await sweep()).toMatchObject({ ran: false, reason: 'no_facts' });
    expect(await getSetting(LAST_RUN)).toBeNull();
  });

  it('a fingerprint frozen by a cleared profile does not stop the same city being derived again', async () => {
    await facts(AMSTERDAM);
    await sweep({ now: T0 });
    await deleteAllFacts();
    expect(await sweep({ now: T0, force: true })).toMatchObject({ ran: false, reason: 'no_facts' });
    expect(await getSetting(FINGERPRINT)).not.toBeNull();

    await facts(AMSTERDAM);
    expect(await sweep({ now: T0, force: true })).toMatchObject({ ran: true, added: 1 });
  });

  it('`force` bypasses the cooldown but not the no-churn check; a changed fact set runs again', async () => {
    await facts(AMSTERDAM, BANGALORE);
    expect((await sweep({ now: T0 })).ran).toBe(true);
    const callsAfterFirst = gatewayCalls().length;

    expect(await sweep({ now: T0 + 10, force: true })).toMatchObject({ ran: false, reason: 'unchanged' });
    expect(gatewayCalls()).toHaveLength(callsAfterFirst);

    await facts('Follows Brazilian football');
    expect((await sweep({ now: T0 + 20, force: true })).ran).toBe(true);
    expect(await getSetting(LAST_RUN)).toBe(String(T0 + 20));
  });

  it('serialises concurrent callers onto ONE run', async () => {
    await facts(AMSTERDAM, BANGALORE);

    const [a, b] = await advanceUntilDone(
      Promise.all([runGeoDerivationSweep({ now: T0 }), runGeoDerivationSweep({ now: T0 })]),
    );

    expect(a).toBe(b);
    expect(gatewayCalls()).toHaveLength(1);
  });

  it('a forced caller during a run gets one run after it, shared, which sends nothing when nothing changed', async () => {
    await facts(AMSTERDAM, BANGALORE);

    const [first, b, c] = await advanceUntilDone(
      Promise.all([
        runGeoDerivationSweep({ now: T0 }),
        runGeoDerivationSweep({ now: T0, force: true }),
        runGeoDerivationSweep({ now: T0, force: true }),
      ]),
    );

    expect(first.ran).toBe(true);
    expect(b).toBe(c);
    expect(b).toMatchObject({ ran: false, reason: 'unchanged' });
    expect(gatewayCalls()).toHaveLength(1);
  });

  it('falls back to the full ISO set for locations when the allowed-country call fails', async () => {
    await facts(BANGALORE);
    server.use(mockGqlError('AllCountries', 'INTERNAL_SERVER_ERROR', { httpStatus: 500 }));
    server.use(...mockGateway(placesModel(ANSWERS)));

    expect(await sweep()).toMatchObject({ ran: true, added: 1 });
    expect(await locations()).toEqual([{ countryCode: 'IN', city: null, role: 'place', weight: 0.5, provenance: 'llm' }]);
  });
});

describe('on-device mode', () => {
  it('never sends a fact to the gateway and writes no place, yet still applies what the first pass places', async () => {
    const [amsterdam] = await facts(AMSTERDAM, 'My sister just started at a lab there');
    await setMode('on-device');

    const res = await sweep();

    expect(res).toMatchObject({ ran: true, added: 1, placed: 0 });
    expect(gatewayCalls()).toHaveLength(0);
    expect(await placesOf(amsterdam.id)).toBeUndefined();
  });

  it('sends nothing when only the persisted row says on-device: the cloud entry point refuses', async () => {
    await facts(AMSTERDAM, BANGALORE);
    await setSetting('mera_processing_mode', 'ON_DEVICE'); // the store still holds its cloud default

    expect(await sweep()).toMatchObject({ ran: true, added: 1 });
    expect(gatewayCalls()).toHaveLength(0);
  });
});

// both guards are stamped only after the model ran, so what the first pass could not place is
// retried by the next sweep (an on-device or refused sweep stamps neither).
describe('a derivation that could not ask the model is retried later', () => {
  it('a refused derivation does not arm the cooldown', async () => {
    await facts(BANGALORE);
    server.use(...mockGateway(() => ({ status: 400, body: { error: 'refused' } })));
    await sweep({ now: T0 });
    server.use(...mockGateway(placesModel(ANSWERS)));

    expect(await sweep({ now: T0 + 2 * DAY })).toMatchObject({ ran: true, added: 1 });
  });

  it('an on-device derivation leaves the unplaced facts for the cloud', async () => {
    await facts(BANGALORE);
    await setMode('on-device');
    await sweep({ now: T0 });
    await setMode('cloud');
    server.use(...mockGateway(placesModel(ANSWERS)));

    expect(await sweep({ now: T0 + 2 * DAY })).toMatchObject({ ran: true, added: 1 });
  });
});

describe('places become countries only, once per fact', () => {
  const older = async (statement: string, metadata: Record<string, unknown>) => {
    const fact = await addFact(statement);
    await advanceUntilDone(patchMetadata(fact.id, metadata));
    return fact;
  };

  it('collapses every older region or city to its country, the reader\'s own choices too, with no change-log row or regeneration', async () => {
    const sweepMade = await older('Worried about water cuts', { places: ['IN|Madhya Pradesh|Bhopal'], places_by: 'sweep', places_topics_for: ['IN|Madhya Pradesh|Bhopal'] });
    const mine = await older('State government jobs', { places: ['IN|Madhya Pradesh', 'NL'], places_by: 'user' });
    const chat = await older('Daughter studies in London', { places: ['GB||London'], places_by: 'chat' });
    const regen = jest.spyOn(topicReplacement, 'regenerateTopicsForFact');

    await sweep();

    expect(await placesOf(sweepMade.id)).toEqual(['IN']);
    expect(await placesOf(mine.id)).toEqual(['IN', 'NL']);
    expect(await placesOf(chat.id)).toEqual(['GB']);
    expect((await meta(mine.id)).places_by).toBe('user');
    expect((await getRecent()).filter((r) => r.actionType === 'set_fact_places')).toEqual([]);
    expect(regen).not.toHaveBeenCalled();
  });

  it('collapses on an on-device phone too, with no model call', async () => {
    await setMode('on-device');
    const fact = await older('Worried about water cuts', { places: ['IN|Madhya Pradesh|Bhopal'], places_by: 'sweep' });

    await sweep();

    expect(await placesOf(fact.id)).toEqual(['IN']);
    expect(gatewayCalls()).toEqual([]);
  });

  it('re-decides once in the cloud a fact the older sweep placed, then leaves it alone', async () => {
    const pension = await older(PENSION, { places: ['NL'], places_by: 'sweep', places_source: 'p1:abc' });
    server.use(...mockGateway(placesModel({ Pensioner: { level: 'country', country: 'India' } })));

    await sweep({ now: T0 });
    expect(sentLines()).toEqual([`[${pension.id}] ${PENSION}`]);
    expect(await placesOf(pension.id)).toEqual(['IN']);

    expect(await sweep({ now: T0 + 2 * DAY })).toMatchObject({ ran: false, reason: 'unchanged' });
    expect(gatewayCalls()).toHaveLength(1);
  });

  it('nothing is collapsed on a paired phone: the pod decides its own places', async () => {
    const fact = await older('Worried about water cuts', { places: ['IN|Madhya Pradesh|Bhopal'], places_by: 'sweep' });
    testHost.podCommand = async () => undefined;
    try {
      expect(await sweep()).toMatchObject({ ran: false, reason: 'paired' });
    } finally {
      delete testHost.podCommand;
    }
    expect(await placesOf(fact.id)).toEqual(['IN|Madhya Pradesh|Bhopal']);
    expect(gatewayCalls()).toEqual([]);
  });

  it('nothing is collapsed without Mera AI access', async () => {
    const fact = await older('Worried about water cuts', { places: ['IN|Madhya Pradesh|Bhopal'], places_by: 'sweep' });
    testHost.meraAiAllowed = () => false;
    try {
      expect(await sweep()).toMatchObject({ ran: false, reason: 'no_ai_access' });
    } finally {
      delete testHost.meraAiAllowed;
    }
    expect(await placesOf(fact.id)).toEqual(['IN|Madhya Pradesh|Bhopal']);
  });
});

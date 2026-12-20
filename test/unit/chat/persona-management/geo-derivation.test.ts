// geo-derivation — pure tier-1 rules, the tier-2 LLM contract, and the
// additive reconcile plan. The position rule (which resolver is allowed where)
// is the easiest thing to get wrong, so the ambiguity negatives are first-class
// cases here, not afterthoughts.

import {
  deriveCountriesFromFacts,
  buildFactPlacesRequest,
  decodeFactPlaces,
  selectFactsForPlaces,
  reconcileGeoPlan,
  type ExistingGeoRow,
  type GeoCandidate,
} from '@/lib/news-harness/persona-management/geo-derivation';
import { placesSourceHash } from '@/lib/news-harness/persona-management/fact-places';

const ALLOWED = new Set(['NL', 'IN', 'BR', 'US', 'DE', 'GB', 'KZ']);

function fact(id: string, statement: string) {
  return { id, statement };
}

function codesFor(statements: string[]): string[] {
  const { resolved } = deriveCountriesFromFacts(
    statements.map((s, i) => fact(`f${i}`, s)),
  );
  return resolved.map((r) => r.countryCode);
}

describe('deriveCountriesFromFacts — tier 1 positives', () => {
  it('resolves a comma-chained statement to its country only: no city, no role', () => {
    const { resolved, unresolved } = deriveCountriesFromFacts([
      fact('f1', 'Lives in Amsterdam, Netherlands'),
    ]);
    expect(unresolved).toHaveLength(0);
    expect(resolved).toEqual([{ countryCode: 'NL', sourceFactId: 'f1' }]);
  });

  it('resolves a full-ISO country the curated map does not carry, in a chain', () => {
    // Kazakhstan is absent from COUNTRY_CODES — the chain position is where
    // full-ISO matching is allowed.
    expect(codesFor(['Parents live in Almaty, Kazakhstan'])).toEqual(['KZ']);
  });

  it('resolves a preposition-anchored country with no comma chain', () => {
    expect(codesFor(['Works at a startup in Germany'])).toEqual(['DE']);
  });

  it('resolves an anchored country followed by trailing words', () => {
    expect(codesFor(['Moved to Kazakhstan last year'])).toEqual(['KZ']);
  });

  it('resolves a demonym in a free position', () => {
    const { resolved } = deriveCountriesFromFacts([
      fact('f1', 'Follows Brazilian football'),
    ]);
    expect(resolved).toEqual([{ countryCode: 'BR', sourceFactId: 'f1' }]);
  });

  it('keeps the curated colloquial overrides', () => {
    expect(codesFor(['Grew up in Holland'])).toEqual(['NL']);
    expect(codesFor(['Studied in the UK'])).toEqual(['GB']);
  });
});

describe('deriveCountriesFromFacts — the position rule (ambiguity guards)', () => {
  it('does NOT resolve JO from a person named Jordan', () => {
    const { resolved, unresolved } = deriveCountriesFromFacts([
      fact('f1', 'My friend Jordan moved to Austin'),
    ]);
    expect(resolved).toHaveLength(0);
    expect(unresolved.map((f) => f.id)).toEqual(['f1']);
  });

  it('does NOT resolve GE from the US state Georgia, even though it is anchored', () => {
    const { resolved, unresolved } = deriveCountriesFromFacts([
      fact('f1', 'Grew up in Georgia'),
    ]);
    expect(resolved).toHaveLength(0);
    expect(unresolved.map((f) => f.id)).toEqual(['f1']);
  });

  it('does not free-position scan the full ISO name set', () => {
    // "Austin" / "Chad" / "Turkey" only exist in the full ISO tables (or are
    // blocked outright), so none of these may produce a country.
    expect(codesFor(['Talked to Chad about the guinea pigs'])).toEqual([]);
    expect(codesFor(['Roasts a turkey every November'])).toEqual([]);
    expect(codesFor(['Sent the photos to us'])).toEqual([]);
  });

  it('drops demonym hits that are really about a language or cuisine', () => {
    expect(codesFor(['Loves Thai food'])).toEqual([]);
    expect(codesFor(['Taking Spanish lessons'])).toEqual([]);
  });

  it('sends a city-only fact to tier 2 rather than guessing', () => {
    // Full-ISO name matching cannot resolve a city; that is exactly what the
    // LLM tier is for.
    const { resolved, unresolved } = deriveCountriesFromFacts([
      fact('f1', 'Works at a startup in Bangalore'),
    ]);
    expect(resolved).toHaveLength(0);
    expect(unresolved.map((f) => f.id)).toEqual(['f1']);
  });

  it('skips blank statements without emitting anything', () => {
    const { resolved, unresolved } = deriveCountriesFromFacts([fact('f1', '   ')]);
    expect(resolved).toHaveLength(0);
    expect(unresolved).toHaveLength(0);
  });
});

describe('selectFactsForPlaces', () => {
  const stamped = (id: string, statement: string, extra: Record<string, unknown> = {}) => ({
    id,
    statement,
    metadata: { places: ['IN'], places_source: placesSourceHash(statement, 'IN'), ...extra },
  });

  it('takes unplaced, changed and wrong-marked facts, never a user choice', () => {
    const facts = [
      { id: 'new', statement: 'Pensioner', metadata: {} },
      stamped('same', 'Follows cricket'),
      { ...stamped('edited', 'Follows cricket'), statement: 'Follows hockey' },
      stamped('wrong', 'Water cuts', { places_wrong: true }),
      { id: 'mine', statement: 'Pensioner', metadata: { places_by: 'user' } },
    ];
    expect(selectFactsForPlaces(facts, 'IN')).toEqual(['new', 'edited', 'wrong']);
  });

  it('re-selects every fact when the reader\'s own country changes', () => {
    const facts = [stamped('a', 'Pensioner')];
    expect(selectFactsForPlaces(facts, 'IN')).toEqual([]);
    expect(selectFactsForPlaces(facts, 'NL')).toEqual(['a']);
  });

  it('re-selects once a fact placed by the older sweep (countries were not yet the rule)', () => {
    const facts = [{ id: 'old', statement: 'Pensioner', metadata: { places: ['IN|Madhya Pradesh|Bhopal'], places_source: 'p1:abc' } }];
    expect(selectFactsForPlaces(facts, 'IN')).toEqual(['old']);
  });
});

describe('buildFactPlacesRequest', () => {
  const req = buildFactPlacesRequest({
    batch: [
      { id: 'f1', statement: 'Pensioner', rejected: [] },
      { id: 'f2', statement: 'Worried about water cuts', rejected: ['IN'] },
    ],
    otherFacts: ['Lives in Bhopal', 'Pensioner'],
    readerCountries: ['IN', 'NL', 'in'],
  });

  it('names countries, own first, with no role, and never shows a code', () => {
    expect(req.prompt).toContain("Reader's countries:\n- India\n- Netherlands\n\n");
    expect(req.prompt).toContain('[f1] Pensioner\n');
    expect(req.prompt).toContain('[f2] Worried about water cuts (the reader said this place is wrong: India)');
    expect(req.prompt).not.toMatch(/\b(IN|GB|NL)\b/);
    expect(req.prompt).not.toMatch(/\((home|work|family|travel|interest)\)/);
    expect(req.systemPrompt).toContain('STRICT JSON');
    expect(req.systemPrompt).toContain('never as a code');
    expect(req.systemPrompt).not.toMatch(/"(city|region|role)"/);
  });
});

describe('decodeFactPlaces', () => {
  const batch = [
    { id: 'pension', statement: 'Pensioner', rejected: [] },
    { id: 'water', statement: 'Worried about water cuts', rejected: [] },
    { id: 'jobs', statement: 'State government jobs', rejected: [] },
    { id: 'climate', statement: 'Follows climate science', rejected: [] },
    { id: 'trade', statement: 'Works in EU trade law', rejected: [] },
    { id: 'daughter', statement: 'Daughter studies in London', rejected: [] },
  ];
  const reply = JSON.stringify({
    facts: [
      { id: 'pension', level: 'country', country: 'India', named: false },
      { id: 'water', level: 'city', country: 'India', region: 'Madhya Pradesh', city: 'Bhopal' },
      { id: 'jobs', level: 'region', country: 'India', region: 'Madhya Pradesh' },
      { id: 'climate', level: 'anywhere' },
      { id: 'trade', level: 'bloc', bloc: 'European Union' },
      { id: 'daughter', level: 'city', country: 'United Kingdom', city: 'London', named: true },
    ],
  });

  it('decodes the six plan examples to codes, a region or city as its country', () => {
    const out = decodeFactPlaces(`Sure!\n${reply}`, batch, ALLOWED);
    expect(Object.fromEntries(out.map((o) => [o.factId, o.places]))).toEqual({
      pension: ['IN'],
      water: ['IN'],
      jobs: ['IN'],
      climate: ['GLOBAL'],
      trade: ['EU'],
      daughter: ['GB'],
    });
  });

  it('makes a location candidate only when the fact names the place and the server has the country', () => {
    const out = decodeFactPlaces(reply, batch, ALLOWED);
    expect(out.filter((o) => o.location).map((o) => o.location)).toEqual([
      { countryCode: 'GB', sourceFactId: 'daughter' },
    ]);
    expect(decodeFactPlaces(reply, batch, new Set(['IN'])).some((o) => o.location)).toBe(false);
  });

  it('drops codes, unknown names, unknown and repeated ids; a rejected place decodes to none', () => {
    const out = decodeFactPlaces(
      JSON.stringify({
        facts: [
          { id: 'pension', level: 'country', country: 'IN' },
          { id: 'water', level: 'country', country: 'Narnia' },
          { id: 'nope', level: 'country', country: 'India' },
          { id: 'jobs', level: 'country', country: 'India' },
          { id: 'jobs', level: 'anywhere' },
          { id: 'trade', level: 'country', country: 'Germany' },
        ],
      }),
      [...batch.slice(0, 4), { id: 'trade', statement: 'Works in EU trade law', rejected: ['DE'] }],
      ALLOWED,
    );
    expect(out.map((o) => [o.factId, o.places])).toEqual([
      ['jobs', ['IN']],
      ['trade', []],
    ]);
  });

  it('a place rejected as a city is still rejected once answered as its country', () => {
    const out = decodeFactPlaces(
      JSON.stringify({ facts: [{ id: 'water', level: 'country', country: 'India', named: true }] }),
      [{ id: 'water', statement: 'Worried about water cuts', rejected: ['IN|Madhya Pradesh|Bhopal'] }],
      ALLOWED,
    );
    expect(out).toEqual([{ factId: 'water', places: [], location: null }]);
  });

  it('returns [] for prose, broken JSON or a missing array', () => {
    expect(decodeFactPlaces('I cannot help with that.', batch, ALLOWED)).toEqual([]);
    expect(decodeFactPlaces('{"facts":[', batch, ALLOWED)).toEqual([]);
    expect(decodeFactPlaces('{"locations":[]}', batch, ALLOWED)).toEqual([]);
  });
});

describe('reconcileGeoPlan', () => {
  const candidate = (over: Partial<GeoCandidate> = {}): GeoCandidate => ({
    countryCode: 'NL',
    sourceFactId: 'f1',
    ...over,
  });

  const row = (over: Partial<ExistingGeoRow> = {}): ExistingGeoRow => ({
    id: 'l1',
    countryCode: 'NL',
    provenance: 'llm',
    ...over,
  });

  it('adds a country that has no existing row', () => {
    const ops = reconcileGeoPlan([], [candidate()]);
    expect(ops).toEqual([{ kind: 'add', candidate: candidate() }]);
  });

  it('never emits a delete', () => {
    const ops = reconcileGeoPlan(
      [row({ id: 'l1', countryCode: 'FR', provenance: 'llm' })],
      [candidate({ countryCode: 'BR' })],
    );
    expect(ops.every((o) => o.kind === 'add')).toBe(true);
    expect(ops).toHaveLength(1);
  });

  it('emits ZERO ops against a provenance:user row', () => {
    expect(
      reconcileGeoPlan([row({ provenance: 'user' })], [candidate()]),
    ).toEqual([]);
  });

  it('emits ZERO ops against a provenance:feedback row', () => {
    expect(
      reconcileGeoPlan([row({ provenance: 'feedback' })], [candidate()]),
    ).toEqual([]);
  });

  it('leaves a user row alone even when another row for the same country is llm', () => {
    const ops = reconcileGeoPlan(
      [row({ id: 'l1', provenance: 'user' }), row({ id: 'l2', provenance: 'llm' })],
      [candidate()],
    );
    expect(ops).toEqual([]);
  });

  it('collapses duplicate candidates for one country to the first', () => {
    const ops = reconcileGeoPlan([], [
      candidate({ sourceFactId: 'f1' }),
      candidate({ sourceFactId: 'f2', countryCode: 'nl' }),
    ]);
    expect(ops).toEqual([{ kind: 'add', candidate: candidate({ sourceFactId: 'f1' }) }]);
  });

  it('matches existing rows on country regardless of case', () => {
    expect(reconcileGeoPlan([row({ countryCode: 'nl' })], [candidate()])).toEqual([]);
  });

  it('skips a country the reader removed', () => {
    expect(reconcileGeoPlan([], [candidate()], new Set(['NL|']))).toEqual([]);
  });
});

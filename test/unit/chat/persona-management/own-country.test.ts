import { ownCountry, ownCountryFirst } from '@/lib/news-harness/persona-management/fact-places';
import { CANONICAL_LOCATION_KEY } from '@/lib/mera-harness/core/combined-fact';

const fact = (id: string, statement: string, extra: Record<string, unknown> = {}) => ({ id, statement, ...extra });

describe('ownCountry', () => {
  it('reads the newest residence fact\'s first country place, a city place included', () => {
    const facts = [
      fact('old', 'Lives in Paris', { metadata: { places: ['FR'] }, createdAt: '2026-01-01T00:00:00Z' }),
      fact('new', 'Lives in Bhopal', { metadata: { places: ['GLOBAL', 'IN|Madhya Pradesh|Bhopal'] }, createdAt: '2026-06-01T00:00:00Z' }),
      fact('job', 'Works in Germany', { metadata: { places: ['DE'] }, createdAt: '2026-09-01T00:00:00Z' }),
    ];
    expect(ownCountry(facts, [{ countryCode: 'NL', provenance: 'user', city: null }])).toBe('IN');
  });

  it('knows a residence fact by its key as well as by "Lives in"', () => {
    const facts = [fact('h', 'Home: Amsterdam', { questionnaireAttribute: CANONICAL_LOCATION_KEY, metadata: { places: ['NL'] } })];
    expect(ownCountry(facts, [])).toBe('NL');
  });

  it('uses the row a residence fact made when the fact has no country place yet', () => {
    const facts = [fact('h', 'Lives in Lisbon')];
    expect(ownCountry(facts, [{ countryCode: 'pt', provenance: 'llm', sourceFactId: 'h' }])).toBe('PT');
  });

  it('falls back to the onboarding country, then null; never to a derived row or an older city row', () => {
    const rows = [
      { countryCode: 'FR', provenance: 'llm', city: null },
      { countryCode: 'IN', provenance: 'user', city: 'Bhopal' },
      { countryCode: 'nl', provenance: 'user', city: null },
    ];
    expect(ownCountry([fact('f', 'Follows cricket')], rows)).toBe('NL');
    expect(ownCountry([], rows.slice(0, 2))).toBeNull();
  });

  it('never takes an older family, work, travel or interest row for the onboarding country', () => {
    const rows = [
      { countryCode: 'IN', provenance: 'user', city: null, role: 'family' },
      { countryCode: 'ES', provenance: 'user', city: null, role: 'interest' },
      { countryCode: 'NL', provenance: 'user', city: null, role: 'place' },
    ];
    expect(ownCountry([], rows)).toBe('NL');
    expect(ownCountry([], rows.slice(0, 2))).toBeNull();
    expect(ownCountry([], [{ countryCode: 'de', provenance: 'user', city: null, role: 'home' }])).toBe('DE');
  });

  it('reads the newest residence statement itself when it has no places and no row of its own', () => {
    const facts = [
      fact('old', 'Lives in India', { metadata: { places: ['IN'] }, createdAt: '2026-01-01T00:00:00Z' }),
      fact('new', 'Lives in Berlin, Germany', { createdAt: '2026-06-01T00:00:00Z' }),
    ];
    const rows = [
      { countryCode: 'NL', provenance: 'user', city: null, role: 'place' },
      { countryCode: 'DE', provenance: 'llm', city: null, role: 'place', sourceFactId: 'parents' },
    ];
    expect(ownCountry(facts, rows)).toBe('DE');
    expect(ownCountry([facts[1]], rows.slice(0, 1))).toBe('DE');
  });
});

describe('ownCountryFirst', () => {
  it('lifts the own country\'s rows and keeps the rest in the order given', () => {
    const rows = ['FR', 'IN', 'DE', 'in'].map((countryCode) => ({ countryCode }));
    expect(ownCountryFirst(rows, 'IN').map((r) => r.countryCode)).toEqual(['IN', 'in', 'FR', 'DE']);
    expect(ownCountryFirst(rows, null).map((r) => r.countryCode)).toEqual(['FR', 'IN', 'DE', 'in']);
  });
});

// fact-places — the stored encoding, names in and out (never codes), and the
// matching helpers the location rule and the feedback menu build on.

import {
  blocNamedIn,
  collapseToCountries,
  countriesNamedIn,
  countryOnlyHome,
  hasSubCountryPlace,
  describeFactPlaces,
  factLineWithPlaces,
  factPlaces,
  factPlacesBy,
  normalizePlaces,
  parsePlace,
  placeFromNames,
  placesCoverCountry,
  placesSourceHash,
  suggestFactPlaceOptions,
  toCountryLevel,
} from '@/lib/news-harness/persona-management/fact-places';
import {
  mistakeFromContext,
  parseFeedbackAnswers,
} from '@/lib/news-harness/persona-management/feedback-digest';
import type { Bloc } from '@/lib/mera-harness/core/types';

const fact = (statement: string, metadata?: Record<string, unknown>) => ({ statement, metadata });
const EU_STUB = (b: Bloc) => (b === 'EU' ? ['DE', 'FR', 'NL'] : []);

describe('parse and normalize', () => {
  it('reads every level and rejects malformed values', () => {
    expect(parsePlace('GLOBAL')).toEqual({ level: 'global' });
    expect(parsePlace('EU')).toEqual({ level: 'bloc', bloc: 'EU' });
    expect(parsePlace('UK')).toEqual({ level: 'country', country: 'GB' });
    expect(parsePlace('IN')).toEqual({ level: 'country', country: 'IN' });
    expect(parsePlace('IN|Madhya Pradesh')).toEqual({ level: 'region', country: 'IN', region: 'Madhya Pradesh' });
    expect(parsePlace('IN|Madhya Pradesh|Bhopal')).toMatchObject({ level: 'city', city: 'Bhopal' });
    expect(parsePlace('GB||London')).toEqual({ level: 'city', country: 'GB', city: 'London' });
    for (const bad of ['in', 'XX', 'IND', 'IN|', 'IN||', 'IN|a|b|c', '', 'Narnia']) {
      expect(parsePlace(bad)).toBeNull();
    }
  });

  it('dedupes, drops junk and lets a specific place outrank GLOBAL', () => {
    expect(normalizePlaces(['IN', 'IN', 'junk', 3, 'UK'])).toEqual(['IN', 'GB']);
    expect(normalizePlaces(['GLOBAL', 'IN'])).toEqual(['IN']);
    expect(normalizePlaces(['GLOBAL'])).toEqual(['GLOBAL']);
  });

  it('collapses an older region or city to its country, keeping blocs and GLOBAL', () => {
    expect(toCountryLevel('IN|Madhya Pradesh|Bhopal')).toBe('IN');
    expect(toCountryLevel('GB||London')).toBe('GB');
    expect(toCountryLevel('IN|Madhya Pradesh')).toBe('IN');
    expect(toCountryLevel('EU')).toBe('EU');
    expect(collapseToCountries(['IN|Madhya Pradesh|Bhopal', 'IN', 'junk', 'NL|North Holland', 'EU'])).toEqual(['IN', 'NL', 'EU']);
    expect(collapseToCountries(['GLOBAL'])).toEqual(['GLOBAL']);
    expect(collapseToCountries(null)).toEqual([]);
    expect(hasSubCountryPlace(['IN', 'GB||London'])).toBe(true);
    expect(hasSubCountryPlace(['IN', 'EU', 'GLOBAL'])).toBe(false);
    expect(hasSubCountryPlace(undefined)).toBe(false);
  });

  it('reads places and places_by off fact metadata', () => {
    const f = fact('x', { places: ['IN', 'bad'], places_by: 'user' });
    expect(factPlaces(f)).toEqual(['IN']);
    expect(factPlacesBy(f)).toBe('user');
    expect(factPlaces(fact('x'))).toEqual([]);
    expect(factPlacesBy(fact('x', { places_by: 'robot' }))).toBeNull();
  });
});

describe('names, never codes', () => {
  it('describes each level in prose', () => {
    expect(describeFactPlaces(fact('a', { places: ['IN|Madhya Pradesh|Bhopal'] }))).toBe('Bhopal, Madhya Pradesh, India');
    expect(describeFactPlaces(fact('a', { places: ['EU'] }))).toBe('the European Union');
    expect(describeFactPlaces(fact('a', { places: ['GLOBAL'] }))).toBe('anywhere in the world');
    expect(describeFactPlaces(fact('a', { places: ['GB||London'] }))).toBe('London, United Kingdom');
    expect(describeFactPlaces(fact('a'))).toBeNull();
  });

  it('builds the prompt line', () => {
    expect(factLineWithPlaces(fact('Pensioner', { places: ['IN'] }))).toBe('Pensioner (news from: India)');
    expect(factLineWithPlaces(fact('Pensioner'))).toBe('Pensioner');
  });

  it('decodes model names to codes and refuses codes and unknowns', () => {
    expect(placeFromNames({ level: 'anywhere' })).toBe('GLOBAL');
    expect(placeFromNames({ level: 'bloc', bloc: 'European Union' })).toBe('EU');
    expect(placeFromNames({ level: 'bloc', bloc: 'United Kingdom' })).toBe('GB');
    expect(placeFromNames({ level: 'country', country: 'India' })).toBe('IN');
    expect(placeFromNames({ level: 'country', country: 'Netherlands' })).toBe('NL');
    expect(placeFromNames({ level: 'region', country: 'India', region: 'Madhya Pradesh' })).toBe('IN|Madhya Pradesh');
    expect(placeFromNames({ level: 'city', country: 'United Kingdom', city: 'London' })).toBe('GB||London');
    expect(placeFromNames({ level: 'country', country: 'IN' })).toBeNull();
    expect(placeFromNames({ level: 'country', country: 'Narnia' })).toBeNull();
    expect(placeFromNames({ level: 'region', country: 'India' })).toBeNull();
    expect(placeFromNames({ level: 'planet', country: 'India' })).toBeNull();
    // A part of a continent is never a subdivision.
    expect(placeFromNames({ level: 'region', country: 'Kenya', region: 'East Africa' })).toBe('Africa');
    expect(placeFromNames({ level: 'bloc', bloc: 'East Africa' })).toBe('Africa');
    expect(placeFromNames({ level: 'bloc', bloc: 'Middle Earth' })).toBeNull();
    expect(placeFromNames({ level: 'region', country: 'Netherlands', region: 'North Holland' })).toBe('NL|North Holland');
  });
});

describe('text matching', () => {
  it('finds countries by name, alias and demonym, proper nouns only', () => {
    expect(countriesNamedIn('Romanian pensions rise in Bucharest')).toEqual(['RO']);
    expect(countriesNamedIn('New Zealand and the US sign a deal')).toEqual(['NZ', 'US']);
    expect(countriesNamedIn('Holland beats Germany')).toEqual(['NL', 'DE']);
    expect(countriesNamedIn('one of us bought a turkey')).toEqual([]);
  });

  it('finds blocs, longest name first', () => {
    expect(blocNamedIn('European Union tariffs')).toEqual(['EU']);
    expect(blocNamedIn('EU and Asian markets')).toEqual(['EU', 'Asia']);
    expect(blocNamedIn('a new menu')).toEqual([]);
  });
});

describe('sweep bookkeeping and matching', () => {
  it('hashes the statement plus the reader\'s own country', () => {
    const h = placesSourceHash('Pensioner', 'IN');
    expect(placesSourceHash('Pensioner', 'in')).toBe(h);
    expect(placesSourceHash('Pensioner', 'NL')).not.toBe(h);
    expect(placesSourceHash('Pensioner', null)).not.toBe(h);
    expect(placesSourceHash('Retired', 'IN')).not.toBe(h);
    expect(h).toMatch(/^p2:/);
  });

  it('covers a country through GLOBAL, the country, a deeper level or a bloc', () => {
    expect(placesCoverCountry([], 'IN', EU_STUB)).toBeNull();
    expect(placesCoverCountry(['GLOBAL'], 'RO', EU_STUB)).toBe(true);
    expect(placesCoverCountry(['IN|Madhya Pradesh|Bhopal'], 'in', EU_STUB)).toBe(true);
    expect(placesCoverCountry(['IN'], 'RO', EU_STUB)).toBe(false);
    expect(placesCoverCountry(['EU'], 'NL', EU_STUB)).toBe(true);
    expect(placesCoverCountry(['EU'], 'US', EU_STUB)).toBe(false);
  });

  it('suggests the reader\'s countries in the order given, GLOBAL last, never a city or region', () => {
    const cityFact = fact('Water cuts', { places: ['IN|Madhya Pradesh|Bhopal'] });
    expect(suggestFactPlaceOptions(cityFact, [{ countryCode: 'IN' }, { countryCode: 'nl' }, { countryCode: 'IN' }]).map((o) => [o.place, o.label])).toEqual([
      ['IN', 'India'],
      ['NL', 'Netherlands'],
      ['GLOBAL', 'Anywhere'],
    ]);
    expect(suggestFactPlaceOptions(fact('Pensioner'), [{ countryCode: 'IN' }]).map((o) => o.place)).toEqual(['IN', 'GLOBAL']);
    expect(suggestFactPlaceOptions(fact('Pensioner'), []).map((o) => o.place)).toEqual(['GLOBAL']);
  });
});

describe('feedback answers', () => {
  const ctx = JSON.stringify({
    fact_id: 'f1',
    country: 'RO',
    language: 'ro',
    publication: 'realitatea.net',
    answers: [
      { leafId: 'less_for_fact', path: ['profile'], cause: 'config' },
      { leafId: 'not_about_fact', path: [], cause: 'system', value: 'f1' },
      { leafId: 'legacy', path: ['x'] },
      { path: [] },
    ],
  });

  it('parses answers; a missing cause counts as config', () => {
    expect(parseFeedbackAnswers(ctx).map((a) => [a.leafId, a.cause])).toEqual([
      ['less_for_fact', 'config'],
      ['not_about_fact', 'system'],
      ['legacy', 'config'],
    ]);
    expect(parseFeedbackAnswers('not json')).toEqual([]);
  });

  it('keeps a system answer as a mistake', () => {
    expect(mistakeFromContext(ctx)).toEqual({
      reason: 'not_about_fact',
      factId: 'f1',
      country: 'RO',
      language: 'ro',
      publication: 'realitatea.net',
    });
    expect(mistakeFromContext(JSON.stringify({ answers: [{ leafId: 'a', path: [], cause: 'config' }] }))).toBeNull();
  });
});

describe('countryOnlyHome', () => {
  it.each([
    [['Lives in the Netherlands (news from: Netherlands)', 'Works in Amsterdam'], ['NL'], []],
    [['I live in the United Kingdom and work as a nurse', 'Has two children', 'Vegetarian'], ['GB'], []],
    [['Lives in Trinidad and Tobago'], ['TT'], []],
    [['Lives in the Netherlands, Europe', 'Expat in the Netherlands', 'Parents live in Leeds'], ['NL'], ['Europe']],
    [['Lives in Europe'], [], ['Europe']],
    [['Lives in the Netherlands', 'Is Muslim', 'Practising Catholic', 'Believes in God'], ['NL'], []],
    [['Lives in the Netherlands', 'Drives a Tesla', 'Has a Golden Retriever', 'Cycles to work', 'Owns a flat'], ['NL'], []],
    [['Lives in the Netherlands', 'Nurse at Philips', 'Works from home', 'Expecting a baby in March', 'Trip to Lisbon next week'], ['NL'], []],
    [['Lives in the Netherlands', 'Moved to the United Kingdom in 2020', 'Lives with two cats'], ['NL'], []],
  ])('%j', (statements, countries, blocs) => {
    expect(countryOnlyHome(statements)).toEqual({ countries, blocs });
  });

  it.each([
    [['Lives in Amsterdam, Netherlands, Europe']],
    [['Lives in the Netherlands', 'Lives in Utrecht']],
    [['Lives in the Netherlands, in Utrecht']],
    [['Lives in the Netherlands (near Utrecht)']],
    [['Lives in Bavaria']],
    // The country is the city.
    [['Lives in Singapore']],
    // Could name a home in words that are not read.
    [['Lives in the Netherlands', 'Woont in Den Haag']],
    [['Lives in the Netherlands', 'Based in Amsterdam']],
    [['Lives in the Netherlands', 'habite à lyon']],
    [['Lives in the Netherlands', 'renting near utrecht']],
    [['Lives in the Netherlands', 'Vivo a Roma']],
    [['Lives in the Netherlands', 'Bor i Stockholm']],
    [['Lives in the Netherlands', 'Kommt aus Köln']],
    [['Lives in the Netherlands', 'Mieszkam w Krakowie']],
    [['Lives in the Netherlands', "Ankara'da yaşıyorum"]],
    [['Lives in the Netherlands', 'दिल्ली में रहता हूँ']],
    [['Works in the Netherlands']],
    [[]],
  ])('%j gives none', (statements) => {
    expect(countryOnlyHome(statements)).toBeNull();
  });
});

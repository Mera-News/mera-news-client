// A note may call a town the reader's home only when a fact names that town.
import { withoutUnknownHome } from '@/lib/news-harness/article-pipeline/home-claim';
import { countriesInBloc } from '@/lib/place-service';

const COUNTRY = 'Lives in the Netherlands';
const COUNTRY_ONLY = [COUNTRY, 'Works as a software engineer in Amsterdam', 'Parents live in Groningen', 'Traveling to Lisbon, 10 to 17 January 2027', 'Learning Dutch'];
const AMSTERDAM = ['Lives in Amsterdam, Netherlands', 'Parents live in Groningen'];
const check = (note: string, facts: string[], places: string[] = []) => withoutUnknownHome(note, facts, places, countriesInBloc);

describe('reader who gave only a country', () => {
  it.each([
    [
      'Terrorism investigation in Ede, where you live, involves a planned attack, creating an immediate safety concern for your home city.',
      'Terrorism investigation in Ede involves a planned attack, creating an immediate safety concern for the city.',
    ],
    ['Terrorist plot foiled in Ede, a Dutch city, where you live, posing an immediate safety concern.', 'Terrorist plot foiled in Ede, a Dutch city, posing an immediate safety concern.'],
    ['A plot in Ede, a Dutch city, where you live, is under investigation.', 'A plot in Ede, a Dutch city, is under investigation.'],
    ['A gas leak in Zwolle is a safety incident in the Dutch city where you live.', 'A gas leak in Zwolle is a safety incident in the Dutch city.'],
    ['A fire in Rotterdam port, your city, is under investigation.', 'A fire in Rotterdam port is under investigation.'],
    ['Your hometown of Tilburg saw an explosion.', 'The town of Tilburg saw an explosion.'],
    ['Ede \u2014 where you live \u2014 saw an arrest.', 'Ede saw an arrest.'],
    ['Ede - where you live - saw an arrest.', 'Ede saw an arrest.'],
    ['Ede (where you live) saw an arrest.', 'Ede saw an arrest.'],
    ['Police made an arrest in Ede \u2014 where you live.', 'Police made an arrest in Ede.'],
    ['In Ede, where you live, police made an arrest.', 'In Ede, police made an arrest.'],
    ['A new car park opens in Ede, where you live, though few will use it.', 'A new car park opens in Ede, though few will use it.'],
    ['No injuries in Ede, where you live.', 'No injuries in Ede.'],
    ['A fire in Ede is a safety alert for where you live.', 'A fire in Ede is a safety alert for the area.'],
    ['A plot in Berlin, Germany, where you live, was foiled.', 'A plot in Berlin, Germany was foiled.'],
    ['Flood alerts across Asia, where you live, continue.', 'Flood alerts across Asia continue.'],
    ['Ede\u2014where you live\u2014saw an arrest.', 'Ede saw an arrest.'],
    ['Ede \u2014where you live\u2014 saw an arrest.', 'Ede saw an arrest.'],
    ['If you are in Ede, where you live, stay inside.', 'If you are in Ede, stay inside.'],
    ['A gas cloud is spreading. If you are in Ede, where you live, stay inside.', 'A gas cloud is spreading. If you are in Ede, stay inside.'],
    ['When floods hit Ede, where you live, schools close.', 'When floods hit Ede, schools close.'],
    ['On Monday in Ede, where you live, buses stop.', 'On Monday in Ede, buses stop.'],
    ['On Monday, in Ede, where you live, buses stop.', 'On Monday, in Ede, buses stop.'],
    ['This week in Ede, where you live, buses stop.', 'This week in Ede, buses stop.'],
    ['During a protest in Ede, where you live, police made arrests.', 'During a protest in Ede, police made arrests.'],
    ['On Monday police in Ede, where you live, arrested a man.', 'On Monday police in Ede arrested a man.'],
    ['On Monday, police in Ede, where you live, arrested a man.', 'On Monday, police in Ede arrested a man.'],
    ['By noon Ede, where you live, was flooded.', 'By noon Ede was flooded.'],
    ['Rules change across Britain, where you live.', 'Rules change across Britain.'],
  ])('takes the claim out: %s', (note, expected) => {
    expect(check(note, COUNTRY_ONLY)).toBe(expected);
  });

  it.each([
    'A gas leak in Ede, where you live with two children, is growing.',
    'A gas leak in Ede, where you live and your children go to school, is growing.',
    'A gas leak in Ede, where you live near the hospital, is growing.',
    'A gas leak in Ede, where you live now, is growing.',
    'The town where you live faces a gas leak.',
    'Ede is your home city.',
    'Where you live, police arrested a man.',
    'A plot was foiled in Ede. Where you live, police arrested a man.',
    'Police are searching homes, and where you live, streets are closed.',
    'Ede, your city since 2019, saw an arrest.',
    'As a resident of Ede, you should keep windows shut.',
    'You live in Ede, so keep windows shut.',
  ])('drops a note that does not hold together without the claim: %s', (note) => {
    expect(check(note, COUNTRY_ONLY)).toBe('');
  });

  it.each([
    'Dutch taxes change in the Netherlands, where you live.',
    'New rules apply across the EU, where you live.',
    'New rules apply across the European Union, where you live, from May.',
    'Heat returns in Europe, where you live.',
    'Rates fall in the eurozone, where you live.',
    'Trains stop across the Benelux, where you live.',
    'The threat level rises in your home country.',
    'The threat level is a national safety alert for where you live.',
    'A stabbing in Den Bosch is a local incident, not in your home city.',
    'A stabbing in Den Bosch has no direct impact on your home city.',
    'A gas leak in Amsterdam, where you live and work, closed the tram line.',
    'A fire in Groningen, the city where your parents live, forced evacuations.',
    'Metro strike in Lisbon falls on your trip dates.',
    'A fire in Ede triggers an alert for residents in Ede; you live in the Netherlands.',
  ])('leaves a true sentence alone: %s', (note) => {
    expect(check(note, COUNTRY_ONLY)).toBe(note);
  });

  it('still takes the claim out when the other facts are ordinary ones', () => {
    const ordinary = ['Is Muslim', 'Drives a Tesla', 'Has a Golden Retriever', 'Cycles to work', 'Works as a nurse'];
    expect(check('A gas leak in Ede, where you live, is growing.', [COUNTRY, ...ordinary])).toBe('A gas leak in Ede is growing.');
  });

  it.each(['Woont in Den Haag', 'Based in Amsterdam', 'Moved to Delft', 'Renting near Utrecht', 'wohnt in berlin', 'Works from home in Ede', 'Lives near Utrecht'])(
    'leaves every note alone when a fact could name the home: %s',
    (fact) => {
      const note = 'A gas leak in The Hague, where you live, closed a street in your city.';
      expect(check(note, [COUNTRY, fact])).toBe(note);
    },
  );

  it('reads the place tags when the note names only the neighbourhood', () => {
    const note = 'A water main burst in De Pijp cut off hundreds of homes in your city.';
    expect(check(note, COUNTRY_ONLY, ['Amsterdam'])).toBe(note);
    expect(check(note, [COUNTRY], ['Amsterdam'])).toBe('A water main burst in De Pijp cut off hundreds of homes in the city.');
  });
});

it('knows which region holds which home', () => {
  const eu = 'New rules apply across the EU, where you live.';
  expect(check(eu, ['Lives in the United Kingdom'])).toBe('New rules apply across the EU.');
  const europe = 'Heat returns in Europe, where you live.';
  expect(check(europe, ['Lives in the United Kingdom'])).toBe(europe);
  const asia = 'Flood alerts across Asia, where you live, continue.';
  expect(check(asia, ['Lives in the Netherlands, Europe'])).toBe('Flood alerts across Asia continue.');
  expect(check(asia, ['Lives in Europe'])).toBe(asia);
});

it.each([
  ['Lives in the United Kingdom', ['Britain', 'Great Britain', 'the UK', 'the U.K.', 'England', 'Scotland', 'Wales', 'Northern Ireland']],
  ['Lives in the United States', ['the States', 'America', 'the US', 'the U.S.']],
  [COUNTRY, ['Holland']],
])('knows the short names of the home country: %s', (fact, names) => {
  for (const name of names) {
    const note = `Rules change across ${name}, where you live.`;
    expect(check(note, [fact])).toBe(note);
  }
  const alert = `The storm in ${names[0]} is a national safety alert for where you live.`;
  expect(check(alert, [fact])).toBe(alert);
});

it.each([
  'A gas leak in Amsterdam, where you live, closed the tram line.',
  'A water main burst in De Pijp cut off hundreds of homes in your city.',
  'A fire near your home city sends smoke over Zaandam.',
])('never touches a note of a reader who named a city: %s', (note) => {
  expect(check(note, AMSTERDAM)).toBe(note);
  expect(check(note, ['Follows Formula 1'])).toBe(note);
});

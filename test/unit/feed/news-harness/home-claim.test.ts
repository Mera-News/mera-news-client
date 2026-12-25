// A note may call a town the reader's home only when a fact names that town.
import { withoutUnknownHome } from '@/lib/news-harness/article-pipeline/home-claim';

const COUNTRY_ONLY = ['Lives in the Netherlands', 'Works as a software engineer in Amsterdam', 'Parents live in Groningen', 'Traveling to Lisbon, 10 to 17 January 2027', 'Learning Dutch'];
const AMSTERDAM = ['Lives in Amsterdam, Netherlands', 'Parents live in Groningen'];

describe('withoutUnknownHome, reader who gave only a country', () => {
  it.each([
    [
      'Terrorism investigation in Ede, where you live, involves a planned attack, creating an immediate safety concern for your home city.',
      'Terrorism investigation in Ede involves a planned attack, creating an immediate safety concern for the city.',
    ],
    [
      'Terrorist plot foiled in Ede, a Dutch city, where you live, posing an immediate safety concern.',
      'Terrorist plot foiled in Ede, a Dutch city, posing an immediate safety concern.',
    ],
    ['A gas leak in Zwolle is a safety incident in the Dutch city where you live.', 'A gas leak in Zwolle is a safety incident in the Dutch city.'],
    ['A fire in Rotterdam port, your city, is under investigation.', 'A fire in Rotterdam port is under investigation.'],
    ['Your hometown of Tilburg saw an explosion.', 'The town of Tilburg saw an explosion.'],
  ])('takes the claim out: %s', (note, expected) => {
    expect(withoutUnknownHome(note, COUNTRY_ONLY)).toBe(expected);
  });

  it.each([
    'Dutch taxes change in the Netherlands, where you live.',
    'The threat level rises in your home country.',
    'A national safety alert for where you live.',
    'A stabbing in Den Bosch is a local incident, not in your home city.',
    'A gas leak in Amsterdam, where you live and work, closed the tram line.',
    'A fire in Groningen, the city where your parents live, forced evacuations.',
    'Metro strike in Lisbon falls on your trip dates.',
  ])('leaves a true sentence alone: %s', (note) => {
    expect(withoutUnknownHome(note, COUNTRY_ONLY)).toBe(note);
  });

  it('reads the place tags when the note names only the neighbourhood', () => {
    const note = 'A water main burst in De Pijp cut off hundreds of homes in your city.';
    expect(withoutUnknownHome(note, COUNTRY_ONLY, ['Amsterdam'])).toBe(note);
    expect(withoutUnknownHome(note, ['Lives in the Netherlands'], ['Amsterdam'])).not.toBe(note);
  });
});

it.each([
  'A gas leak in Amsterdam, where you live, closed the tram line.',
  'A water main burst in De Pijp cut off hundreds of homes in your city.',
  'A fire near your home city sends smoke over Zaandam.',
])('never touches a note of a reader who named a city: %s', (note) => {
  expect(withoutUnknownHome(note, AMSTERDAM)).toBe(note);
  expect(withoutUnknownHome(note, ['Follows Formula 1'])).toBe(note);
});

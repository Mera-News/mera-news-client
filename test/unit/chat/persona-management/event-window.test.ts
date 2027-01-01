import { eventWindow, weekBefore, withKeptEndDate } from '@/lib/news-harness/persona-management/fact-rules';
import { withReaderDates } from '@/lib/algorithms/written-dates';

const at = (day: string) => new Date(`${day}T12:00:00`).getTime();
const NOW = at('2026-12-23');
const travel = (statement: string, endsAt: string | null = null, now = NOW) => {
  const w = eventWindow(statement, { endsAt, travel: true }, now);
  return [w.firstDay, w.endsAt];
};

it.each([
  ['Trip to Rio, 19 to 30 January', '2027-01-19', '2027-01-30'],
  ['Trip to Rio from 19 January to 30 January 2027', '2027-01-19', '2027-01-30'],
  ['Trip to Rio, January 19-30, 2027', '2027-01-19', '2027-01-30'],
  ['Trip to Rio, January 19 to February 2', '2027-01-19', '2027-02-02'],
  ['Trip to Rio from 2027-01-19 to 2027-01-30', '2027-01-19', '2027-01-30'],
  ['Trip to Rio, 28 December to 4 January', '2026-12-28', '2027-01-04'],
  ['Travelling from Utrecht to Rio, on 19th January', '2027-01-19', null],
  ['Trip to Rio on 19 January, back on 30 January', '2027-01-19', '2027-01-30'],
  ['Trip to Lisbon in March', '2027-03-01', null],
  ['Trip to Rome, 3 to 9 May 2028', '2028-05-03', '2028-05-09'],
  ['Trip to Rome on 27 March 2028 until 10 April', '2028-03-27', '2028-04-10'],
  ['Trip to Rome on 20 December 2028 until 5 January', '2028-12-20', '2029-01-05'],
  // Under way, over, or no day at all: nothing to ask.
  ['Trip to Rio, 15 December to 5 January', null, '2027-01-05'],
  ['Trip to Rio, 1 to 10 December', null, null],
  ['Trip to Lyon next weekend', null, null],
  ['Trip to Oslo until 20 January', null, '2027-01-20'],
])('%s', (statement, firstDay, endsAt) => {
  expect(travel(statement)).toEqual([firstDay, endsAt]);
});

it('takes the year from the end day, whatever year the words carry', () => {
  expect(travel('Trip to Rio, 19 to 30 January 2026', '2027-01-30')).toEqual(['2027-01-19', '2027-01-30']);
  expect(travel('Trip to Rio, 28 December to 4 January', '2027-01-04')).toEqual(['2026-12-28', '2027-01-04']);
  expect(travel('Contract from 19 January 2026 to 30 January 2027', '2027-01-30')).toEqual([null, '2027-01-30']);
  expect(travel('At sea since 3 January until 20 January', '2027-01-20')).toEqual([null, '2027-01-20']);
});

it('a fact that is no travel and has no end day asks nothing', () => {
  expect(eventWindow('Birthday is on 19 January', { endsAt: null, travel: false }, NOW)).toEqual({ firstDay: null, endsAt: null });
});

it.each([
  // The model gave no end day, but the words are a coming event: a range, or one whole date.
  ['Has exams from 11 to 22 January', '2027-01-11', '2027-01-22'],
  ['Renovating kitchen from 29 December to 15 January', '2026-12-29', '2027-01-15'],
  ["Sister's wedding is in Pune on 14 February 2027", '2027-02-14', null],
  // Not one event ahead.
  ['Celebrates a birthday on 14 February', null, null],
  ['Closes the shop every year from 1 to 20 August', null, null],
  ['Was in hospital from 3 to 10 September', null, null],
  ['Works in Pune from March to May', null, null],
  ['Ran the Rotterdam marathon on 12 April 2026', null, null],
  ['Has had type 1 diabetes since 3 March 2015', null, null],
])('with no end day and no travel: %s', (statement, firstDay, endsAt) => {
  expect(eventWindow(statement, { endsAt: null, travel: false }, NOW)).toEqual({ firstDay, endsAt });
});

it('moves every date the words put in the wrong year, and no other year', () => {
  expect(withKeptEndDate('Trip to Rio, 19 to 30 January 2026', '2026-01-30', '2027-01-30')).toBe('Trip to Rio, 19 to 30 January 2027');
  expect(withKeptEndDate('Trip from 2026-01-19 to 2026-01-30', '2026-01-30', '2027-01-30')).toBe('Trip from 2027-01-19 to 2027-01-30');
  expect(withKeptEndDate('Trip, 28 December 2026 to 4 January 2026', '2026-01-04', '2027-01-04')).toBe('Trip, 28 December 2026 to 4 January 2027');
  expect(withKeptEndDate('In Berlin since 3 March 2020, until 30 January 2026', '2026-01-30', '2027-01-30')).toBe('In Berlin since 3 March 2020, until 30 January 2027');
  expect(withKeptEndDate('Contract from 30 January 2026 to 30 January 2027', '2027-01-30', '2027-01-30')).toBe('Contract from 30 January 2026 to 30 January 2027');
});

it('starts a week before, across the turn of the year, and now once that day is here', () => {
  expect(weekBefore('2027-01-19', NOW)).toBe('2027-01-12');
  expect(weekBefore('2027-01-04', NOW)).toBe('2026-12-28');
  expect(weekBefore('2026-12-30', NOW)).toBeNull();
});

it.each([
  ['Has a sister getting married in Pune', '2027-02-14', 'My sister is getting married in Pune on 14 February', 'Has a sister getting married in Pune, on 14 February'],
  ['Renovating kitchen', '2027-01-15', 'We redo the kitchen from 29 December to 15 January', 'Renovating kitchen, 29 December to 15 January'],
  ['Has exams', '2026-01-22', 'I have exams 11 to 22 January', 'Has exams, 11 to 22 January'],
  ['Has an exam', '2027-01-22', 'I moved here on 3 March 2015 and my exam is by 22 January', 'Has an exam, until 22 January'],
  ['Attends a night course', '2027-01-20', "I'm on a night course until 20 January", 'Attends a night course, until 20 January'],
  // Dates already there, an end day the reader never said, or none at all: the statement stands.
  ['Has exams from 11 January', '2027-01-22', 'I have exams 11 to 22 January', 'Has exams from 11 January'],
  ['Has exams', '2027-02-28', 'I have exams 11 to 22 January', 'Has exams'],
  ['Likes jazz', undefined, 'I like jazz, saw a gig on 14 February', 'Likes jazz'],
])('puts back the dates the model left out: %s (%s)', (statement, endsAt, message, expected) => {
  expect(withReaderDates(statement, endsAt, message)).toBe(expected);
});

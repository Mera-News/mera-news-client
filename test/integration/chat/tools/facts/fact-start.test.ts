// A fact that names a dated event waits until its start day. The card asks for that day; code reads the event's
// first day from the statement and decides its year.
import { commitFactChoices } from '@/lib/chat-tools/fact-commit';
import { handleSaveExtractedFacts } from '@/lib/chat-tools/tool-handlers';
import { readPendingGroups } from '@/lib/chat-tools/fact-choice-resolution';
import { factEndsAt, factStartsAt, isFactWaiting, setFactEndsAt, setFactStartsAt } from '@/lib/database/services/fact-expiry';
import { updateFact } from '@/lib/database/services/fact-service';
import { runGeoDerivationSweep } from '@/lib/database/services/geo-derivation-service';
import { resetChatModules, setProcessingMode } from '@/test/integration/chat/_helpers';
import { factNamed } from './kit';

jest.setTimeout(30_000);

const TRAVEL = 'planned_travel: upcoming trips';
const at = (day: string) => new Date(`${day}T12:00:00`).getTime();
const days = async (statement: string) => {
  const fact = await factNamed(statement);
  return [factStartsAt(fact), factEndsAt(fact)];
};

beforeEach(async () => {
  resetChatModules();
  await setProcessingMode('cloud');
  const { AppScheduler } = require('@/lib/scheduler/AppScheduler');
  jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('started');
  jest.spyOn(Date, 'now').mockReturnValue(at('2026-12-23'));
});
afterEach(async () => {
  jest.restoreAllMocks();
  await runGeoDerivationSweep();
});

it('the card carries the first day of a dated event, and none for a fact with no event days', async () => {
  const out = await handleSaveExtractedFacts({
    extracted_user_information: [
      { statement: 'Trip to Rio, 19 to 30 January', questionnaire_attribute: TRAVEL },
      { statement: 'Speaking at a fair in Lyon, 5 to 7 February', ends_at: '2027-02-07' },
      { statement: 'On parental leave until 20 January', ends_at: '2026-01-20' },
      { statement: 'Birthday is on 19 January' },
      { statement: 'Plays the cello' },
    ],
  });
  expect(readPendingGroups(out).map((g) => [g.firstDay, g.endsAt])).toEqual([
    ['2027-01-19', '2027-01-30'],
    ['2027-02-05', '2027-02-07'],
    [undefined, '2027-01-20'],
    [undefined, undefined],
    [undefined, undefined],
  ]);
});

it('a commit stores the chosen start day, never after the end and never a day already here', async () => {
  await commitFactChoices([
    { statement: 'Trip to Rio', endsAt: '2027-01-30', startsAt: '2027-01-12' },
    { statement: 'Trip to Porto', endsAt: '2027-01-30', startsAt: '2027-02-12' },
    { statement: 'Trip to Oslo', endsAt: '2027-01-30', startsAt: null },
    { statement: 'Trip to Ghent', startsAt: '2026-12-23' },
  ]);
  expect(await days('Trip to Rio')).toEqual(['2027-01-12', '2027-01-30']);
  expect(await days('Trip to Porto')).toEqual(['2027-01-30', '2027-01-30']);
  expect(await days('Trip to Oslo')).toEqual([null, '2027-01-30']);
  expect(await days('Trip to Ghent')).toEqual([null, null]);
});

it('a rewording keeps both days; dates of its own win; a new home keeps none', async () => {
  await commitFactChoices([{ statement: 'Trip to Rio', endsAt: '2027-01-30', startsAt: '2027-01-12' }]);
  const rio = await factNamed('Trip to Rio');
  await updateFact(rio.id, { statement: 'Trip to Rio with friends' });
  expect(await days('Trip to Rio with friends')).toEqual(['2027-01-12', '2027-01-30']);

  await commitFactChoices([{ statement: 'Trip to Rio with family', replaces: rio.id }]);
  expect(await days('Trip to Rio with family')).toEqual(['2027-01-12', '2027-01-30']);

  const family = await factNamed('Trip to Rio with family');
  await commitFactChoices([{ statement: 'Trip to Rio in March', endsAt: '2027-03-31', replaces: family.id }]);
  expect(await days('Trip to Rio in March')).toEqual([null, '2027-03-31']);

  const HOME = { attribute: 'location: neighborhood/area, city, and country (preserve specifics)' };
  await commitFactChoices([{ statement: 'Lives in Lisbon', questionnaire: HOME, endsAt: '2027-01-30' }]);
  await commitFactChoices([{ statement: 'Lives in Utrecht', questionnaire: HOME, replaces: (await factNamed('Lives in Lisbon')).id }]);
  expect(await days('Lives in Utrecht')).toEqual([null, null]);
});

it('the start day can be changed and cleared, and stays on or before the end day', async () => {
  await commitFactChoices([{ statement: 'Trip to Rio', endsAt: '2027-01-30' }]);
  const { id } = await factNamed('Trip to Rio');
  await setFactStartsAt(id, '2027-02-03');
  expect(await days('Trip to Rio')).toEqual(['2027-01-30', '2027-01-30']);
  await setFactEndsAt(id, '2027-01-20');
  expect(await days('Trip to Rio')).toEqual(['2027-01-20', '2027-01-20']);
  const fact = await factNamed('Trip to Rio');
  expect([isFactWaiting(fact, at('2027-01-19')), isFactWaiting(fact, at('2027-01-20'))]).toEqual([true, false]);
  await setFactStartsAt(id, null);
  expect(await days('Trip to Rio')).toEqual([null, '2027-01-20']);
});

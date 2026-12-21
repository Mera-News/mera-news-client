// A fact that holds only for a while carries its end day. The day after, it goes with its topics and
// one inbox row says so, with Undo for 7 days. No end day: kept.
import database from '@/lib/database';
import type NotificationModel from '@/lib/database/models/Notification';
import { commitFactChoices } from '@/lib/chat-tools/fact-commit';
import { handleSaveExtractedFacts } from '@/lib/chat-tools/tool-handlers';
import { readPendingGroups } from '@/lib/chat-tools/fact-choice-resolution';
import { getFacts } from '@/lib/database/services/fact-service';
import { createTopics, getByFact } from '@/lib/database/services/topic-service';
import { ENDED_UNDO_MS, expireEndedFacts, factEndsAt, restoreEndedFacts, setFactEndsAt } from '@/lib/database/services/fact-expiry';
import { runGeoDerivationSweep } from '@/lib/database/services/geo-derivation-service';
import { resetChatModules, setProcessingMode } from '@/test/integration/chat/_helpers';
import { factNamed } from './kit';

jest.setTimeout(30_000);

const notifications = () => database.get<NotificationModel>('notifications').query().fetch();
const at = (day: string) => new Date(`${day}T12:00:00`).getTime();

beforeEach(async () => {
  resetChatModules();
  await setProcessingMode('cloud');
  const { AppScheduler } = require('@/lib/scheduler/AppScheduler');
  jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('started');
});
afterEach(async () => {
  jest.restoreAllMocks();
  await runGeoDerivationSweep();
});

it('stages the end day the model gave on the card spine, and drops one that is not a date', async () => {
  const out = await handleSaveExtractedFacts({
    extracted_user_information: [
      { statement: 'Visiting family in Porto', ends_at: '2027-01-10' },
      { statement: 'Plays the cello', ends_at: 'soon' },
    ],
  });
  expect(readPendingGroups(out).map((g) => g.endsAt)).toEqual(['2027-01-10', undefined]);
});

it('a commit with an end day stores it on the fact; the end day can be changed and cleared', async () => {
  await commitFactChoices([{ statement: 'Visiting family in Porto', endsAt: '2027-01-10' }, { statement: 'Plays the cello' }]);
  const porto = await factNamed('Visiting family in Porto');
  expect(factEndsAt(porto)).toBe('2027-01-10');
  expect(factEndsAt(await factNamed('Plays the cello'))).toBeNull();

  await setFactEndsAt(porto.id, '2027-02-01');
  expect(factEndsAt(await factNamed('Visiting family in Porto'))).toBe('2027-02-01');
  await setFactEndsAt(porto.id, null);
  expect(factEndsAt(await factNamed('Visiting family in Porto'))).toBeNull();
});

it('the day after its end day the fact and its topics go, one inbox row says so, and Undo brings it back', async () => {
  await commitFactChoices([
    { statement: 'Visiting family in Porto', endsAt: '2027-01-10' },
    { statement: 'At a conference in Oslo', endsAt: '2027-01-09' },
    { statement: 'Plays the cello' },
  ]);
  const porto = await factNamed('Visiting family in Porto');
  await createTopics([{ factId: porto.id, text: 'Porto weather warnings', weight: 1 }]);

  expect(await expireEndedFacts(at('2027-01-10'))).toBe(1); // Oslo only: Porto still holds on its last day
  expect(await expireEndedFacts(at('2027-01-11'))).toBe(1);

  expect((await getFacts()).map((f) => f.statement)).toEqual(['Plays the cello']);
  expect(await getByFact(porto.id)).toHaveLength(0);
  const rows = (await notifications()).filter((n) => n.type === 'facts_ended');
  expect(rows).toHaveLength(2);
  const context = JSON.parse(rows[1].contextJson!);
  expect(context.statements).toBe('Visiting family in Porto');
  expect(context.count).toBe(1);
  expect(JSON.parse(rows[1].actionsJson!)).toEqual([{ id: 'restore-ended-facts', labelKey: 'notifications.factsEndedUndo' }]);

  expect(await restoreEndedFacts(context, at('2027-01-11') + ENDED_UNDO_MS + 1)).toBe(false);
  expect(await restoreEndedFacts(context, at('2027-01-12'))).toBe(true);
  const back = await factNamed('Visiting family in Porto');
  expect(factEndsAt(back)).toBeNull();
  expect(back.topicsStatus).toBe('pending');
});

it('a fact with no end day is never removed', async () => {
  await commitFactChoices([{ statement: 'Plays the cello' }]);
  expect(await expireEndedFacts(at('2099-01-01'))).toBe(0);
  expect(await notifications()).toHaveLength(0);
});

describe('an end day already past', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(at('2026-12-21'));
  });

  it('moves to next year when the day and month have passed, and is dropped when still past or not a real day', async () => {
    const out = await handleSaveExtractedFacts({
      extracted_user_information: [
        { statement: 'Has exams until 20 January', ends_at: '2026-01-20' },
        { statement: 'At a fair in Lyon', ends_at: '2024-03-01' },
        { statement: 'In Rome for work', ends_at: '2027-02-30' },
        { statement: 'Visiting family in Porto', ends_at: '2026-12-21' },
      ],
    });
    expect(readPendingGroups(out).map((g) => g.endsAt)).toEqual(['2027-01-20', undefined, undefined, '2026-12-21']);
  });

  it('a commit stores next year, never the past day that would remove the fact at the next cleanup', async () => {
    await commitFactChoices([
      { statement: 'Has exams until 20 January', endsAt: '2026-01-20' },
      { statement: 'At a fair in Lyon', endsAt: '2024-03-01' },
    ]);
    expect(factEndsAt(await factNamed('Has exams until 20 January'))).toBe('2027-01-20');
    expect(factEndsAt(await factNamed('At a fair in Lyon'))).toBeNull();
    expect(await expireEndedFacts(at('2026-12-22'))).toBe(0);
  });

  it('a statement that writes the moved day gets next year too, on the card and in the saved fact', async () => {
    const out = await handleSaveExtractedFacts({
      extracted_user_information: [{ statement: 'Working on a project in Berlin until 2026-01-20', ends_at: '2026-01-20' }],
    });
    expect(readPendingGroups(out)[0].options).toEqual(['Working on a project in Berlin until 2027-01-20']);

    await commitFactChoices([{ statement: 'On a course in Ghent until 2026-01-15', endsAt: '2026-01-15' }]);
    const facts = (await getFacts()).map((f) => f.statement);
    expect(facts).toContain('On a course in Ghent until 2027-01-15');
    expect(facts).not.toContain('On a course in Ghent until 2026-01-15');
    expect(factEndsAt(await factNamed('On a course in Ghent until 2027-01-15'))).toBe('2027-01-15');
  });
});

it('a fact on screen is not removed until the next sweep after the reader leaves it', async () => {
  const { holdFactOnScreen } = require('@/lib/database/services/topic-planning-service');
  await commitFactChoices([{ statement: 'Visiting family in Porto', endsAt: '2027-01-10' }]);
  const release = holdFactOnScreen((await factNamed('Visiting family in Porto')).id);
  expect(await expireEndedFacts(at('2027-01-11'))).toBe(0);
  release();
  expect(await expireEndedFacts(at('2027-01-11'))).toBe(1);
});

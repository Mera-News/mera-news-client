// article-suggestion-scoring-writes: saveScoringResult, saveReason, the batch markers and score
// propagation, including the grounded-reason rule and the per-row scorer vintage. Real services on the
// in-memory DB, so a write is read back as the next reader sees it.
import logger from '@/lib/logger';
import {
  batchMarkAsScoredByIds,
  batchMarkExcluded,
  batchMarkGateSkipped,
  batchMarkReasonSkipped,
  batchPropagateScores,
  batchResetToUnscored,
  saveReason,
  saveScoringResult,
} from '@/lib/database/services/article-suggestion-scoring-writes';
import { clearNoteHolds, isNoteHeld } from '@/lib/feed-ordering/note-hold';
import { getScoredSuggestionsWithoutReasons } from '@/lib/database/services/article-suggestion-reads';
import { addFact } from '@/lib/database/services/fact-service';
import { deleteSuggestionsByServerIds } from '@/lib/database/services/article-suggestion-lifecycle';
import { FOREIGN, GROUNDED, HOUR, T0, article, freezeClock, row, seed, toComplete, toExcluded, toReasonPending, withVintage } from './support';

jest.mock('@/lib/logger', () => ({
  __esModule: true,
  default: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    captureException: jest.fn(),
    captureMessage: jest.fn(),
    addBreadcrumb: jest.fn(),
  },
}));

beforeEach(() => freezeClock());

const snapshot = async (id: string) => {
  const r = await row(id);
  return {
    status: r.status,
    relevance: r.relevance,
    reason: r.reason,
    scoredAt: r.scoredAt,
    rawScore: r.rawScore,
    computedScore: r.computedScore,
    scoreComponentsJson: r.scoreComponentsJson,
    scoredWithV3: r.scoredWithV3,
  };
};

describe('saveScoringResult', () => {
  it('lands complete when a note came with the score', async () => {
    await seed([article('a1')]);

    await saveScoringResult('a1', { relevance: 0.8, reason: GROUNDED, reasonSkipped: false });

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', relevance: 0.8, reason: GROUNDED, scoredAt: T0, scoredWithV3: false });
  });

  it('lands reason_pending when the note is empty and one is still owed', async () => {
    await seed([article('a1')]);

    await saveScoringResult('a1', { relevance: 0.5, reason: '', reasonSkipped: false });

    expect(await snapshot('a1')).toMatchObject({ status: 'reason_pending', relevance: 0.5, reason: '' });
  });

  it('lands complete with no note when none was owed (reasonSkipped)', async () => {
    await seed([article('a1')]);

    await saveScoringResult('a1', { relevance: 0.1, reason: '', reasonSkipped: true });

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', relevance: 0.1, reason: '' });
  });

  it('stamps scored_at once: a later write does not slide the "added" time forward', async () => {
    await seed([article('a1')]);
    await toReasonPending('a1');
    jest.setSystemTime(T0 + HOUR);

    await saveScoringResult('a1', { relevance: 0.9, reason: GROUNDED, reasonSkipped: false });

    expect((await snapshot('a1')).scoredAt).toBe(T0);
  });

  it('writes the audit columns only when given, and keeps them through a later write without', async () => {
    await seed([article('a1')]);
    await saveScoringResult('a1', {
      relevance: 0.6,
      reason: '',
      reasonSkipped: false,
      computedScore: 0.55,
      rawScore: 0.62,
      scoreComponentsJson: '{"mode":"math"}',
    });
    await saveScoringResult('a1', { relevance: 0.7, reason: GROUNDED, reasonSkipped: false });

    expect(await snapshot('a1')).toMatchObject({
      relevance: 0.7,
      computedScore: 0.55,
      rawScore: 0.62,
      scoreComponentsJson: '{"mode":"math"}',
    });
  });

  it('rejects for a row that is not there (callers treat a missing record as a delete mid-flight)', async () => {
    await expect(saveScoringResult('gone', { relevance: 0.5, reason: '', reasonSkipped: false })).rejects.toThrow();
  });
});

describe('the grounded-reason rule', () => {
  it('saveScoringResult keeps the score but drops a note about another article, and logs which writer asked', async () => {
    await seed([article('a1')]);

    await saveScoringResult('a1', { relevance: 0.9077, reason: FOREIGN, reasonSkipped: false });

    // Owed a real note, not terminal: the orphaned-reason sweep will retry it.
    expect(await snapshot('a1')).toMatchObject({ status: 'reason_pending', relevance: 0.9077, reason: '' });
    expect(logger.warn).toHaveBeenCalledWith(
      '[article-suggestion-service] dropped an ungrounded reason',
      expect.objectContaining({ source: 'score', suggestionId: 'a1' }),
    );
    // Never the note or the title: a warning is a crash-report breadcrumb next to the account.
    expect((logger.warn as jest.Mock).mock.calls[0][1]).toEqual({ source: 'score', suggestionId: 'a1', reasonChars: FOREIGN.length });
  });

  it('saveScoringResult still lands terminal when no note was owed at all', async () => {
    await seed([article('a1')]);

    await saveScoringResult('a1', { relevance: 0.1, reason: FOREIGN, reasonSkipped: true });

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', reason: '' });
  });

  it('saveReason drops it and leaves the row for the next sweep', async () => {
    await seed([article('a1')]);
    await toReasonPending('a1');

    await saveReason('a1', FOREIGN);

    expect(await snapshot('a1')).toMatchObject({ status: 'reason_pending', reason: '' });
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ source: 'reason-sweep' }));
  });

  it('batchPropagateScores rejects a donor sentence that is false on the recipient but still copies the score', async () => {
    await seed([article('a1')]);

    await batchPropagateScores([{ id: 'a1', relevance: 0.72, reason: FOREIGN }]);

    // Grouping is evidence about the story, so the relevance propagates.
    expect(await snapshot('a1')).toMatchObject({ relevance: 0.72, reason: '', status: 'reason_pending' });
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ source: 'propagation' }));
  });

  it('batchPropagateScores rejects a copied note whose figure the recipient article does not state', async () => {
    await seed([article('a1', { title_en: 'Cold wave grips Bhopal, mercury below 7 degrees', description_en: 'The cold wave alert stays.' })]);

    await batchPropagateScores([{ id: 'a1', relevance: 0.6, reason: 'Cold wave alert covers Bhopal, with temperatures dropping to 9 degrees.' }]);

    expect(await snapshot('a1')).toMatchObject({ relevance: 0.6, reason: '', status: 'reason_pending' });
  });

  it('saveReason keeps a note written for the row even when it names a figure from the reader\'s fact', async () => {
    await seed([article('a1', { title_en: 'Cold wave grips Bhopal, mercury below 7 degrees', description_en: 'The cold wave alert stays.' })]);
    await toReasonPending('a1', 0.6);

    await saveReason('a1', 'The Bhopal cold wave reaches your parents, both over 60.');

    expect((await snapshot('a1')).status).toBe('complete');
  });

  it('does not judge a row whose article text never arrived', async () => {
    await seed([article('a1', { title_en: null as never, description_en: null })]);

    await saveScoringResult('a1', { relevance: 0.8, reason: FOREIGN, reasonSkipped: false });

    // Nothing to compare against: keep. A rejection here would be a coin flip.
    expect(await snapshot('a1')).toMatchObject({ status: 'complete', reason: FOREIGN });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('counts an extracted entity as article text', async () => {
    await seed([article('a1', { entities: ['Bundestag'] })]);

    await saveReason('a1', 'The Bundestag vote changes your tax bill.');

    expect((await snapshot('a1')).status).toBe('complete');
  });

  it('counts a tagged place as article text', async () => {
    await seed([article('a1', { geo_tags: [{ city: 'Utrecht', countryCode: 'NLD' }] as never })]);

    await saveReason('a1', 'Utrecht is where you live.');

    expect((await snapshot('a1')).status).toBe('complete');
  });
});

describe('saveReason', () => {
  it('writes the note and completes the row, leaving the score alone', async () => {
    await seed([article('a1')]);
    await toReasonPending('a1', 0.7);

    await saveReason('a1', GROUNDED);

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', reason: GROUNDED, relevance: 0.7, scoredAt: T0 });
  });

  it('keeps the row reason_pending for an empty note', async () => {
    await seed([article('a1')]);
    await toReasonPending('a1');

    await saveReason('a1', '');

    expect(await snapshot('a1')).toMatchObject({ status: 'reason_pending', reason: '' });
  });

  it('never swaps a note the reader can already see', async () => {
    // A story copy filled the row while its own notes job was out; the job's answer lands later.
    await seed([article('a1')]);
    await toComplete('a1', 0.6, GROUNDED);

    await saveReason('a1', 'The harbour report changes your commute.');
    await saveReason('a1', '');

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', reason: GROUNDED, relevance: 0.6 });
  });
});

describe('a note that calls a town the reader never named their home', () => {
  const ede = article('ede', { title_en: 'Syrian man, 21, arrested in Ede; may have been planning an attack', geo_tags: [{ city: 'Ede', countryCode: 'NLD' }] as never });
  const EDE_NOTE = 'Terrorism investigation in Ede, where you live, involves a planned attack, creating an immediate safety concern for your home city.';
  const EDE_FIXED = 'Terrorism investigation in Ede involves a planned attack, creating an immediate safety concern for the city.';

  it('loses the claim and its High on every path that writes a note', async () => {
    await addFact('Lives in the Netherlands');
    await seed([ede, { ...ede, _id: 'late' }, { ...ede, _id: 'copy' }]);

    await saveScoringResult('ede', { relevance: 0.8, rawScore: 0.85, reason: EDE_NOTE, reasonSkipped: false });
    await saveScoringResult('late', { relevance: 0.8, rawScore: 0.85, reason: '', reasonSkipped: false });
    await saveReason('late', EDE_NOTE);
    await batchPropagateScores([{ id: 'copy', relevance: 0.8, reason: EDE_NOTE }]);

    const fixed = { status: 'complete', reason: EDE_FIXED, relevance: 0.6 };
    expect(await snapshot('ede')).toMatchObject({ ...fixed, rawScore: 0.6 });
    expect(await snapshot('late')).toMatchObject({ ...fixed, rawScore: 0.6 });
    expect(await snapshot('copy')).toMatchObject(fixed);
  });

  describe('when the note cannot lose the claim', () => {
    const DROPPED = 'As a resident of Ede, you should follow the arrest of a man who planned an attack.';
    const scoreOnly = { status: 'complete', reason: '', relevance: 0.6 };
    const owedNotes = async () => (await getScoredSuggestionsWithoutReasons()).map((s) => s.id);
    afterEach(() => clearNoteHolds());

    it('finishes the row with its score and no note, so no sweep asks again', async () => {
      await addFact('Lives in the Netherlands');
      await seed([ede, { ...ede, _id: 'late' }]);

      await saveScoringResult('ede', { relevance: 0.8, rawScore: 0.85, reason: DROPPED, reasonSkipped: false });
      await saveScoringResult('late', { relevance: 0.8, rawScore: 0.85, reason: '', reasonSkipped: false });
      expect(await owedNotes()).toEqual(['late']);
      await saveReason('late', DROPPED);

      expect(await snapshot('ede')).toMatchObject({ ...scoreOnly, rawScore: 0.6 });
      expect(await snapshot('late')).toMatchObject({ ...scoreOnly, rawScore: 0.6 });
      expect(await owedNotes()).toEqual([]);
    });

    it('lets a rejected copy ask for its own note once', async () => {
      await addFact('Lives in the Netherlands');
      await seed([{ ...ede, _id: 'copy' }]);

      expect(await batchPropagateScores([{ id: 'copy', relevance: 0.8, reason: DROPPED }])).toEqual(['copy']);
      expect(await owedNotes()).toEqual(['copy']);
      expect(isNoteHeld('copy')).toBe(true);
      await saveReason('copy', DROPPED);

      expect(await snapshot('copy')).toMatchObject(scoreOnly);
      expect(await owedNotes()).toEqual([]);
      expect(isNoteHeld('copy')).toBe(false);
    });
  });

  it('never raises a lower score', async () => {
    await addFact('Lives in the Netherlands');
    await seed([ede]);

    await saveScoringResult('ede', { relevance: 0.4, reason: EDE_NOTE, reasonSkipped: false });

    expect(await snapshot('ede')).toMatchObject({ reason: EDE_FIXED, relevance: 0.4 });
  });

  it.each([
    ['the home city', 'Amsterdam', 'Gas leak in Amsterdam centre: homes evacuated', 'A gas leak in Amsterdam, where you live, forces evacuations.'],
    ['a neighbourhood of the home city', 'Amsterdam', 'Water main bursts in De Pijp', 'A water main burst in De Pijp leaves hundreds of homes in your city without water.'],
    ["a family member's town", 'Groningen', 'Large fire in Groningen city centre', 'A large fire in Groningen, where your parents live, forced evacuations.'],
    ['a trip city', 'Lisbon', 'Lisbon metro workers call strike', 'A Lisbon metro strike falls on your trip dates.'],
  ])('keeps a true note and its High: %s', async (_what, city, title, note) => {
    await addFact('Lives in Amsterdam, Netherlands');
    await addFact('Parents live in Groningen, Netherlands');
    await addFact('Traveling to Lisbon, 10 to 17 January 2027');
    await seed([article('a1', { title_en: title, geo_tags: [{ city }] as never })]);

    await saveScoringResult('a1', { relevance: 0.8, rawScore: 0.85, reason: note, reasonSkipped: false });

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', reason: note, relevance: 0.8, rawScore: 0.85 });
  });
});

describe('a row already showing its note', () => {
  it('saveScoringResult leaves its score and note as they are', async () => {
    await seed([article('a1')]);
    await toComplete('a1', 0.6, GROUNDED);

    await saveScoringResult('a1', { relevance: 0.8, reason: '', reasonSkipped: false });

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', reason: GROUNDED, relevance: 0.6 });
  });

  it('saveScoringResult still scores a complete row that has no note', async () => {
    await seed([article('a1')]);
    await saveScoringResult('a1', { relevance: 0.6, reason: '', reasonSkipped: true });

    await saveScoringResult('a1', { relevance: 0.8, reason: GROUNDED, reasonSkipped: false });

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', reason: GROUNDED, relevance: 0.8 });
  });
});

describe('rejected story copies', () => {
  afterEach(() => clearNoteHolds());

  it('holds a copied note the grounding check rejected off the Feed, only when a note is owed', async () => {
    await seed([article('a1'), article('a2'), article('a3')]);

    await batchPropagateScores([
      { id: 'a1', relevance: 0.6, reason: FOREIGN },
      { id: 'a2', relevance: 0.6, reason: GROUNDED },
      { id: 'a3', relevance: 0.2, reason: FOREIGN },
    ]);

    expect(['a1', 'a2', 'a3'].filter(isNoteHeld)).toEqual(['a1']);
  });

  it('releases the hold once its own note lands', async () => {
    await seed([article('a1')]);
    await batchPropagateScores([{ id: 'a1', relevance: 0.6, reason: FOREIGN }]);

    await saveReason('a1', GROUNDED);

    expect(isNoteHeld('a1')).toBe(false);
  });
});

describe('the note in the reader language', () => {
  afterEach(() => clearNoteHolds());

  // Shares no word with the article: the local sentence is never checked against it.
  const POLISH = 'Ten raport portowy dotyczy twojej pracy.';
  const local = { text: POLISH, language: 'pl' };
  const note = async (id: string) => {
    const r = await row(id);
    return { status: r.status, reason: r.reason, reasonLocal: r.reasonLocal, reasonLocalLanguage: r.reasonLocalLanguage };
  };
  const both = { status: 'complete', reason: GROUNDED, reasonLocal: POLISH, reasonLocalLanguage: 'pl' };
  const none = { reason: '', reasonLocal: null, reasonLocalLanguage: null };

  it('stores both sentences on every path that writes a note', async () => {
    await seed([article('a1'), article('a2'), article('a3')]);
    await toReasonPending('a2');

    await saveScoringResult('a1', { relevance: 0.8, reason: GROUNDED, reasonSkipped: false, local });
    await saveReason('a2', GROUNDED, local);
    await batchPropagateScores([{ id: 'a3', relevance: 0.8, reason: GROUNDED, local }]);

    for (const id of ['a1', 'a2', 'a3']) expect(await note(id)).toEqual(both);
  });

  it('stores neither when the English note does not fit the article, and leaves the row owed', async () => {
    await seed([article('a1'), article('a2'), article('a3')]);
    await toReasonPending('a2');

    await saveScoringResult('a1', { relevance: 0.8, reason: FOREIGN, reasonSkipped: false, local });
    await saveReason('a2', FOREIGN, local);
    await batchPropagateScores([{ id: 'a3', relevance: 0.8, reason: FOREIGN, local }]);

    for (const id of ['a1', 'a2', 'a3']) expect(await note(id)).toEqual({ status: 'reason_pending', ...none });
    const logged = JSON.stringify((logger.warn as jest.Mock).mock.calls);
    expect(logged).not.toContain(FOREIGN);
    expect(logged).not.toContain(POLISH);
  });

  it('judges a copied figure on the English sentence alone', async () => {
    await seed([article('a1', { title_en: 'Cold wave grips Bhopal, mercury below 7 degrees', description_en: 'The cold wave alert stays.' })]);

    await batchPropagateScores([{ id: 'a1', relevance: 0.6, reason: 'Cold wave in Bhopal, down to 9 degrees.', local: { text: 'Mroz w Bhopalu.', language: 'pl' } }]);

    expect(await note('a1')).toEqual({ status: 'reason_pending', ...none });
  });

  it('drops the local sentence with a false home, and scores exactly as without one', async () => {
    await addFact('Lives in the Netherlands');
    const ede = article('ede', { title_en: 'Syrian man, 21, arrested in Ede; may have been planning an attack', geo_tags: [{ city: 'Ede', countryCode: 'NLD' }] as never });
    const EDE_NOTE = 'Terrorism investigation in Ede, where you live, involves a planned attack, creating an immediate safety concern for your home city.';
    await seed([ede, { ...ede, _id: 'plain' }]);

    await saveScoringResult('ede', { relevance: 0.8, rawScore: 0.85, reason: EDE_NOTE, reasonSkipped: false, local });
    await saveScoringResult('plain', { relevance: 0.8, rawScore: 0.85, reason: EDE_NOTE, reasonSkipped: false });

    const scores = async (id: string) => ({ ...(await snapshot(id)), scoredAt: 0 });
    expect(await scores('ede')).toEqual(await scores('plain'));
    expect(await scores('ede')).toMatchObject({ relevance: 0.6, rawScore: 0.6, status: 'complete' });
    expect(await note('ede')).toMatchObject({ reasonLocal: null, reasonLocalLanguage: null });
  });

  it('clears the old local sentence on a later write without one', async () => {
    await seed([article('a1')]);
    await batchPropagateScores([{ id: 'a1', relevance: 0.6, reason: GROUNDED, local }]);
    await batchPropagateScores([{ id: 'a1', relevance: 0.6, reason: GROUNDED }]);

    expect(await note('a1')).toMatchObject({ reason: GROUNDED, reasonLocal: null, reasonLocalLanguage: null });
  });

  it('keeps both of the row own sentences when an empty copy lands', async () => {
    await seed([article('a1')]);
    await saveScoringResult('a1', { relevance: 0.6, reason: GROUNDED, reasonSkipped: false, local });

    await batchPropagateScores([{ id: 'a1', relevance: 0.72, reason: '', local }]);

    expect(await note('a1')).toMatchObject({ reason: GROUNDED, reasonLocal: POLISH, reasonLocalLanguage: 'pl' });
  });

  it('keeps both sentences on screen when a late answer arrives', async () => {
    await seed([article('a1')]);
    await saveScoringResult('a1', { relevance: 0.6, reason: GROUNDED, reasonSkipped: false, local });

    await saveReason('a1', 'The harbour report changes your commute.', { text: 'Inne zdanie.', language: 'pl' });
    await saveScoringResult('a1', { relevance: 0.9, reason: '', reasonSkipped: false });

    expect(await note('a1')).toEqual(both);
  });
});

describe('batchMarkAsScoredByIds', () => {
  it('writes relevance 0, an empty note and complete', async () => {
    await seed([article('a1'), article('a2')]);
    await toComplete('a1');

    await batchMarkAsScoredByIds(['a1', 'a2']);

    for (const id of ['a1', 'a2']) {
      expect(await snapshot(id)).toMatchObject({ status: 'complete', relevance: 0, reason: '' });
    }
  });

  it('tolerates a row deleted mid-flight: updates the survivors, no throw', async () => {
    await seed([article('a1')]);

    await expect(batchMarkAsScoredByIds(['a1', 'gone'])).resolves.toBeUndefined();

    expect((await snapshot('a1')).status).toBe('complete');
  });

  it('is a no-op for no ids, or only missing ones', async () => {
    await expect(batchMarkAsScoredByIds([])).resolves.toBeUndefined();
    await expect(batchMarkAsScoredByIds(['gone-1', 'gone-2'])).resolves.toBeUndefined();
  });
});

describe('batchMarkExcluded', () => {
  it('zeroes every score, clears the note and writes the terminal status', async () => {
    await seed([article('a1')]);
    await saveScoringResult('a1', { relevance: 0.8, reason: GROUNDED, reasonSkipped: false, computedScore: 0.5, rawScore: 0.6 });

    await batchMarkExcluded(['a1'], T0 + HOUR);

    expect(await snapshot('a1')).toMatchObject({ status: 'excluded', relevance: 0, reason: '', rawScore: 0, computedScore: 0 });
  });

  it('stamps scored_at only when it is still null: a purge sweep does not slide an existing time', async () => {
    await seed([article('scored'), article('fresh')]);
    await toComplete('scored');

    await batchMarkExcluded(['scored', 'fresh'], T0 + HOUR);

    expect((await snapshot('scored')).scoredAt).toBe(T0);
    expect((await snapshot('fresh')).scoredAt).toBe(T0 + HOUR);
  });

  it('stamps the current time by default', async () => {
    await seed([article('a1')]);
    jest.setSystemTime(T0 + 2 * HOUR);

    await batchMarkExcluded(['a1']);

    expect((await snapshot('a1')).scoredAt).toBe(T0 + 2 * HOUR);
  });

  it('tolerates a row deleted mid-flight and a call with nothing to do', async () => {
    await seed([article('a1')]);

    await expect(batchMarkExcluded(['a1', 'gone'])).resolves.toBeUndefined();
    await expect(batchMarkExcluded([])).resolves.toBeUndefined();
    await expect(batchMarkExcluded(['gone'])).resolves.toBeUndefined();

    expect((await snapshot('a1')).status).toBe('excluded');
  });
});

// MERA-APP-53/55: every row of a batch can be hard-deleted (48h sweep, clear, prune) while it is in flight.
describe('a batch whose rows were all deleted underneath it', () => {
  it('is a no-op for every marker', async () => {
    await seed([article('a1'), article('a2')]);
    await deleteSuggestionsByServerIds(['a1', 'a2']);

    await expect(batchResetToUnscored(['a1', 'a2'])).resolves.toBeUndefined();
    await expect(batchMarkReasonSkipped(['a1', 'a2'])).resolves.toBeUndefined();
    await expect(batchMarkGateSkipped(['a1', 'a2'])).resolves.toBeUndefined();
    await expect(batchMarkExcluded(['a1', 'a2'])).resolves.toBeUndefined();
    await expect(batchMarkAsScoredByIds(['a1', 'a2'])).resolves.toBeUndefined();
    await expect(batchPropagateScores([{ id: 'a1', relevance: 0.5, reason: GROUNDED }])).resolves.toEqual([]);
  });
});

describe('batchResetToUnscored (the un-exclude direction)', () => {
  it('sends an excluded row back to unscored with every score cleared', async () => {
    await seed([article('a1')]);
    await saveScoringResult('a1', { relevance: 0.8, reason: GROUNDED, reasonSkipped: false, computedScore: 0.5, rawScore: 0.6, scoreComponentsJson: '{"mode":"math"}' });
    await toExcluded('a1');

    await batchResetToUnscored(['a1']);

    expect(await snapshot('a1')).toMatchObject({
      status: 'unscored',
      relevance: 0,
      reason: '',
      rawScore: null,
      computedScore: null,
      scoreComponentsJson: null,
      scoredAt: null,
    });
  });

  it('tolerates a row deleted mid-flight and a call with nothing to do', async () => {
    await seed([article('a1')]);
    await toExcluded('a1');

    await expect(batchResetToUnscored(['a1', 'gone'])).resolves.toBeUndefined();
    await expect(batchResetToUnscored([])).resolves.toBeUndefined();

    expect((await snapshot('a1')).status).toBe('unscored');
  });
});

describe('the two reason-skipped markers', () => {
  it('batchMarkReasonSkipped writes complete, keeping the score and writing no note', async () => {
    await seed([article('a1'), article('a2')]);
    await toReasonPending('a1', 0.3);

    await batchMarkReasonSkipped(['a1', 'a2', 'gone']);

    expect(await snapshot('a1')).toMatchObject({ status: 'complete', relevance: 0.3, reason: '' });
    expect((await snapshot('a2')).status).toBe('complete');
    await expect(batchMarkReasonSkipped([])).resolves.toBeUndefined();
  });

  // Not `complete`: a gated row is ABOVE the render gate and would show with a blank note.
  it('batchMarkGateSkipped writes reason_skipped and KEEPS the real relevance', async () => {
    await seed([article('a1')]);
    await toReasonPending('a1', 0.8);

    await batchMarkGateSkipped(['a1', 'gone']);

    expect(await snapshot('a1')).toMatchObject({ status: 'reason_skipped', relevance: 0.8, reason: '' });
    await expect(batchMarkGateSkipped([])).resolves.toBeUndefined();
  });
});

describe('batchPropagateScores', () => {
  it('copies the donor verdict and completes the row when a note came with it', async () => {
    await seed([article('a1'), article('a2')]);

    await batchPropagateScores([
      { id: 'a1', relevance: 0.72, reason: GROUNDED },
      { id: 'a2', relevance: 0.72, reason: GROUNDED },
    ]);

    for (const id of ['a1', 'a2']) {
      expect(await snapshot(id)).toMatchObject({ status: 'complete', relevance: 0.72, reason: GROUNDED });
    }
  });

  // An EMPTY copy means the donor had nothing to donate. Stamping `complete` produced a visible,
  // note-less row the sweep (reason_pending only) can never reach.
  it('leaves reason_pending when the donated note is empty or only whitespace', async () => {
    await seed([article('a1'), article('a2')]);

    await batchPropagateScores([
      { id: 'a1', relevance: 0.72, reason: '' },
      { id: 'a2', relevance: 0.72, reason: '   \n ' },
    ]);

    for (const id of ['a1', 'a2']) {
      expect(await snapshot(id)).toMatchObject({ status: 'reason_pending', relevance: 0.72, reason: '' });
    }
  });

  it('returns the ids it left owing a note, and only those', async () => {
    await seed([article('a1'), article('a2'), article('a3')]);

    const left = await batchPropagateScores([
      { id: 'a1', relevance: 0.72, reason: GROUNDED },
      { id: 'a2', relevance: 0.72, reason: '' },
      // Below the reason gate: finalized, never owed.
      { id: 'a3', relevance: 0.2, reason: '' },
    ]);

    expect(left).toEqual(['a2']);
  });

  it('never clears a note the row already had: reason-presence is monotonic', async () => {
    await seed([article('a1')]);
    await toComplete('a1', 0.6, 'Its own harbour note.');

    await batchPropagateScores([{ id: 'a1', relevance: 0.72, reason: '' }]);

    expect(await snapshot('a1')).toMatchObject({ reason: 'Its own harbour note.', relevance: 0.72, status: 'reason_pending' });
  });

  it('trims the donated note', async () => {
    await seed([article('a1')]);

    await batchPropagateScores([{ id: 'a1', relevance: 0.72, reason: `  ${GROUNDED}  ` }]);

    expect((await snapshot('a1')).reason).toBe(GROUNDED);
  });

  it('copies a donor sentence that fits the recipient', async () => {
    await seed([article('a1')]);

    await batchPropagateScores([{ id: 'a1', relevance: 0.72, reason: GROUNDED }]);

    expect(await snapshot('a1')).toMatchObject({ reason: GROUNDED, status: 'complete' });
  });

  it('applies the entries whose row is still there when another was deleted mid-flight', async () => {
    await seed([article('a1')]);

    await expect(
      batchPropagateScores([
        { id: 'a1', relevance: 0.72, reason: GROUNDED },
        { id: 'gone', relevance: 0.72, reason: GROUNDED },
      ]),
    ).resolves.toEqual([]);
    await expect(batchPropagateScores([])).resolves.toEqual([]);
    await expect(batchPropagateScores([{ id: 'gone', relevance: 0.5, reason: 'x' }])).resolves.toEqual([]);

    expect((await snapshot('a1')).status).toBe('complete');
  });
});

// A row's gate is chosen by the scorer that produced ITS score, so the vintage travels per row.
// A global flip would silently and permanently delete quantised v1 scores.
describe('the scorer vintage is a property of each row', () => {
  it('two rows inheriting different vintages in one propagation keep their own', async () => {
    await seed([article('v3'), article('legacy'), article('unstamped')]);

    await batchPropagateScores([
      { id: 'v3', relevance: 0.7, reason: GROUNDED, scoredWithV3: true },
      { id: 'legacy', relevance: 0.7, reason: GROUNDED, scoredWithV3: false },
      { id: 'unstamped', relevance: 0.7, reason: GROUNDED },
    ]);

    expect((await snapshot('v3')).scoredWithV3).toBe(true);
    expect((await snapshot('legacy')).scoredWithV3).toBe(false);
    // a pre-v50 donor carries no flag: the recipient reads as the legacy vintage
    expect((await snapshot('unstamped')).scoredWithV3).toBeNull();
  });

  it('a score written by this scorer re-stamps only its own row', async () => {
    await seed([article('v3'), article('other')]);
    // Still owed a note, so the score can be written again (a row showing its note never is).
    await withVintage('v3', 0.7, true, '');
    await withVintage('other', 0.7, true, '');

    await saveScoringResult('v3', { relevance: 0.7, reason: GROUNDED, reasonSkipped: false });

    expect((await snapshot('v3')).scoredWithV3).toBe(false);
    expect((await snapshot('other')).scoredWithV3).toBe(true);
  });

  it('a reset leaves every vintage as it was, and the next score re-stamps it', async () => {
    await seed([article('a1'), article('a2')]);
    await withVintage('a1', 0.7, true);
    await withVintage('a2', 0.7, null);
    await batchMarkExcluded(['a1']);

    await batchResetToUnscored(['a1']);

    expect((await snapshot('a1')).scoredWithV3).toBe(true);
    expect((await snapshot('a2')).scoredWithV3).toBeNull();
    await saveScoringResult('a1', { relevance: 0.5, reason: GROUNDED, reasonSkipped: false });
    expect((await snapshot('a1')).scoredWithV3).toBe(false);
  });
});

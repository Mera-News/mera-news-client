// A card says "saved" only for a call whose result says facts were stored.
import { deriveCard } from '@/lib/chat-session/cards/derive-fact-cards';

const TRIP = 'Trip to New York, 27 March to 10 April';

describe('a save call that stored nothing draws no Saved card', () => {
  const input = { extracted_user_information: [{ statement: TRIP }] };
  it.each([
    ['held for the travel question', { staged: false, note: 'The app asks how they travel. Write nothing.' }],
    ['already waiting on a card', { staged: false, alreadyWaiting: [TRIP] }],
    ['refused after a no', { error: 'They said no.', refused: true }],
    ['no result fields', {}],
  ])('%s', (_name, result) => {
    expect(deriveCard({ id: 't', name: 'saveExtractedFacts', input, status: 'done', result })).toBeNull();
  });

  it('an older result that counts its stored facts still does', () => {
    expect(deriveCard({ id: 't', name: 'saveExtractedFacts', input, status: 'done', result: { success: true, factsSaved: 1 } }))
      .toEqual({ action: 'saved', statements: [TRIP], factIds: [] });
  });
});

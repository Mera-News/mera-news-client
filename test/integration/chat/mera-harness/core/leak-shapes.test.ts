// Fact ids, raw attribute keys and the names of the prompt's own parts are loop
// internals: a reply carrying one is re-asked, never shown as written.

import { leaksInternals } from '@/lib/mera-harness/core/prose';

it.each([
  'I see you have existing fact n2 about your profession.',
  "I found fact n2, 'profession: role, employer, and field', which was saved as 'Plays cricket on weekends'.",
  '* Lives in Amsterdam Oost, North Holland, Netherlands, EU (replaces n3)',
  'Please let me know which fact you would like to remove:\n- [f1] Lives in Porto, Portugal\n- [f2] Works as an architect',
  'That is fact 6k2m9xq0p3r7t1vw on your profile.',
  'Facts:\n- profession: Works as a school principal\n- location: Lives in Rotterdam',
  "Mera's reference text does not contain instructions on how to delete your account.",
  'Answer from Known Facts in the context block. No tool needed.',
  'Saved under location: neighborhood/area, city, and country.',
  'Okay, mostly the older road bridges. Where are you originally from?',
])('%s leaks', (text) => expect(leaksInternals(text)).toBe(true));

it.each([
  '* **Location:** You live in Rotterdam, South Holland, Netherlands.\n* **Profession:** You work as a teacher.',
  'Here are the facts I have on you so far: Lives in Amsterdam, and a law student.',
  'What kind of nursing do you do?',
  'The A2 and the N201 are both closed today.',
  'Flight KL1234 lands at 10:00.',
  'Ik heb je vermelding van twee kinderen.',
])('%s does not leak', (text) => expect(leaksInternals(text)).toBe(false));

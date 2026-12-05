// The privacy answer is true: the profile is kept on the device, and cloud chat
// sends the message and the facts it needs, encrypted, to a confidential model.
import { MERA_EXPLAINER_SECTIONS } from '@/lib/news-harness/prompts/mera-explainer-content';

it('never says the profile never leaves the device', () => {
  const text = MERA_EXPLAINER_SECTIONS.privacy_what_leaves_device;
  expect(text).not.toMatch(/never leaves/i);
  expect(text).toMatch(/encrypted to a confidential AI model/);
  expect(text).not.toMatch(/[—–]/);
});

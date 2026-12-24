// The shipped router is the last measured body, byte for byte, and the body before
// it (the next step's control) still differs from it.
import { createHash } from 'node:crypto';
import { registerAgentArm, resetAgentArmsForTest } from '@/lib/mera-harness/core/arms';
import { buildRouterPrompt } from '@/lib/mera-harness/core/router-prompt';
import { loadSkill } from '@/lib/mera-harness/core/skill-loader';
import { ACK_CAPABILITY_ROUTER_BODY, ANSWER_FIRST_ROUTER_BODY, NEWS_ASK_ROUTER_BODY, PLACELESS_ASK_ROUTER_BODY, ROUTINE_ROUTER_BODY } from '@/lib/mera-harness/eval/onemera-arms';

afterEach(() => resetAgentArmsForTest());

const leg0 = (arm?: string): string =>
  createHash('sha256')
    .update(['CONFIG', 'ONBOARDING'].map((surface) => buildRouterPrompt({ surface: surface as 'CONFIG', languageName: 'English', arm })).join('\n'))
    .digest('hex');

it('router.md is the answer-first body, byte for byte, and differs from the bodies before it', () => {
  expect(loadSkill('router')?.trim()).toBe(ANSWER_FIRST_ROUTER_BODY.trim());
  expect(ANSWER_FIRST_ROUTER_BODY).not.toBe(PLACELESS_ASK_ROUTER_BODY);
  expect(PLACELESS_ASK_ROUTER_BODY).not.toBe(ROUTINE_ROUTER_BODY);
  expect(ROUTINE_ROUTER_BODY).not.toBe(NEWS_ASK_ROUTER_BODY);
  expect(ROUTINE_ROUTER_BODY).not.toContain('can search the web');
});

it('a news ask without follow or track is a fact, and a routine of the day is an interest', () => {
  const body = loadSkill('router') ?? '';
  expect(body).toContain('with or without a place) without saying follow or\n  track is **new_fact** interest');
  expect(body).not.toMatch(/Only asking to see news[^\n]*\n[^\n]*\*\*follow_story\*\*/);
  expect(body).toContain('is **interest**, even when it\n  names work');
});

it('the ack-capability body, the next control, still builds a different leg-0 prompt', () => {
  registerAgentArm({ id: 'next-control', description: 'control', routerBody: ACK_CAPABILITY_ROUTER_BODY });
  expect(leg0('next-control')).not.toBe(leg0());
});

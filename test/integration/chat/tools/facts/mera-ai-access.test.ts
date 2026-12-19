// Without Mera AI access: every chat entry is refused and routed to the host, no topic job is made
// for a saved fact, and the explainer's plan sentences come from the host or not at all.
import { handleExplainMera, startTopicGeneration } from '@/lib/chat-tools/tool-handlers';
import { jobRows } from '@/test/integration/chat/inference/kit';
import { useFloatingChatStore } from '@/lib/stores/floating-chat-store';
import { openMeraChat } from '@/lib/chat-session/open-mera-chat';
import { __setReadingPlansForTests } from '@/lib/subscription/reading-plans';
import { testHost } from '@/test/helpers';
import { resetChatModules } from '@/test/integration/chat/_helpers';

const blocked: string[] = [];

beforeEach(async () => {
  await resetChatModules();
  blocked.length = 0;
  testHost.onMeraAiBlocked = (from) => void blocked.push(from);
});
afterEach(() => {
  delete testHost.meraAiAllowed;
  delete testHost.onMeraAiBlocked;
  delete testHost.explainerPlanCopy;
  __setReadingPlansForTests(null);
});

describe('chat entries', () => {
  it('expand() and openMeraChat open nothing and call onMeraAiBlocked when access is off', () => {
    testHost.meraAiAllowed = () => false;
    useFloatingChatStore.getState().expand({ kind: 'persona' } as never);
    openMeraChat({ kind: 'persona' } as never, { draft: 'hello' });
    expect(useFloatingChatStore.getState().isExpanded).toBe(false);
    expect(useFloatingChatStore.getState().pendingDraft).toBeNull();
    expect(blocked).toEqual(['chat', 'chat']);
  });

  it('opens when access is on, and on a host with no gate member', () => {
    useFloatingChatStore.getState().expand({ kind: 'persona' } as never);
    expect(useFloatingChatStore.getState().isExpanded).toBe(true);
    useFloatingChatStore.getState().reset();
    testHost.meraAiAllowed = () => true;
    useFloatingChatStore.getState().expand({ kind: 'persona' } as never);
    expect(useFloatingChatStore.getState().isExpanded).toBe(true);
    expect(blocked).toEqual([]);
  });
});

describe('topic generation for a saved fact', () => {
  it('queues nothing while access is off', async () => {
    testHost.meraAiAllowed = () => false;
    await startTopicGeneration([{ id: 'f1', statement: 'Plays chess' }] as never);
    expect(await jobRows('topic_gen')).toEqual([]);
  });
});

describe('explainer plan sentences', () => {
  const plans = async () =>
    ((await handleExplainMera({ topics: ['plans_and_limits'] })) as { sections: { text: string }[] }).sections[0].text;

  it('leaves no token behind and no sentence when the host gives none', async () => {
    const text = await plans();
    expect(text).not.toMatch(/\{\{|\}\}/);
    expect(text).not.toMatch(/\d MB/);
  });

  it('fills each token with the host sentence, once, led by a space and ended by a full stop', async () => {
    testHost.explainerPlanCopy = () => ({ freeKeeps: 'Following stories stays free', offer: '  Mera AI access starts free for 30 days.  ' });
    const text = await plans();
    expect(text).toContain('. Following stories stays free. ');
    expect(text.match(/Following stories stays free\./g)).toHaveLength(1);
    expect(text).toContain(' Mera AI access starts free for 30 days.');
    expect(text).not.toMatch(/\{\{|\}\}/);
  });

  it('drops a host sentence that still holds a token, and reads $ in a sentence literally', async () => {
    testHost.explainerPlanCopy = () => ({ freeKeeps: 'Leaked {{PLAN_TRIAL}}', offer: 'It costs $& nothing' });
    const text = await plans();
    expect(text).not.toMatch(/\{\{|\}\}/);
    expect(text).toContain('It costs $& nothing.');
  });

  it('names the plans from the host and never hard-codes a name', async () => {
    __setReadingPlansForTests({ starter: 4_000_000, individual: 10_000_000, professional: 30_000_000 });
    expect(await plans()).toContain('10 MB on the standard plan and 30 MB on the larger plan (3 times more than the standard plan).');
    testHost.explainerPlanCopy = () => ({ planNames: { individual: 'Plan A', professional: 'Plan B' } });
    expect(await plans()).toContain('10 MB on Plan A and 30 MB on Plan B (3 times more than Plan A).');
  });
});

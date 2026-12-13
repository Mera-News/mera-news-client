/**
 * The routing lanes. Every model call names one; the router ranks profiles per lane.
 * Kept dependency-free so stores and components can import it without pulling the router.
 */
/** `translate` is the in-app browser's page text: the table's translate entry (else its own models, then scoring's chain), its own deadline, and its exhaustion is no outage. */
export type Lane = 'chat-tools' | 'chat-single' | 'scoring' | 'topics' | 'background' | 'translate';

export const LANES: readonly Lane[] = ['chat-tools', 'chat-single', 'scoring', 'topics', 'background', 'translate'];

/** The lanes chat-in-cloud lets through while On this phone. */
export const CHAT_LANES: readonly Lane[] = ['chat-tools', 'chat-single'];

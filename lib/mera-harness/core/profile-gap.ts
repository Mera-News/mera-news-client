// mera-harness/core: the next subject a profile setup turn asks about. PURE, RN-free.
//
// Computed from Known Facts rather than left to the model: asked to pick the
// missing subject itself, it asked for a home or a job already on file.

import { isOriginStatement, isExpatStatement } from './combined-fact';
import { attributeKey, isLocationKey, isRelationalStatement } from './fact-subject';
import { LIVES_IN } from '../../algorithms/lives-in';
import type { AgentPersonaFact } from './core';

export type ProfileSubject = 'home' | 'work' | 'family' | 'origin' | 'interest';

const WORK_KEYS = new Set(['profession', 'company', 'seniority', 'sub_industry', 'fields_studied', 'professional_licenses', 'work']);
const FAMILY_KEYS = new Set(['partner', 'children', 'parents_location', 'parents_health_topics', 'family_locations', 'family']);
const ORIGIN_KEYS = new Set(['background', 'nationality', 'passport_countries', 'origin']);

function subjectOf(fact: AgentPersonaFact): ProfileSubject | null {
  const key = attributeKey(fact.attribute);
  const statement = (fact.statement ?? '').trim();
  if (isLocationKey(fact.attribute) || (LIVES_IN.test(statement) && !isRelationalStatement(statement))) return 'home';
  if (WORK_KEYS.has(key) || /^(works|studies|retired|self-employed)\b/i.test(statement)) return 'work';
  if (ORIGIN_KEYS.has(key) || isOriginStatement(statement) || isExpatStatement(statement)) return 'origin';
  if (FAMILY_KEYS.has(key) || isRelationalStatement(statement)) return 'family';
  return null;
}

/** The order a setup asks in: what moves the feed most comes first. */
const ORDER: readonly ProfileSubject[] = ['home', 'work', 'family', 'origin'];

/** The first subject in ORDER that no fact covers; 'interest' once all four are on file. */
export function nextProfileSubject(facts: readonly AgentPersonaFact[]): ProfileSubject {
  const have = new Set(facts.map(subjectOf));
  return ORDER.find((s) => !have.has(s)) ?? 'interest';
}

const ASK: Record<ProfileSubject, string> = {
  home: 'where they live',
  work: 'what they do for work',
  family: 'their family: a partner, children or parents',
  origin: 'where they are originally from',
  interest: 'a sport, team or hobby they follow',
};

/** The note on a profile setup leg. */
export function profileSetupNote(facts: readonly AgentPersonaFact[]): string {
  return `Ask them about: ${ASK[nextProfileSubject(facts)]}.`;
}

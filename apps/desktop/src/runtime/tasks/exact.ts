// Owns: how a task combines inherited constraints and validates explicit requests before any handoff.
// Never: substitutes a catalog alias or uses a mutable task preference to persist a constraint.

import type { ExactRoute } from '../../shared/model/providers.ts';
import type { ModelCatalog } from '../contracts.ts';
import type { NextRoute } from '../agents/next-route.ts';
import { assertExactChoice, mergeExact, validateExact } from '../routing/exact.ts';

export function taskExact(
  catalog: ModelCatalog | undefined, inherited?: ExactRoute, requested?: ExactRoute,
  preference?: Pick<NextRoute, 'effort' | 'modelId'>,
): ExactRoute | undefined {
  const exact = mergeExact(inherited, requested === undefined ? undefined : validateExact(requested, catalog?.list() ?? []));
  assertExactChoice(exact, preference?.modelId, preference?.effort);
  return exact;
}

/** An idempotent retry may reuse a stricter task, never an unconstrained one for restricted work. */
export function coversExact(stored?: ExactRoute, required?: ExactRoute): boolean {
  if (!required) return true;
  return stored?.model === required.model && stored.effort === required.effort &&
    (!required.accountId || stored.accountId === required.accountId);
}

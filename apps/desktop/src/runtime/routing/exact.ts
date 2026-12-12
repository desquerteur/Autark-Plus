// Owns: immutable request constraints shared by agents, child jobs and routing.
// Never: resolves an alias, clamps effort, selects a replacement or changes stored preferences.
import { WorkforceError } from '../../shared/errors.ts';
import type { ExactRoute, ModelInfo } from '../../shared/model/providers.ts';
import { EFFORT_ORDER } from '../models/efforts.ts';

export const exactRouteSchema = {
  type: 'object', additionalProperties: false, required: ['model', 'effort'],
  description: 'Require this exact catalog model and effort on an included plan. Wait rather than substitute. Child work inherits it.',
  properties: {
    model: { type: 'string', minLength: 1, maxLength: 200 },
    effort: { type: 'string', enum: [...EFFORT_ORDER] },
    accountId: { type: 'string', minLength: 1, maxLength: 200, description: 'Optional: lock to this included-plan account.' },
  },
};

function shape(value: ExactRoute): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['model', 'effort', 'accountId'].includes(key)) ||
      typeof value.model !== 'string' || !/^[^:\s]+:\S+$/.test(value.model) || !EFFORT_ORDER.includes(value.effort) ||
      (value.accountId !== undefined && (typeof value.accountId !== 'string' || !/^\S+$/.test(value.accountId)))) {
    throw new WorkforceError('bad_request', 'An exact route requires a canonical provider:model ID, effort and optionally a single account ID.');
  }
}

export function assertExactChoice(exact: ExactRoute | undefined, model?: string, effort?: string): void {
  if (exact === undefined) return;
  shape(exact);
  if ((model !== undefined && model !== exact.model) || (effort !== undefined && effort !== exact.effort)) {
    throw new WorkforceError('forbidden', 'This work requires exactly ' + exact.model + '/' + exact.effort + '. No substitute allowed.');
  }
}

export function mergeExact(...values: (ExactRoute | undefined)[]): ExactRoute | undefined {
  let result: ExactRoute | undefined;
  for (const value of values) {
    if (value === undefined) continue;
    shape(value);
    assertExactChoice(result, value.model, value.effort);
    if (result?.accountId && value.accountId && result.accountId !== value.accountId) {
      throw new WorkforceError('forbidden', 'This work requires a different account. No substitution allowed.');
    }
    const accountId: string | undefined = result?.accountId ?? value.accountId;
    result = Object.freeze({ model: value.model, effort: value.effort, ...(accountId ? { accountId } : {}) });
  }
  return result;
}

export function validateExact(value: ExactRoute, models: readonly ModelInfo[]): ExactRoute {
  shape(value);
  const model = models.find(item => item.id === value.model);
  if (!model || model.id !== model.provider + ':' + model.model || !model.efforts.includes(value.effort)) {
    throw new WorkforceError('bad_request', 'Select a canonical catalog model and a supported effort for exact routing.');
  }
  return mergeExact(value)!;
}

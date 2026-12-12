// Owns: fail-closed routing at selection, account settlement and the final dispatch boundary.
// Never: uses a family alias, interprets a routing reason as authority, or starts an engine.
import { WorkforceError } from '../../shared/errors.ts';
import { exactQuotaBlocked } from '../../shared/model/plan-quota.ts';
import { accountCharge } from '../../shared/model/charge.ts';
import type { Account, ExactRoute, ModelInfo, RouteDecision } from '../../shared/model/providers.ts';
import { isHealthy } from '../accounts/candidates.ts';
import type { RuntimeServices } from '../contracts.ts';
import { BY_REQUEST } from './previous.ts';
import type { Pool } from './pool.ts';

export function exactUnavailable(exact: ExactRoute): never {
  throw new WorkforceError('unavailable', 'Waiting for exactly ' + exact.model + '/' + exact.effort +
    ' on an eligible included plan' + (exact.accountId ? ' (locked account)' : '') + '. No substitute started.');
}

function eligible(exact: ExactRoute, model: ModelInfo, account: Account, now: number): boolean {
  return account.provider === model.provider && account.enabled && (!exact.accountId || account.id === exact.accountId) &&
    (!model.accounts.length || model.accounts.includes(account.id)) && account.auth === 'cli' &&
    accountCharge(account) === 'plan' && account.plan?.trim().toLowerCase() !== 'api' &&
    isHealthy(account, now, model.model) && !exactQuotaBlocked(account.limits, now, model.model);
}

function matches(exact: ExactRoute, model: ModelInfo | undefined): model is ModelInfo {
  // ACP can continue after a refused session configuration; only these two adapters enforce the wire request.
  return !!model?.available && (model.engine === 'codex' || model.engine === 'claude') && model.engine === model.provider &&
    model.id === exact.model && model.provider + ':' + model.model === exact.model &&
    model.efforts.includes(exact.effort);
}

export function pickExact(exact: ExactRoute, models: ModelInfo[], pool: Pool, category: string, now: number): RouteDecision {
  const model = models.find(entry => entry.id === exact.model);
  if (!matches(exact, model)) return exactUnavailable(exact);
  const account = pool.runs(model)?.accounts.find(entry => eligible(exact, model, entry, now));
  if (!account) return exactUnavailable(exact);
  return { modelId: model.id, engine: model.engine, accountId: account.id, effort: exact.effort,
    category, by: BY_REQUEST, effortBy: 'request', reason: 'exact route required', alternatives: [] };
}

type Dispatch = { engine: { id: string }; model: string; account: Account };

export function guardExact(s: RuntimeServices, exact: ExactRoute | undefined, route: RouteDecision, dispatch?: Dispatch): void {
  if (!exact) return;
  const model = s.catalog.get(route.modelId);
  const account = s.accounts.get(route.accountId);
  const now = s.clock.now();
  if (!matches(exact, model) || route.modelId !== exact.model || route.effort !== exact.effort ||
      route.engine !== model.engine || !account || !eligible(exact, model, account, now) ||
      (dispatch && (dispatch.engine.id !== route.engine || dispatch.model !== model.model ||
        dispatch.account.id !== account.id || !eligible(exact, model, dispatch.account, now)))) {
    exactUnavailable(exact);
  }
}

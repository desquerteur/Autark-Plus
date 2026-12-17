// #53: lock before even showing the prompt. After an ambiguous RPC failure, a retry
// on this revision uses the same durable creation key, even if the first call succeeded.
// Owns: one mounted repeat control. Never: decides for the person.

import { newId } from '../../shared/ids.ts';

export function repeatIntent() {
  let pending = false;
  let key: string | undefined;
  return async (ask: () => Promise<boolean>, create: (key: string) => Promise<void>): Promise<void> => {
    if (pending) return;
    pending = true;
    try {
      if (!(await ask())) return;
      key ??= newId('req');
      await create(key);
      key = undefined;
    } finally {
      pending = false;
    }
  };
}

// #53 wave B piece 6 (upstream 7c0de77d, Plus port): a new task whose title is close to open work of the same owner
// or of the same quest gets a hint on creation – never a block. Plus has no task word index (upstream related.ts),
// so the candidates come straight from the open rows of that owner or quest and the title similarity decides.
// Owns: the similar-open lookup. Never: writes a task or refuses one.

import type { RuntimeServices } from '../contracts.ts';
import type { Task } from '../../shared/model/tasks.ts';
import { HUMAN_ID } from '../../shared/ids.ts';
import { similarity } from '../subconscious/text.ts';

/** Word overlap at which two titles count as possibly the same work. */
export const SIMILAR_MIN = 1 / 3;
const SCAN_MAX = 500;

interface Row { id: string; title: string; parent_id: string | null; assignee_kind: Task['assigneeKind']; assignee_id: string | null }

const ownerOf = (kind: Task['assigneeKind'], id: string | null | undefined): string | undefined => id ?? (kind === 'human' ? HUMAN_ID : undefined);

/** The open, non-private task most like `task` with the same owner or the same quest; undefined when none is close. */
export function similarOpen(services: Pick<RuntimeServices, 'db'>, task: Pick<Task, 'id' | 'title' | 'parentId' | 'assigneeKind' | 'assigneeId'>): Pick<Task, 'id' | 'title' | 'assigneeId'> | undefined {
  const owner = ownerOf(task.assigneeKind, task.assigneeId);
  const where: string[] = [];
  const params: string[] = [];
  if (owner === HUMAN_ID) { where.push(`(assignee_kind = 'human' AND (assignee_id IS NULL OR assignee_id = ?))`); params.push(HUMAN_ID); }
  else if (owner !== undefined) { where.push('assignee_id = ?'); params.push(owner); }
  if (task.parentId) { where.push('parent_id = ?'); params.push(task.parentId); }
  if (!where.length) return undefined;
  const rows = services.db.all<Row>(
    `SELECT id, title, parent_id, assignee_kind, assignee_id FROM tasks
     WHERE status IN ('open', 'waiting') AND COALESCE(private, 0) = 0 AND id != ? AND (${where.join(' OR ')})
     ORDER BY updated_at DESC LIMIT ${SCAN_MAX}`, [task.id, ...params]);
  let best: { row: Row; score: number } | undefined;
  for (const row of rows) {
    const score = similarity(task.title, row.title);
    if (score >= SIMILAR_MIN && (!best || score > best.score)) best = { row, score };
  }
  return best ? { id: best.row.id, title: best.row.title, assigneeId: ownerOf(best.row.assignee_kind, best.row.assignee_id) } : undefined;
}

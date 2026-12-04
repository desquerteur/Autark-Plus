// Autark-Plus #37 (upstream d7b42ac5, adapted): the task-ownership skill teaches the wave B task system in Plus words –
// plan checklist and point ids, handOver, similar open work, dated waits, bundled questions to the person and the
// stuck escalation – and names only arguments the Plus tools really take (never upstream's tasks.add / after vocabulary).
// Owns: these assertions only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { taskTools } from '../../../src/runtime/tools/builtin/tasks.ts';

const skill = readFileSync(new URL('../../../resources/skills/task-ownership/SKILL.md', import.meta.url), 'utf8');
const props = (name: string) => Object.keys((taskTools.find((tool) => tool.name === name)!.inputSchema as { properties: Record<string, unknown> }).properties);

test('#37: the task guidance covers wave B and names only Plus tool arguments', () => {
  for (const words of [/☑ 1\/3/, /p1, p2/, /`handOver`/, /`similar`/, /`until`/, /one card/, /manager hears of it/, /never the person/]) {
    assert.match(skill, words);
  }
  assert.ok(props('tasks.update').includes('handOver'));
  assert.ok(props('tasks.update').includes('until'));
  assert.ok(props('tasks.update').includes('plan'));
  assert.ok(props('tasks.create').includes('dependsOn'));
  assert.doesNotMatch(skill, /tasks\.add\b|`after`|`for`:/, 'no upstream tool vocabulary');
  const named = [...skill.matchAll(/`tasks\.(\w+)`/g)].map((match) => `tasks.${match[1]}`);
  for (const tool of named) assert.ok(taskTools.some((item) => item.name === tool), `${tool} exists in Plus`);
});

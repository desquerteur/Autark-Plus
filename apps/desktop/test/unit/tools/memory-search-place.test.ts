// knowledge.find searches the caller-visible memory tree unless the caller names folders (`in`: "memory/…").
// Shared folders are searchable; another agent's private memory is never visible, even with an explicit folder.
// Rule (e) – "without an embedder it says it matched words" – ended
// with the word index (lane find 14.11.2026): every find matches by words now, so its output carries no such note.
// Owns: these assertions only. Never: real models, network or timers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agent } from '../chat/harness.ts';
import { fixture } from '../context/fixture.ts';
import { findTools } from '../../../src/runtime/tools/builtin/find.ts';
import type { ToolContext, ToolOutput } from '../../../src/runtime/tools/types.ts';
import type { Agent } from '../../../src/shared/model/org.ts';

const tool = (name: string) => findTools.find((item) => item.name === name)!;
const textOf = (out: ToolOutput) => (out.content[0] as { text: string }).text;

function world() {
  const f = fixture();
  const vera = f.org.add(agent('ag_vera', 'Vera', { role: 'Video editor' }));
  const wes = f.org.add(agent('ag_wes', 'Wes', { role: 'Web developer' }));
  const ctxOf = (who: Agent): ToolContext => ({ agent: who, runId: 'run_mem', mode: 'general', services: f.services, signal: new AbortController().signal, status: () => {} });
  return { ...f, vera, wes, ctxOf };
}

test('knowledge.find searches shared and own memory, respecting explicit folders without exposing another agent', async () => {
  const f = world();
  f.knowledge.memoryWrite({ folder: 'agents/ag_vera', title: 'Schnittliste Brenner', text: 'Die Schnittliste für die Kanzlei Brenner liegt beim Projekt.' });
  f.knowledge.memoryWrite({ folder: 'company/kunden', title: 'Versandregel Kanzlei Brenner', text: 'Die Kanzlei Brenner nimmt Unterlagen nur per Einschreiben an.' });
  f.knowledge.memoryWrite({ folder: 'agents/ag_wes', title: 'Webseite Kanzlei Brenner', text: 'Die Webseite der Kanzlei Brenner wird erneuert.' });
  const all = textOf(await tool('knowledge.find').run({ query: 'Kanzlei Brenner', kinds: ['note'] }, f.ctxOf(f.wes)));
  assert.doesNotMatch(all, /Schnittliste|ag_vera/, 'private titles and folder metadata stay hidden');
  assert.match(all, /Webseite Kanzlei Brenner/, 'own private memory remains searchable');
  assert.match(all, /Versandregel Kanzlei Brenner/);
  const privateFolder = textOf(await tool('knowledge.find').run({ query: 'Kanzlei Brenner', in: ['memory/agents/ag_vera'], kinds: ['note'] }, f.ctxOf(f.wes)));
  assert.match(privateFolder, /^Nothing fits\./, 'naming a private folder does not grant access');
  assert.doesNotMatch(privateFolder, /Schnittliste|ag_vera/);
  const own = textOf(await tool('knowledge.find').run({ query: 'Kanzlei Brenner', in: ['memory/agents/ag_vera'], kinds: ['note'] }, f.ctxOf(f.vera)));
  assert.match(own, /Schnittliste Brenner/, 'the same note is visible to its actual owner');
  const named = textOf(await tool('knowledge.find').run({ query: 'Kanzlei Brenner', in: ['memory/company/kunden'] }, f.ctxOf(f.wes)));
  assert.match(named, /Versandregel Kanzlei Brenner/);
  assert.doesNotMatch(named, /Schnittliste/, 'the folder the caller named, no other');
  assert.doesNotMatch(named, /Webseite/, 'explicit shared folders exclude even own private memory');
});

test('without an embedder knowledge.find matches the words – an inflection and a compound too – and says nothing about an embedder', async () => {
  const f = world();
  Object.assign(f.services, { vectors: { available: () => false } });
  f.knowledge.memoryWrite({ folder: 'company/kunden', title: 'Zahlungsregel Hartwig Gießerei', text: 'Die Hartwig Gießerei bekommt Angebote nur gegen Vorkasse.' });
  const none = textOf(await tool('knowledge.find').run({ query: 'Segelboot Winterlager', kinds: ['note'] }, f.ctxOf(f.wes)));
  assert.match(none, /^Nothing fits\./);
  const found = textOf(await tool('knowledge.find').run({ query: 'Angebotspreis für die Gießereien von Hartwig', kinds: ['note'] }, f.ctxOf(f.wes)));
  assert.match(found, /^- \[note:company:kunden:[^\]]+\] memory note "Zahlungsregel Hartwig Gießerei"/m);
  assert.doesNotMatch(found, /embedder/);
});

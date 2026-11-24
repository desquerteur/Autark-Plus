// task_dm3sz5fe (24.11.2026), Plus #49: the rail shows every plan (BCAC2C92: "alle Pläne sehen – nicht nur +1"); Plus's
// badge keeps the picture in the ring and the weekly % on its own line (AF-009), where a full "100%" fits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hiddenEdges } from '../../../src/ui/shell/quota-stack.ts';

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');

test('a scrolled stack marks the edges that hide badges', () => {
  assert.deepEqual(hiddenEdges(0, 300, 300), { above: false, below: false });
  assert.deepEqual(hiddenEdges(0, 300, 420), { above: false, below: true });
  assert.deepEqual(hiddenEdges(60, 300, 420), { above: true, below: true });
  assert.deepEqual(hiddenEdges(120, 300, 420), { above: true, below: false });
  assert.deepEqual(hiddenEdges(0.5, 300, 300.6), { above: false, below: false }, 'fractional layout is no hidden badge');
});

test('every plan has its badge: no cap, no "+n", the stack scrolls instead of a fixed height', () => {
  const rail = read('src/ui/shell/QuotaRail.tsx');
  assert.doesNotMatch(rail, /VISIBLE|usage-more|\.slice\(0,/);
  assert.match(rail, /list\.map\(\(entry\) => <Badge/);
  const css = read('src/ui/styles/shell.css');
  const stack = css.slice(css.indexOf('.usage-stack {'), css.indexOf('}', css.indexOf('.usage-stack {')));
  assert.doesNotMatch(stack, /max-height/);
  assert.match(stack, /overflow: hidden auto/);
  assert.match(css, /\.usage-stack\.more-below \{ mask-image/);
});

test('Plus: the stack stays the tour\'s accounts target, each badge keeps its picture and the weekly % line', () => {
  const rail = read('src/ui/shell/QuotaRail.tsx');
  assert.match(rail, /class=\{`usage-stack[^\n]*data-tour="accounts"/);
  assert.match(rail, /<AccountAvatar provider=\{entry\.provider\}/);
  assert.match(rail, /<span class="usage-value tabular">\{weekly === undefined \? '–' : `\$\{weekly\}%`\}<\/span>/);
});

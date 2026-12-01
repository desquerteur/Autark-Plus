// Konrad 27.11.2026 (the local voice's licence, OpenRAIL-M, asks for a clear notice that its speech is machine-generated):
// "AI voice (machine-generated)" stands for as long as a call shows – in Autark-Plus's call view (ui/chat/call/CallOverlay.tsx,
// full and mini; upstream's floating call card is not mounted here, style.md "Call"), in every ring notice (the PC's OS
// notice and the phones' push body: shared/model/call.ts ringBody; the window's status line: call-notices.ts) and in the
// Android app's incoming call notice (CallNotice's header line, CallVoiceNote.TEXT – the same words). The view has no DOM
// test here, so its markup and style are read from the sources: the line is rendered unconditionally.
// Owns: these assertions only. Never: a DOM, a phone or a runtime.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AI_VOICE_NOTICE, ringBody } from '../../../src/shared/model/call.ts';

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const ANDROID = '../../../../android/app/src/main/java/com/teydralab/autark/android/';

test('the words, and a ring notice\'s body: the notice first (a long why is cut at its end), then why', () => {
  assert.equal(AI_VOICE_NOTICE, 'AI voice (machine-generated)');
  assert.equal(ringBody('Logo decision'), 'AI voice (machine-generated)\nLogo decision');
  assert.equal(ringBody(''), 'AI voice (machine-generated)');
});

test('call view: the full view and the mini window show the notice whatever the call does', () => {
  const view = read('../../../src/ui/chat/call/CallOverlay.tsx');
  assert.match(view, /<p class="call-ai-voice">\{AI_VOICE_NOTICE\}<\/p>/, 'the full view: its own line under the status, not behind a condition');
  assert.match(view, /<span class="call-mini-ai">\{AI_VOICE_NOTICE\}<\/span>/, 'the mini window: its own line under the status');
  const css = read('../../../src/ui/styles/call.css');
  for (const name of ['call-ai-voice', 'call-mini-ai']) {
    const rule = new RegExp(`\\.${name} \\{[^}]*\\}`).exec(css)?.[0] ?? '';
    assert.ok(rule, `${name} has a rule`);
    assert.doesNotMatch(rule, /display: none|visibility: hidden|opacity: 0/);
  }
});

test('Android: the incoming call notice carries the same words in its header line', () => {
  const note = read(`${ANDROID}CallVoiceNote.java`);
  assert.ok(note.includes(`public static final String TEXT = "${AI_VOICE_NOTICE}";`), 'the same words as the page');
  assert.match(read(`${ANDROID}CallNotice.java`), /\.setSubText\(CallVoiceNote\.TEXT\)/, 'the ring notice: its header line');
});

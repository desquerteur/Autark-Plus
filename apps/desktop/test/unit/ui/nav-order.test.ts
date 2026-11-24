// Feedback 20031F6D (owner 21.11.2026, "die sachen würde ich gerne selber drag and drop anordnen wie ich will"), Plus #49:
// the left rail's destinations take the person's own order (src/ui/shell/nav-order.ts), kept in settings.preferences.navOrder.
// A saved order applies to the destinations this version has: ids it no longer knows drop out, destinations the saved
// list does not name (a newer version's, or Plus's own next to an upstream order) come after the named ones in their
// default order; a drag, Alt+Arrow and the menu's Move up/down move one destination; Reset order is the default again (saved as []).
// Owns: these assertions. Never: renders (the real rail and phone tabs are checked in test/ui/rail-order-window.test.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_NAV_ORDER, dropNav, isDefaultNav, moveNav, navToSave, orderNav } from '../../../src/ui/shell/nav-order.ts';
import { DESTINATIONS } from '../../../src/ui/lib/vocab.ts';

const KEYS = DEFAULT_NAV_ORDER;
const DEFAULT = ['day', 'tasks', 'chats', 'projects', 'schedules', 'team'];

test('the default order is Plus\'s rail: My day, Work, Chats, Projects, Schedules, Team', () => {
  assert.deepEqual([...KEYS], DEFAULT);
  for (const key of KEYS) assert.ok(DESTINATIONS[key], `${key} has a name`);
});

test('nothing saved shows the default order', () => {
  assert.deepEqual(orderNav(KEYS, undefined), DEFAULT);
  assert.deepEqual(orderNav(KEYS, null), DEFAULT);
  assert.deepEqual(orderNav(KEYS, []), DEFAULT);
});

test('a saved order applies', () => {
  const saved = ['team', 'schedules', 'day', 'chats', 'projects', 'tasks'];
  assert.deepEqual(orderNav(KEYS, saved), saved);
});

test('ids this version no longer has drop out, duplicates and non-strings are ignored', () => {
  assert.deepEqual(orderNav(KEYS, ['home', 'team', 'work', 'chats', 'day', 'tasks', 'projects', 'schedules']), ['team', 'chats', 'day', 'tasks', 'projects', 'schedules']);
  assert.deepEqual(orderNav(KEYS, ['team', 'team', 7 as unknown as string, 'chats']), ['team', 'chats', 'day', 'tasks', 'projects', 'schedules']);
});

test('a destination the saved order does not name still appears, after the named ones (an upstream-only order keeps My day, Projects, Schedules)', () => {
  assert.deepEqual(orderNav(KEYS, ['team', 'tasks', 'chats']), ['team', 'tasks', 'chats', 'day', 'projects', 'schedules']);
  assert.deepEqual(orderNav(['tasks', 'chats', 'team', 'files'] as const, ['team', 'chats', 'tasks']), ['team', 'chats', 'tasks', 'files']);
});

test('a saved value that is not a list reads as the default', () => {
  assert.deepEqual(orderNav(KEYS, 'team' as unknown as string[]), DEFAULT);
});

test('dropping a destination on another takes that one\'s place', () => {
  const order = ['tasks', 'chats', 'team'] as const;
  assert.deepEqual(dropNav(order, 'team', 'tasks'), ['team', 'tasks', 'chats']);
  assert.deepEqual(dropNav(order, 'tasks', 'team'), ['chats', 'team', 'tasks']);
  assert.deepEqual(dropNav(order, 'chats', 'tasks'), ['chats', 'tasks', 'team']);
  assert.deepEqual(dropNav(KEYS, 'schedules', 'day'), ['schedules', 'day', 'tasks', 'chats', 'projects', 'team']);
  assert.equal(dropNav(order, 'chats', 'chats'), null, 'on itself: no change');
  assert.equal(dropNav(order, 'chats', 'files' as never), null, 'an unknown target: no change');
});

test('Alt+Arrow and Move up/down move one step, not past the ends', () => {
  assert.deepEqual(moveNav(KEYS, 'chats', -1), ['day', 'chats', 'tasks', 'projects', 'schedules', 'team']);
  assert.deepEqual(moveNav(KEYS, 'chats', 1), ['day', 'tasks', 'projects', 'chats', 'schedules', 'team']);
  assert.equal(moveNav(KEYS, 'day', -1), null);
  assert.equal(moveNav(KEYS, 'team', 1), null);
});

test('what is saved: the whole order, or [] when it is the default (Reset order)', () => {
  const moved = ['team', 'day', 'tasks', 'chats', 'projects', 'schedules'] as const;
  assert.deepEqual(navToSave(KEYS, moved), [...moved]);
  assert.deepEqual(navToSave(KEYS, KEYS), []);
  assert.equal(isDefaultNav(KEYS, KEYS), true);
  assert.equal(isDefaultNav(KEYS, moved), false);
  assert.deepEqual(orderNav(KEYS, navToSave(KEYS, KEYS)), DEFAULT);
});

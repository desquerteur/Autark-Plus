// Synthetic values only: grouped stored secrets and short labelled values must not escape the vault's matcher.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Redactor } from '../../../src/runtime/secrets/redact.ts';

test('stored card values are masked despite page grouping, without changing unrelated short numbers', () => {
  const redactor = new Redactor();
  redactor.set('test-card', '5555555555554444');
  redactor.set('test-cvc', '737');
  assert.equal(redactor.redact('Card: 5555 5555 5555 4444'), 'Card: secret://test-card');
  assert.equal(redactor.redact('Card: 5555-5555-5555-4444'), 'Card: secret://test-card');
  assert.equal(redactor.redact('CVC: 737'), 'CVC: secret://test-cvc');
  assert.equal(redactor.redact('Room 737'), 'Room 737');
  assert.equal(redactor.redact('CVC: 17370'), 'CVC: 17370');
});

test('removing or replacing a stored value also removes its grouped and short matchers', () => {
  const redactor = new Redactor();
  redactor.set('test-card', '5555555555554444');
  redactor.set('test-card', '4111111111111111');
  assert.equal(redactor.redact('5555 5555 5555 4444'), '5555 5555 5555 4444');
  assert.equal(redactor.redact('4111 1111 1111 1111'), 'secret://test-card');
  redactor.set('test-cvc', '737');
  redactor.remove('test-cvc');
  assert.equal(redactor.redact('CVC: 737'), 'CVC: 737');
  redactor.remove('test-card');
  assert.equal(redactor.redact('4111 1111 1111 1111'), '4111 1111 1111 1111');
});

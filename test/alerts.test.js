'use strict';
/* Алерты: условия срабатывания по типам направлений. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateAlert } = require('../public/lib/alerts.js');

const mk = (dir, level) => ({ dir, level, state: 'active', startSide: null });

test('«выше»: не срабатывает под уровнем, срабатывает при пересечении', () => {
  const a = mk('above', 290);
  assert.equal(evaluateAlert(a, 289).hit, false);
  assert.equal(evaluateAlert(a, 290).hit, true);
  assert.equal(evaluateAlert(a, 295).hit, true);
});

test('«ниже»: не срабатывает над уровнем, срабатывает при провале', () => {
  const a = mk('below', 230000);
  assert.equal(evaluateAlert(a, 231500).hit, false);
  assert.equal(evaluateAlert(a, 229800).hit, true);
});

test('«пересечение»: сторона фиксируется при первом наблюдении', () => {
  const a = mk('cross', 290);
  assert.equal(evaluateAlert(a, 292).hit, false);
  assert.equal(a.startSide, 'above');
});

test('«пересечение»: ждёт на своей стороне, срабатывает на другой', () => {
  const a = mk('cross', 290);
  evaluateAlert(a, 292); /* зафиксировали 'above' */
  assert.equal(evaluateAlert(a, 291).hit, false);
  const res = evaluateAlert(a, 288.5);
  assert.equal(res.hit, true);
  assert.equal(res.how, 'пересёк сверху вниз');
});

test('«пересечение»: срабатывание снизу вверх', () => {
  const a = mk('cross', 290);
  evaluateAlert(a, 288); /* 'below' */
  const res = evaluateAlert(a, 291);
  assert.equal(res.hit, true);
  assert.equal(res.how, 'пересёк снизу вверх');
});

test('сработавший и неактивный алерты не пересчитываются', () => {
  const fired = { dir: 'above', level: 100, state: 'fired' };
  assert.equal(evaluateAlert(fired, 200).hit, false);
  const a = mk('above', 100);
  assert.equal(evaluateAlert(a, null).hit, false);
});

test('перевзведение сбрасывает сторону пересечения', () => {
  const a = mk('cross', 290);
  evaluateAlert(a, 292);
  assert.equal(a.startSide, 'above');
  a.state = 'active';
  a.startSide = null; /* как при перевзведении */
  evaluateAlert(a, 288);
  assert.equal(a.startSide, 'below');
});

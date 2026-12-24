'use strict';
/* Единая модель котировки: автодостройка полей и флаг intraday. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeQuote } = require('../src/quotes.js');

test('normalizeQuote: считает change и changePercent из price/previousClose', () => {
  const q = normalizeQuote({ price: 110, previousClose: 100 });
  assert.equal(q.change, 10);
  assert.equal(q.changePercent, 10);
  assert.equal(q.intraday, false);
});

test('normalizeQuote: считает previousClose из price и change', () => {
  const q = normalizeQuote({ price: 90, change: -10 });
  assert.equal(q.previousClose, 100);
  assert.equal(q.changePercent, -10);
});

test('normalizeQuote: достраивает 4Ч и Час спарклайны из intraday-ряда', () => {
  const base = 1700000000000;
  const day = [];
  for (let i = 0; i < 60; i++) day.push([base + i * 5 * 60_000, 100 + i]);
  const q = normalizeQuote({ price: 159, previousClose: 100, spark: day });
  assert.equal(q.intraday, true);
  assert.ok(q.spark4h.length >= 2);
  assert.ok(q.sparkHour.length >= 2);
  /* последние точки часового окна — хвост ряда */
  assert.equal(q.sparkHour[q.sparkHour.length - 1][1], 159);
});

test('normalizeQuote: без интрадей-данных ставит intraday=false и пустые массивы', () => {
  const q = normalizeQuote({ price: 100, change: 0, spark: null });
  assert.equal(q.intraday, false);
  assert.deepEqual(q.spark, []);
  assert.deepEqual(q.spark4h, []);
  assert.deepEqual(q.sparkHour, []);
});

test('normalizeQuote: не ломает notFound/unavailable и не мутирует исходник', () => {
  const nf = { symbol: 'XXX', notFound: true };
  assert.equal(normalizeQuote(nf), nf);
  const raw = { price: 10, previousClose: 8, spark: null };
  normalizeQuote(raw);
  assert.equal(raw.spark, null);
  assert.equal(raw.change, undefined);
});

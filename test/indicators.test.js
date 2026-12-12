'use strict';
/* Индикаторы: эталонные значения и согласованность. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { calcEMA, calcRSI, calcMACD } = require('../public/lib/indicators.js');

test('RSI: до периода — null', () => {
  const r = calcRSI([1, 2, 3, 4, 5], 4);
  assert.deepEqual(r.slice(0, 4), [null, null, null, null]);
});

test('RSI: эталонный набор Уайлдера (14) = 70.46', () => {
  const w = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84,
    46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
  const r = calcRSI(w, 14);
  assert.ok(Math.abs(r[14] - 70.46) < 0.5, `получено ${r[14]}`);
});

test('RSI: монотонный рост = 100, падение = 0', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  const down = Array.from({ length: 30 }, (_, i) => 100 - i);
  assert.equal(calcRSI(up, 14)[29], 100);
  assert.equal(calcRSI(down, 14)[29], 0);
});

test('RSI: период по умолчанию 22', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 100 + Math.sin(i) * 3);
  const r22 = calcRSI(closes);
  const rExplicit = calcRSI(closes, 22);
  assert.deepEqual(r22, rExplicit);
  assert.equal(r22[21], null);
  assert.ok(r22[22] != null);
});

test('EMA: ручной расчёт (seed SMA, k=0.5)', () => {
  assert.deepEqual(calcEMA([10, 11, 12, 13], 3), [null, null, 11, 12]);
});

test('MACD: длины, разогрев, согласованность гистограммы', () => {
  const series = [];
  let v = 100, seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 200; i++) { v *= 1 + (rnd() - 0.5) * 0.03; series.push(v); }
  const m = calcMACD(series, 12, 26, 9);
  assert.equal(m.macd.length, 200);
  assert.equal(m.signal.length, 200);
  assert.equal(m.hist.length, 200);
  assert.equal(m.macd[24], null);
  assert.ok(m.macd[25] != null);
  assert.ok(m.signal.some((x) => x != null));
  for (let i = 0; i < 200; i++) {
    const a = m.macd[i], s = m.signal[i], h = m.hist[i];
    if (a != null && s != null) assert.ok(Math.abs(h - (a - s)) < 1e-9);
    if (a == null) assert.equal(h, null);
  }
});

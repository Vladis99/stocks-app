'use strict';
/* Индикаторы: эталонные значения и согласованность. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { calcEMA, calcSMA, calcRSI, calcMACD, calcATR } = require('../public/lib/indicators.js');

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

test('RSI: период по умолчанию 14 (классический)', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 100 + Math.sin(i) * 3);
  const r14 = calcRSI(closes);
  const rExplicit = calcRSI(closes, 14);
  assert.deepEqual(r14, rExplicit);
  assert.equal(r14[13], null);
  assert.ok(r14[14] != null);
});

test('EMA: ручной расчёт (seed SMA, k=0.5)', () => {
  assert.deepEqual(calcEMA([10, 11, 12, 13], 3), [null, null, 11, 12]);
});

test('EMA: восстановление после разогрева и длинные периоды', () => {
  /* на постоянном ряду EMA любого периода равна самому значению */
  const flat = new Array(250).fill(50);
  for (const period of [20, 50, 100, 200]) {
    const r = calcEMA(flat, period);
    assert.equal(r[period - 2], null, `period ${period}: до разогрева null`);
    assert.ok(Math.abs(r[period - 1] - 50) < 1e-9, `period ${period}: seed`);
    assert.ok(Math.abs(r[249] - 50) < 1e-9, `period ${period}: хвост`);
  }
  /* EMA 200 на 199 значениях не существует — ровно этого и ждём */
  assert.ok(calcEMA(new Array(199).fill(1), 200).every((v) => v === null));
  assert.ok(calcEMA(new Array(200).fill(1), 200)[199] != null);
});

test('SMA: среднее последних N и null до разогрева', () => {
  assert.deepEqual(calcSMA([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.deepEqual(calcSMA([1, 2, 3, 4, 5], 1), [1, 2, 3, 4, 5]);
  assert.ok(calcSMA([1, 2, 3], 5).every((v) => v === null));
});

test('SMA 200: скользящее окно не «плывёт» (сверка с наивной реализацией)', () => {
  const closes = [];
  let v = 100, seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 400; i++) { v *= 1 + (rnd() - 0.5) * 0.03; closes.push(v); }
  const fast = calcSMA(closes, 200);
  for (const i of [199, 250, 399]) {
    let sum = 0;
    for (let j = i - 199; j <= i; j++) sum += closes[j];
    assert.ok(Math.abs(fast[i] - sum / 200) < 1e-9, `i=${i}`);
  }
});

test('ATR: постоянный диапазон даёт постоянный ATR', () => {
  const points = [];
  for (let i = 0; i < 30; i++) points.push([i, 100, 0, 100, 101, 99]); /* TR = 2 */
  const atr = calcATR(points, 14);
  assert.equal(atr[13], null, 'до разогрева — null');
  assert.ok(Math.abs(atr[14] - 2) < 1e-9);
  assert.ok(Math.abs(atr[29] - 2) < 1e-9);
});

test('ATR: сглаживание Уайлдера реагирует постепенно, а не скачком', () => {
  const points = [];
  for (let i = 0; i < 20; i++) points.push([i, 100, 0, 100, 101, 99]); /* TR = 2 */
  for (let i = 20; i < 25; i++) points.push([i, 100, 0, 100, 102, 98]); /* TR = 4 */
  const atr = calcATR(points, 14);
  assert.ok(Math.abs(atr[19] - 2) < 1e-9);
  assert.ok(Math.abs(atr[20] - (2 * 13 + 4) / 14) < 1e-9, `получено ${atr[20]}`);
  assert.ok(atr[24] > atr[20] && atr[24] < 4, 'ATR подтягивается к новому диапазону');
});

test('ATR: мало баров — все null (без выдуманных значений)', () => {
  const points = [];
  for (let i = 0; i < 10; i++) points.push([i, 100, 0, 100, 101, 99]);
  assert.ok(calcATR(points, 14).every((v) => v === null));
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

'use strict';
/* Индикаторы: эталонные значения и согласованность. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { calcEMA, calcSMA, calcRSI, calcMACD, calcATR, calcVolumeProfile } = require('../public/lib/indicators.js');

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

test('Профиль объёма: равномерное распределение свечи по строкам', () => {
  /* одна свеча low=0 high=100, объём 100, 10 строк по 10 единиц цены → по 10 в строку */
  const p = calcVolumeProfile([[1, 50, 100, 45, 100, 0]], { rows: 10 });
  assert.ok(p);
  assert.equal(p.rows.length, 10);
  assert.ok(Math.abs(p.totalVolume - 100) < 1e-9);
  for (const r of p.rows) assert.ok(Math.abs(r.volume - 10) < 1e-9);
  assert.ok(Math.abs(p.maxVolume - 10) < 1e-9);
});

test('Профиль объёма: покупки и продажи по направлению свечи', () => {
  const points = [
    [1, 110, 60, 100, 110, 100], /* рост */
    [2, 100, 40, 110, 110, 100], /* падение */
  ];
  const p = calcVolumeProfile(points, { rows: 2 });
  assert.ok(p);
  assert.ok(Math.abs(p.rows[0].up - 30) < 1e-9);
  assert.ok(Math.abs(p.rows[0].down - 20) < 1e-9);
  assert.ok(Math.abs(p.rows[1].up - 30) < 1e-9);
  assert.ok(Math.abs(p.rows[1].down - 20) < 1e-9);
  for (const r of p.rows) assert.ok(Math.abs(r.up + r.down - r.volume) < 1e-9);
});

test('Профиль объёма: POC — максимум, зона стоимости непрерывна и ≥ 70%', () => {
  const points = [
    [1, 105, 10, 100, 110, 100],
    [2, 205, 100, 200, 210, 200], /* основной объём около 200 */
    [3, 305, 20, 300, 310, 300],
  ];
  const p = calcVolumeProfile(points, { rows: 30, valueArea: 0.7 });
  assert.ok(p);
  assert.ok(p.poc > 195 && p.poc < 215, `POC около 200, получено ${p.poc}`);
  assert.ok(p.vaLowIndex <= p.pocIndex && p.pocIndex <= p.vaHighIndex);
  const sumVA = p.rows.slice(p.vaLowIndex, p.vaHighIndex + 1)
    .reduce((s, r) => s + r.volume, 0);
  assert.ok(sumVA >= p.totalVolume * 0.7 - 1e-9);
  for (const r of p.rows) assert.ok(r.volume >= 0);
});

test('Профиль объёма: без объёмов — null, плоский диапазон не ломает расчёт', () => {
  assert.equal(calcVolumeProfile([], { rows: 10 }), null);
  assert.equal(calcVolumeProfile([[1, 100, 0, 100, 100, 100]], { rows: 10 }), null);
  const flat = calcVolumeProfile([[1, 100, 50, 100, 100, 100]], { rows: 4 });
  assert.ok(flat);
  assert.ok(Math.abs(flat.rows[flat.pocIndex].volume - 50) < 1e-9);
  assert.ok(Math.abs(flat.totalVolume - 50) < 1e-9);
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

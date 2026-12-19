'use strict';
/* Ось времени: сжатие разрывов, обратимость, инвариантность к зуму. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTimeAxis } = require('../public/lib/axis.js');

const D = 86400000;
const pad = { l: 60, r: 70 };
const iw = 800;

function dailyTwoWeeks() {
  const ts = [];
  let t = Date.UTC(2026, 10, 2); // понедельник
  for (let week = 0; week < 2; week++) {
    for (let d = 0; d < 5; d++) ts.push(t + d * D);
    t += 7 * D;
  }
  return ts;
}

test('все соседние свечи на одинаковом расстоянии — без дыр и слипания', () => {
  const ts = dailyTwoWeeks();
  const a = buildTimeAxis(ts, 0, ts.length, pad, iw);
  const weekday = a.X(ts[1]) - a.X(ts[0]);
  const weekend = a.X(ts[5]) - a.X(ts[4]);
  assert.ok(Math.abs(weekend - weekday) < 0.01, `${weekend.toFixed(2)}px против ${weekday.toFixed(2)}px`);
  for (let i = 1; i < ts.length; i++) {
    const d = a.X(ts[i]) - a.X(ts[i - 1]);
    assert.ok(Math.abs(d - weekday) < 0.01, `шаг ${i}: ${d.toFixed(2)}px`);
  }
});

test('нерегулярные 4Ч-метки (3ч, 5ч, 8ч) тоже дают равный шаг', () => {
  const H = 3600000;
  const ts = [0, 3 * H, 7 * H, 15 * H, 23 * H, 26 * H, 34 * H];
  const a = buildTimeAxis(ts, 0, ts.length, pad, iw);
  const d0 = a.X(ts[1]) - a.X(ts[0]);
  for (let i = 1; i < ts.length; i++) {
    assert.ok(Math.abs((a.X(ts[i]) - a.X(ts[i - 1])) - d0) < 0.01);
  }
  /* обратное преобразование внутри слота всё ещё даёт реальное время */
  const mid = (ts[2] + ts[3]) / 2;
  assert.ok(Math.abs(a.invX(a.X(mid)) - mid) < 1000);
});

test('X монотонна по времени', () => {
  const ts = dailyTwoWeeks();
  const a = buildTimeAxis(ts, 0, ts.length, pad, iw);
  for (let i = 1; i < ts.length; i++) assert.ok(a.X(ts[i]) > a.X(ts[i - 1]));
});

test('invX(X(t)) = t (пиксели <-> время обратимы)', () => {
  const ts = dailyTwoWeeks();
  const a = buildTimeAxis(ts, 0, ts.length, pad, iw);
  for (const t of [ts[0], ts[4], ts[5], ts[9]]) {
    assert.ok(Math.abs(a.invX(a.X(t)) - t) < 1000, `t=${t}`);
  }
});

test('положение свечей не зависит от зума', () => {
  const ts = dailyTwoWeeks();
  const full = buildTimeAxis(ts, 0, ts.length, pad, iw);
  const zoom = buildTimeAxis(ts, 3, 8, pad, iw);
  const rel = (axis, t) => (axis.X(t) - axis.X(ts[3])) / (axis.X(ts[7]) - axis.X(ts[3]));
  for (const t of [ts[3], ts[4], ts[5], ts[6], ts[7]]) {
    assert.ok(Math.abs(rel(full, t) - rel(zoom, t)) < 0.02, `t=${t}`);
  }
});

test('воздух справа масштабируется согласованно', () => {
  const ts = dailyTwoWeeks();
  const full = buildTimeAxis(ts, 0, ts.length, pad, iw);
  const zoom = buildTimeAxis(ts, 3, 8, pad, iw);
  const air = ts[9] + 2 * D;
  const rel = (axis) => (axis.X(air) - axis.X(ts[9])) / (axis.X(ts[9]) - axis.X(ts[8]));
  assert.ok(Math.abs(rel(full) - rel(zoom)) < 0.05);
});

test('края области точные', () => {
  const ts = dailyTwoWeeks();
  const a = buildTimeAxis(ts, 0, ts.length, pad, iw);
  assert.ok(Math.abs(a.X(ts[0]) - pad.l) < 0.01);
  assert.ok(Math.abs(a.X(a.t1) - (pad.l + iw)) < 0.01);
});

test('время до начала данных — левее края, а не приклеено к нему', () => {
  const ts = dailyTwoWeeks();
  const a = buildTimeAxis(ts, 0, ts.length, pad, iw);
  const before = ts[0] - 3 * D;
  assert.ok(a.X(before) < pad.l, 'якорь старше данных должен уходить левее графика');
  /* и обратное преобразование для него тоже честное */
  assert.ok(Math.abs(a.invX(a.X(before)) - before) < 1000);
  /* две разные старые даты не должны схлопываться в одну точку */
  assert.ok(a.X(ts[0] - 5 * D) < a.X(before));
});

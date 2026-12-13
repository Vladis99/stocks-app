'use strict';
/* Геометрия рисования: хит-тест и перетаскивание объектов. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { segDist, distToLine, hitDrawing, hitMeasure, hitAnyMeasure, applyDrawDrag } = require('../public/lib/drawing.js');

/* фейковая геометрия: X(t)=60+t/1000*800, Yp(v)=20+(1-(v-100)/100)*300 */
const g = {
  pad: { l: 60, r: 70 },
  iw: 800,
  priceTop: 20,
  priceH: 300,
  min: 100,
  max: 200,
  X: (t) => 60 + (t / 1000) * 800,
  Yp: (v) => 20 + (1 - (v - 100) / 100) * 300,
};

function drawings() {
  return { lines: [{ t1: 100, p1: 120, t2: 900, p2: 180 }], levels: [{ p: 130 }] };
}

test('segDist: на отрезке / перпендикуляр / за концом', () => {
  assert.ok(segDist(100, 100, 0, 0, 200, 200) < 1e-9);
  assert.ok(Math.abs(segDist(100, 0, 0, 0, 200, 200) - Math.SQRT1_2 * 100) < 1e-6);
  assert.ok(Math.abs(segDist(400, 0, 0, 0, 200, 200) - Math.hypot(200, 200)) < 1e-6);
});

test('hitDrawing: якоря, уровень, тело линии', () => {
  const d = drawings();
  let hit = hitDrawing(g, d, 142, 262); /* якорь 1 */
  assert.equal(hit.kind, 'anchor');
  assert.equal(hit.side, 1);
  hit = hitDrawing(g, d, 777, 78); /* якорь 2 */
  assert.equal(hit.kind, 'anchor');
  assert.equal(hit.side, 2);
  hit = hitDrawing(g, d, 400, 232); /* уровень 130 -> y=230 */
  assert.equal(hit.kind, 'level');
  hit = hitDrawing(g, d, 460, 170); /* середина линии */
  assert.equal(hit.kind, 'line');
});

test('hitDrawing: за концом отрезка не хватается, пустое место — null', () => {
  const d = drawings();
  assert.equal(hitDrawing(g, d, 820, 70), null);
  assert.equal(hitDrawing(g, d, 460, 40), null);
});

test('applyDrawDrag: якорь меняет конец линии', () => {
  const d = drawings();
  const L = d.lines[0];
  applyDrawDrag({ kind: 'anchor', line: L, side: 2 }, { t: 950, p: 190 });
  assert.equal(L.t2, 950);
  assert.equal(L.p2, 190);
});

test('applyDrawDrag: линия сдвигается целиком', () => {
  const d = drawings();
  const L = d.lines[0];
  const orig = { t1: L.t1, p1: L.p1, t2: L.t2, p2: L.p2 };
  applyDrawDrag(
    { kind: 'line', line: L, start: { t: 500, p: 170 }, orig },
    { t: 600, p: 160 });
  assert.equal(L.t1, orig.t1 + 100);
  assert.equal(L.p1, orig.p1 - 10);
  assert.equal(L.t2, orig.t2 + 100);
  assert.equal(L.p2, orig.p2 - 10);
});

test('applyDrawDrag: уровень двигается по цене', () => {
  const d = drawings();
  applyDrawDrag({ kind: 'level', level: d.levels[0] }, { t: 0, p: 142 });
  assert.equal(d.levels[0].p, 142);
});

test('hitMeasure: углы, рамка и пустое место', () => {
  const m = { t1: 100, p1: 120, t2: 900, p2: 180 };
  let hit = hitMeasure(g, m, 142, 262); /* угол 1 */
  assert.equal(hit.kind, 'measure-anchor');
  assert.equal(hit.side, 1);
  hit = hitMeasure(g, m, 778, 82); /* угол 2 */
  assert.equal(hit.kind, 'measure-anchor');
  assert.equal(hit.side, 2);
  hit = hitMeasure(g, m, 460, 170); /* внутри рамки */
  assert.equal(hit.kind, 'measure');
  assert.equal(hitMeasure(g, m, 460, 40), null); /* выше рамки */
  assert.equal(hitMeasure(g, null, 460, 170), null); /* линейки нет */
});

test('hitAnyMeasure: находит нужную линейку из нескольких', () => {
  const m1 = { t1: 100, p1: 120, t2: 300, p2: 140 };
  const m2 = { t1: 600, p1: 160, t2: 900, p2: 190 };
  const hit = hitAnyMeasure(g, [m1, m2], 740, 55); /* внутри второй */
  assert.equal(hit.kind, 'measure');
  assert.equal(hit.measure, m2);
  assert.equal(hitAnyMeasure(g, [m1, m2], 460, 40), null);
});

test('applyDrawDrag: угол и вся линейка перетаскиваются', () => {
  const m = { t1: 100, p1: 120, t2: 900, p2: 180 };
  applyDrawDrag({ kind: 'measure-anchor', measure: m, side: 2 }, { t: 950, p: 190 });
  assert.equal(m.t2, 950);
  assert.equal(m.p2, 190);

  const orig = { t1: m.t1, p1: m.p1, t2: m.t2, p2: m.p2 };
  applyDrawDrag(
    { kind: 'measure', measure: m, start: { t: 500, p: 150 }, orig },
    { t: 600, p: 140 });
  assert.equal(m.t1, orig.t1 + 100);
  assert.equal(m.p1, orig.p1 - 10);
  assert.equal(m.t2, orig.t2 + 100);
  assert.equal(m.p2, orig.p2 - 10);
});

test('distToLine меряет до отрезка, не до бесконечной прямой', () => {
  const L = { t1: 100, p1: 120, t2: 900, p2: 180 };
  assert.ok(distToLine(g, L, 460, 170) < 1); /* на отрезке */
  assert.ok(distToLine(g, L, 820, 70) > 7); /* на продолжении */
});

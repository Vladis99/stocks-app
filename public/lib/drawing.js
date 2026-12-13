/**
 * Геометрия рисования на графике: расстояния, хит-тест объектов
 * (якорь / уровень / тело линии) и применение перетаскивания.
 * Чистые функции: геометрия передаётся объектом g (X, Yp, pad, priceTop…).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StocksLib = Object.assign(root.StocksLib || {}, api);
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /** Расстояние от точки до отрезка в пикселях. */
  function segDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  /** Расстояние до линии-отрезка (якоря время x цена) в пикселях. */
  function distToLine(g, L, px, py) {
    return segDist(px, py, g.X(L.t1), g.Yp(L.p1), g.X(L.t2), g.Yp(L.p2));
  }

  /**
   * Что под курсором: якорь линии (9px) > уровень (6px) > тело линии (7px).
   * @param {object} g геометрия графика
   * @param {{lines:Array, levels:Array}} drawings
   */
  function hitDrawing(g, drawings, px, py) {
    if (!drawings) return null;
    for (const L of drawings.lines) {
      for (const side of [1, 2]) {
        const ax = g.X(side === 1 ? L.t1 : L.t2);
        const ay = g.Yp(side === 1 ? L.p1 : L.p2);
        if (Math.hypot(ax - px, ay - py) <= 9) return { kind: 'anchor', line: L, side };
      }
    }
    if (py >= g.priceTop - 3 && py <= g.priceTop + g.priceH + 3) {
      for (const lv of drawings.levels) {
        if (Math.abs(g.Yp(lv.p) - py) <= 6) return { kind: 'level', level: lv };
      }
    }
    for (const L of drawings.lines) {
      if (distToLine(g, L, px, py) <= 7) return { kind: 'line', line: L };
    }
    return null;
  }

  /**
   * Что под курсором у линейки: якорь (10px) или сама рамка.
   * @param {object} g геометрия графика
   * @param {{t1:number,p1:number,t2:number,p2:number}} m измерение
   */
  function hitMeasure(g, m, px, py) {
    if (!m) return null;
    const x1 = g.X(m.t1), y1 = g.Yp(m.p1);
    const x2 = g.X(m.t2), y2 = g.Yp(m.p2);
    for (const side of [1, 2]) {
      const ax = side === 1 ? x1 : x2;
      const ay = side === 1 ? y1 : y2;
      if (Math.hypot(ax - px, ay - py) <= 10) return { kind: 'measure-anchor', side, measure: m };
    }
    const bx = Math.min(x1, x2), by = Math.min(y1, y2);
    const bw = Math.abs(x2 - x1), bh = Math.abs(y2 - y1);
    if (px >= bx - 4 && px <= bx + bw + 4 && py >= by - 4 && py <= by + bh + 4) {
      return { kind: 'measure', measure: m };
    }
    return null;
  }

  /**
   * Первая линейка под курсором из массива измерений.
   */
  function hitAnyMeasure(g, measures, px, py) {
    for (const m of measures || []) {
      const hit = hitMeasure(g, m, px, py);
      if (hit) return hit;
    }
    return null;
  }

  /**
   * Применить точку курсора (в данных: {t, p}) к перетаскиваемому объекту.
   * Мутирует объект линии/уровня/линейки — сохранение делает вызывающий код.
   */
  function applyDrawDrag(dd, d) {
    if (!dd) return;
    if (dd.kind === 'anchor') {
      if (dd.side === 1) { dd.line.t1 = d.t; dd.line.p1 = d.p; }
      else { dd.line.t2 = d.t; dd.line.p2 = d.p; }
    } else if (dd.kind === 'line') {
      const dt = d.t - dd.start.t;
      const dp = d.p - dd.start.p;
      dd.line.t1 = dd.orig.t1 + dt;
      dd.line.p1 = dd.orig.p1 + dp;
      dd.line.t2 = dd.orig.t2 + dt;
      dd.line.p2 = dd.orig.p2 + dp;
    } else if (dd.kind === 'level') {
      dd.level.p = d.p;
    } else if (dd.kind === 'measure-anchor') {
      const m = dd.measure;
      if (dd.side === 1) { m.t1 = d.t; m.p1 = d.p; }
      else { m.t2 = d.t; m.p2 = d.p; }
    } else if (dd.kind === 'measure') {
      const m = dd.measure;
      const dt = d.t - dd.start.t;
      const dp = d.p - dd.start.p;
      m.t1 = dd.orig.t1 + dt;
      m.p1 = dd.orig.p1 + dp;
      m.t2 = dd.orig.t2 + dt;
      m.p2 = dd.orig.p2 + dp;
    }
  }

  return { segDist, distToLine, hitDrawing, hitMeasure, hitAnyMeasure, applyDrawDrag };
});

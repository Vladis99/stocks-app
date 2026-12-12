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
   * Применить точку курсора (в данных: {t, p}) к перетаскиваемому объекту.
   * Мутирует объект линии/уровня — сохранение делает вызывающий код.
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
    }
  }

  return { segDist, distToLine, hitDrawing, applyDrawDrag };
});

/**
 * Дивергенции цены и RSI — чистая логика без DOM.
 *
 * Бычья дивергенция: цена делает более низкий минимум, а RSI — более высокий
 * (падение слабеет). Медвежья: цена делает более высокий максимум, а RSI —
 * более низкий (рост слабеет).
 *
 * Пивоты ищутся по «локальному окну»: бар считается минимумом, если его low
 * не выше low всех соседей в пределах `pivot` баров с каждой стороны.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StocksLib = Object.assign(root.StocksLib || {}, api);
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /** Индексы локальных минимумов/максимумов по выбранной колонке свечей. */
  function findPivots(points, col, side, pivot) {
    const out = [];
    for (let i = pivot; i < points.length - pivot; i++) {
      const v = points[i][col];
      if (v == null) continue;
      let ok = true;
      for (let d = 1; d <= pivot && ok; d++) {
        const left = points[i - d][col];
        const right = points[i + d][col];
        if (left == null || right == null) { ok = false; break; }
        if (side === 'low' ? (left < v || right < v) : (left > v || right > v)) ok = false;
      }
      if (ok) out.push(i);
    }
    return out;
  }

  /**
   * Найти дивергенции в паре «свечи + RSI».
   * @param {Array} points свечи [ts, close, volume, open, high, low]
   * @param {Array} rsi значения RSI по тем же индексам (null в разогреве)
   * @param {Object} opts { pivot, minDiff, zone, maxScan }
   * @returns {Array<{kind:'bull'|'bear', i1:number, i2:number, price1:number,
   *                  price2:number, rsi1:number, rsi2:number}>}
   */
  function findDivergences(points, rsi, opts) {
    const o = Object.assign({ pivot: 3, minDiff: 1.5, minGap: 5, zone: 55, maxScan: 160 }, opts || {});
    if (!Array.isArray(points) || !Array.isArray(rsi) || points.length < o.pivot * 2 + 3) return [];

    const from = Math.max(0, points.length - o.maxScan);
    const lows = findPivots(points, 5, 'low', o.pivot).filter((i) => i >= from && rsi[i] != null);
    const highs = findPivots(points, 4, 'high', o.pivot).filter((i) => i >= from && rsi[i] != null);
    const out = [];

    for (let k = 1; k < lows.length; k++) {
      const i1 = lows[k - 1];
      const i2 = lows[k];
      if (i2 - i1 < o.minGap) continue;
      const p1 = points[i1][5];
      const p2 = points[i2][5];
      const r1 = rsi[i1];
      const r2 = rsi[i2];
      /* цена ниже, RSI выше — сила падения слабеет */
      if (p2 < p1 && r2 - r1 >= o.minDiff && r1 < o.zone) {
        out.push({ kind: 'bull', i1, i2, price1: p1, price2: p2, rsi1: r1, rsi2: r2 });
      }
    }

    for (let k = 1; k < highs.length; k++) {
      const i1 = highs[k - 1];
      const i2 = highs[k];
      if (i2 - i1 < o.minGap) continue;
      const p1 = points[i1][4];
      const p2 = points[i2][4];
      const r1 = rsi[i1];
      const r2 = rsi[i2];
      /* цена выше, RSI ниже — сила роста слабеет */
      if (p2 > p1 && r1 - r2 >= o.minDiff && r1 > 100 - o.zone) {
        out.push({ kind: 'bear', i1, i2, price1: p1, price2: p2, rsi1: r1, rsi2: r2 });
      }
    }

    out.sort((a, b) => a.i2 - b.i2);
    return out;
  }

  return { findPivots, findDivergences };
});

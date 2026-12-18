/**
 * Ось времени графика со сжатием «мёртвых» периодов.
 * Сжатие считается по ПОЛНОЙ истории, окно [i0, i1] лишь выбирает
 * видимый диапазон — поэтому при зуме линии и якоря не «уезжают»
 * относительно свечей. Чистая функция: ни DOM, ни состояния.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StocksLib = Object.assign(root.StocksLib || {}, api);
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /**
   * @param {number[]} allTs   метки времени ВСЕХ свечей (мс, по возрастанию)
   * @param {number}   i0      первый видимый индекс
   * @param {number}   i1      индекс «за последним» видимым
   * @param {{l:number,r:number}} pad  поля
   * @param {number}   iw      ширина области построения
   * @returns {{X:Function, invX:Function, t0:number, t1:number, tLast:number}}
   */
  function buildTimeAxis(allTs, i0, i1, pad, iw) {
    const n = allTs.length;
    if (n < 2) {
      const X0 = () => pad.l + iw / 2;
      return { X: X0, invX: () => allTs[0] || 0, t0: allTs[0] || 0, t1: allTs[0] || 0, tLast: allTs[0] || 0 };
    }
    const deltas = [];
    for (let i = 1; i < n; i++) {
      const d = allTs[i] - allTs[i - 1];
      if (d > 0) deltas.push(d);
    }
    deltas.sort((a, b) => a - b);
    const medStep = deltas.length ? deltas[Math.floor(deltas.length / 2)] : 86400000;
    const gapCap = Math.max(1, medStep * 1.3);
    const comp = new Array(n);
    comp[0] = 0;
    for (let i = 1; i < n; i++) {
      comp[i] = comp[i - 1] + Math.min(allTs[i] - allTs[i - 1], gapCap);
    }
    const slopeAt = (i) => {
      if (i + 1 < n) return (comp[i + 1] - comp[i]) / ((allTs[i + 1] - allTs[i]) || 1);
      if (i > 0) return (comp[i] - comp[i - 1]) / ((allTs[i] - allTs[i - 1]) || 1);
      return 1;
    };
    const compAt = (t) => {
      /* до начала данных — линейное продолжение ВЛЕВО, а не обрезка в 0:
         якорь линии/измерения из более старого периода не должен
         схлопываться в левый край (X = pad.l) и «приклеиваться» к нему */
      if (t <= allTs[0]) return (t - allTs[0]) * slopeAt(0);
      if (t >= allTs[n - 1]) return comp[n - 1] + (t - allTs[n - 1]) * slopeAt(n - 1);
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (allTs[mid] <= t) lo = mid; else hi = mid;
      }
      return comp[lo] + ((t - allTs[lo]) / ((allTs[hi] - allTs[lo]) || 1)) * (comp[hi] - comp[lo]);
    };
    const timeAt = (c) => {
      if (c <= comp[0]) return allTs[0] + c / (slopeAt(0) || 1);
      if (c >= comp[n - 1]) return allTs[n - 1] + (c - comp[n - 1]) / (slopeAt(n - 1) || 1);
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (comp[mid] <= c) lo = mid; else hi = mid;
      }
      return allTs[lo] + ((c - comp[lo]) / ((comp[hi] - comp[lo]) || 1)) * (allTs[hi] - allTs[lo]);
    };

    const first = Math.max(0, Math.min(i0, n - 1));
    const lastIdx = Math.max(first, Math.min(i1, n) - 1);
    const c0 = comp[first];
    const cSpan = Math.max(1, comp[lastIdx] - c0) * 1.15; /* +15% воздуха справа */
    const xAt = (c) => pad.l + ((c - c0) / cSpan) * iw;

    return {
      X: (t) => xAt(compAt(t)),
      invX: (px) => timeAt(c0 + ((px - pad.l) / iw) * cSpan),
      t0: allTs[first],
      t1: allTs[lastIdx] + (cSpan - (comp[lastIdx] - c0)) / (slopeAt(lastIdx) || 1),
      tLast: allTs[lastIdx],
    };
  }

  return { buildTimeAxis };
});

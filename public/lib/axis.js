/**
 * Ось времени графика с РАВНОМЕРНЫМ шагом между соседними свечами.
 *
 * Раньше ось сжимала «мёртвые» периоды по реальному времени (шаг = min(dt, 1.3×медианы)):
 * из-за нерегулярных меток свечей (4Ч-бар может начинаться в 03:00, 07:00, 10:00…)
 * соседние свечи то слипались (интервал 1–3 ч), то между ними появлялись дыры
 * (ночь/выходные). Теперь X-координата свечи — её порядковый номер: все соседние
 * свечи всегда на одинаковом расстоянии. Время в пиксели и обратно пересчитывается
 * линейной интерполяцией внутри слота между соседними метками, поэтому линии,
 * уровни, измерения и ховер продолжают жить в реальном времени.
 *
 * Ось считается по ПОЛНОЙ истории, окно [i0, i1] лишь выбирает видимый диапазон —
 * при зуме свечи и якоря не «уезжают» относительно друг друга.
 * Чистая функция: ни DOM, ни состояния.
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

    /* безопасный шаг времени около индекса i (для продолжения оси за края данных) */
    const stepAt = (i) => {
      if (i + 1 < n && allTs[i + 1] > allTs[i]) return allTs[i + 1] - allTs[i];
      if (i > 0 && allTs[i] > allTs[i - 1]) return allTs[i] - allTs[i - 1];
      return 86400000;
    };

    /* время -> индексная координата (бар i стоит в координате i) */
    const coordAt = (t) => {
      /* до начала данных — линейное продолжение ВЛЕВО, а не обрезка в 0:
         якорь линии/измерения из более старого периода не должен
         схлопываться в левый край (X = pad.l) и «приклеиваться» к нему */
      if (t <= allTs[0]) return (t - allTs[0]) / stepAt(0);
      if (t >= allTs[n - 1]) return (n - 1) + (t - allTs[n - 1]) / stepAt(n - 1);
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (allTs[mid] <= t) lo = mid; else hi = mid;
      }
      return lo + ((t - allTs[lo]) / ((allTs[hi] - allTs[lo]) || 1));
    };

    /* индексная координата -> реальное время */
    const timeAt = (c) => {
      if (c <= 0) return allTs[0] + c * stepAt(0);
      if (c >= n - 1) return allTs[n - 1] + (c - (n - 1)) * stepAt(n - 1);
      const lo = Math.floor(c);
      const frac = c - lo;
      return allTs[lo] + frac * (allTs[lo + 1] - allTs[lo]);
    };

    const first = Math.max(0, Math.min(i0, n - 1));
    const lastIdx = Math.max(first, Math.min(i1, n) - 1);
    const c0 = first;
    const cSpan = Math.max(1, lastIdx - first) * 1.15; /* +15% воздуха справа */
    const xAt = (c) => pad.l + ((c - c0) / cSpan) * iw;

    return {
      X: (t) => xAt(coordAt(t)),
      invX: (px) => timeAt(c0 + ((px - pad.l) / iw) * cSpan),
      t0: allTs[first],
      t1: timeAt(c0 + cSpan),
      tLast: allTs[lastIdx],
    };
  }

  return { buildTimeAxis };
});

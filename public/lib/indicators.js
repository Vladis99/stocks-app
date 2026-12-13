/**
 * Индикаторы: EMA, SMA, ATR, RSI (сглаживание Уайлдера), MACD.
 * Чистые функции без DOM — работают в браузере (window.StocksLib)
 * и в Node (require) для тестов.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StocksLib = Object.assign(root.StocksLib || {}, api);
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function calcEMA(closes, period) {
    const out = new Array(closes.length).fill(null);
    if (closes.length < period) return out;
    let sum = 0;
    for (let i = 0; i < period; i++) sum += closes[i];
    let prev = sum / period;
    out[period - 1] = prev;
    const k = 2 / (period + 1);
    for (let i = period; i < closes.length; i++) {
      prev = closes[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  /**
   * Простая скользящая средняя (SMA): среднее последних `period` закрытий.
   * Первые period-1 значений — null (как у EMA: значение появляется,
   * когда набрался полный период).
   */
  function calcSMA(closes, period) {
    const out = new Array(closes.length).fill(null);
    if (!period || closes.length < period) return out;
    let sum = 0;
    for (let i = 0; i < closes.length; i++) {
      sum += closes[i];
      if (i >= period) sum -= closes[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  /**
   * ATR (Average True Range, сглаживание Уайлдера) — волатильность в единицах цены.
   * Свечи в формате проекта: [ts, close, volume, open, high, low].
   */
  function calcATR(points, period) {
    period = period || 14;
    const out = new Array(points.length).fill(null);
    if (points.length <= period) return out;
    const tr = new Array(points.length).fill(null);
    for (let i = 1; i < points.length; i++) {
      const high = points[i][4] != null ? points[i][4] : points[i][1];
      const low = points[i][5] != null ? points[i][5] : points[i][1];
      const prevClose = points[i - 1][1];
      tr[i] = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    }
    let sum = 0;
    for (let i = 1; i <= period; i++) sum += tr[i];
    let prev = sum / period;
    out[period] = prev;
    for (let i = period + 1; i < points.length; i++) {
      prev = (prev * (period - 1) + tr[i]) / period;
      out[i] = prev;
    }
    return out;
  }

  function calcRSI(closes, period) {
    period = period || 14;
    const out = new Array(closes.length).fill(null);
    if (closes.length <= period) return out;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      if (d >= 0) gains += d; else losses -= d;
    }
    let avgG = gains / period;
    let avgL = losses / period;
    out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      const g = d > 0 ? d : 0;
      const l = d < 0 ? -d : 0;
      avgG = (avgG * (period - 1) + g) / period;
      avgL = (avgL * (period - 1) + l) / period;
      out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    }
    return out;
  }

  function calcMACD(closes, fast, slow, signalPeriod) {
    fast = fast || 12;
    slow = slow || 26;
    signalPeriod = signalPeriod || 9;
    const emaFast = calcEMA(closes, fast);
    const emaSlow = calcEMA(closes, slow);
    const macd = closes.map((_, i) =>
      emaFast[i] != null && emaSlow[i] != null ? emaFast[i] - emaSlow[i] : null);
    const signal = new Array(closes.length).fill(null);
    const first = macd.findIndex((v) => v != null);
    if (first >= 0 && macd.length - first >= signalPeriod) {
      const sig = calcEMA(macd.slice(first).map((v) => (v == null ? 0 : v)), signalPeriod);
      for (let i = 0; i < sig.length; i++) if (sig[i] != null) signal[first + i] = sig[i];
    }
    const hist = macd.map((v, i) => (v != null && signal[i] != null ? v - signal[i] : null));
    return { macd, signal, hist };
  }

  return { calcEMA, calcSMA, calcRSI, calcMACD, calcATR };
});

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

  /**
   * Горизонтальный профиль объёма по уровням цены (как Volume Profile / VPVR
   * в TradingView): объём каждой свечи раскладывается по строкам цены
   * пропорционально пересечению диапазона low–high свечи со строкой.
   * Отдельно копится объём свечей роста (up) и падения (down), чтобы полосы
   * можно было красить по направлению.
   *
   * @param {Array} points свечи [ts, close, volume, open, high, low]
   * @param {Object} [opts] { rows = 24, valueArea = 0.7 }
   * @returns {Object|null} null, если положительных объёмов нет
   */
  function calcVolumeProfile(points, opts) {
    opts = opts || {};
    const rowsN = Math.max(2, Math.min(200, Math.floor(Number(opts.rows) || 24)));
    const vaFrac = opts.valueArea != null ? Number(opts.valueArea) : 0.7;
    if (!Array.isArray(points) || !points.length) return null;

    const bars = [];
    let pMin = Infinity, pMax = -Infinity, total = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (!p || p.length < 2) continue;
      const close = Number(p[1]);
      if (!Number.isFinite(close)) continue;
      const rawVol = p.length > 2 && p[2] != null ? Number(p[2]) : 0;
      const vol = Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0;
      let high = p.length > 4 && p[4] != null ? Number(p[4]) : close;
      let low = p.length > 5 && p[5] != null ? Number(p[5]) : close;
      if (!Number.isFinite(high)) high = close;
      if (!Number.isFinite(low)) low = close;
      if (high < low) { const t = high; high = low; low = t; }
      const open = p.length > 3 && p[3] != null ? Number(p[3]) : null;
      let up;
      if (open != null && Number.isFinite(open)) up = close >= open;
      else {
        const prev = i > 0 && points[i - 1] ? Number(points[i - 1][1]) : null;
        up = prev != null && Number.isFinite(prev) ? close >= prev : true;
      }
      total += vol;
      if (low < pMin) pMin = low;
      if (high > pMax) pMax = high;
      bars.push({ low, high, close, vol, up });
    }
    if (!bars.length || total <= 0) return null;
    if (!(pMax > pMin)) {
      const eps = Math.abs(pMax) * 0.001 || 1;
      pMin -= eps; pMax += eps;
    }
    const step = (pMax - pMin) / rowsN;
    const rows = [];
    for (let i = 0; i < rowsN; i++) {
      rows.push({
        low: pMin + step * i,
        high: pMin + step * (i + 1),
        mid: pMin + step * (i + 0.5),
        volume: 0,
        up: 0,
        down: 0,
      });
    }
    const add = (row, v, isUp) => {
      row.volume += v;
      if (isUp) row.up += v; else row.down += v;
    };
    for (const b of bars) {
      if (b.vol <= 0) continue;
      const span = b.high - b.low;
      if (span <= 0) {
        let idx = Math.floor((b.close - pMin) / step);
        idx = Math.max(0, Math.min(rowsN - 1, idx));
        add(rows[idx], b.vol, b.up);
        continue;
      }
      for (let r = 0; r < rowsN; r++) {
        const lo = Math.max(b.low, rows[r].low);
        const hi = Math.min(b.high, rows[r].high);
        if (hi > lo) add(rows[r], b.vol * ((hi - lo) / span), b.up);
      }
    }

    /* POC — строка с максимальным объёмом; при равенстве — ближе к последней цене */
    const lastClose = bars[bars.length - 1].close;
    let pocIndex = 0, maxVolume = -1;
    for (let i = 0; i < rowsN; i++) {
      const v = rows[i].volume;
      if (v > maxVolume + 1e-9) {
        maxVolume = v; pocIndex = i;
      } else if (Math.abs(v - maxVolume) <= 1e-9
        && Math.abs(rows[i].mid - lastClose) < Math.abs(rows[pocIndex].mid - lastClose)) {
        pocIndex = i;
      }
    }

    /* Зона стоимости: расширяем от POC вверх/вниз, каждый раз берём соседнюю
       строку с большим объёмом, пока не наберём valueArea (по умолчанию 70%). */
    let vaLo = pocIndex, vaHi = pocIndex;
    let included = rows[pocIndex].volume;
    const target = total * vaFrac;
    while (included < target && (vaLo > 0 || vaHi < rowsN - 1)) {
      const above = vaHi < rowsN - 1 ? rows[vaHi + 1].volume : -1;
      const below = vaLo > 0 ? rows[vaLo - 1].volume : -1;
      if (above < 0 && below < 0) break;
      if (above >= below) { vaHi++; included += rows[vaHi].volume; }
      else { vaLo--; included += rows[vaLo].volume; }
    }

    return {
      rows,
      min: pMin,
      max: pMax,
      step,
      totalVolume: total,
      maxVolume,
      pocIndex,
      poc: rows[pocIndex].mid,
      vaLowIndex: vaLo,
      vaHighIndex: vaHi,
      vaLow: rows[vaLo].low,
      vaHigh: rows[vaHi].high,
      valueAreaVolume: included,
    };
  }

  return { calcEMA, calcSMA, calcRSI, calcMACD, calcATR, calcVolumeProfile };
});

'use strict';
/**
 * Единая модель котировки: любой источник (MOEX, SPB, Yahoo, HKEX, CF)
 * приводит ответ к одному контракту полей. Здесь же — производные поля
 * (изменение/процент, недостающие спарклайны) и флаг intraday, чтобы UI
 * автоматически понимал, каких данных у инструмента нет.
 */

function round2(v) { return Math.round(v * 100) / 100; }

function cleanPoints(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.filter((p) => Array.isArray(p) && p.length >= 2
    && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Number(p[0]), Number(p[1])]);
}

function tailPoints(points, windowMs, fallbackCount) {
  if (!points || points.length < 2) return [];
  const lastTs = points[points.length - 1][0];
  const tail = points.filter((p) => p[0] >= lastTs - windowMs);
  if (tail.length >= 2) return tail;
  return points.slice(-Math.min(fallbackCount, points.length));
}

/**
 * Привести котировку к единому виду. Не мутирует исходный объект.
 * @param {object} q
 * @returns {object}
 */
function normalizeQuote(q) {
  if (!q || typeof q !== 'object') return q;
  if (q.notFound || q.unavailable) return q;
  const out = { ...q };

  const price = out.price != null && Number.isFinite(Number(out.price)) ? Number(out.price) : null;
  let prev = out.previousClose != null && Number.isFinite(Number(out.previousClose))
    ? Number(out.previousClose) : null;
  let change = out.change != null && Number.isFinite(Number(out.change)) ? Number(out.change) : null;
  let pct = out.changePercent != null && Number.isFinite(Number(out.changePercent))
    ? Number(out.changePercent) : null;

  if (prev == null && price != null && change != null) prev = round2(price - change);
  if (change == null && price != null && prev != null) change = round2(price - prev);
  if (pct == null && price != null && prev != null && prev !== 0) pct = round2((price / prev - 1) * 100);
  if (change == null && price != null && prev != null) change = round2(price - prev);
  if (change != null && price != null && prev != null) change = round2(change);
  out.price = price;
  out.previousClose = prev;
  out.change = change;
  out.changePercent = pct;

  out.spark = cleanPoints(out.spark);
  out.spark4h = cleanPoints(out.spark4h);
  out.sparkHour = cleanPoints(out.sparkHour);

  /* если источник дал только дневной/полный интрадей-ряд, достраиваем окна */
  if (out.spark.length >= 2) {
    if (out.spark4h.length < 2) out.spark4h = tailPoints(out.spark, 4 * 3600_000, 24);
    if (out.sparkHour.length < 2) out.sparkHour = tailPoints(out.spark, 3600_000, 6);
  }
  if (out.sparkHour.length < 2 && out.spark4h.length >= 2) {
    out.sparkHour = tailPoints(out.spark4h, 3600_000, 6);
  }

  /* capability-флаг: есть ли у инструмента внутридневные данные вообще */
  out.intraday = out.spark.length >= 2 || out.spark4h.length >= 2 || out.sparkHour.length >= 2;
  return out;
}

module.exports = { normalizeQuote };

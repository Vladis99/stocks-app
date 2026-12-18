'use strict';

/**
 * Уведомления: чистая логика (без сети, DOM и таймеров).
 *
 * Сценарий (правило) — обычный объект:
 *   { id, type, symbol, enabled, cooldownMin, ...параметры типа }
 *
 * evaluateRule(rule, view, state, now) получает:
 *   view  — снимок данных для правила: { price } | { price, ts } | { rsi } |
 *           { price, ma } | { fast, slow };
 *   state — объект состояния правила (живёт в памяти, мутируется);
 * возвращает { title, body, tag, kind, symbol, urgency, data } либо null.
 *
 * События edge-triggered: первое наблюдение только запоминает состояние,
 * уведомление приходит при переходе (уровень пересечён, вход в зону и т.п.).
 */

const TYPES = [
  'price_above',
  'price_below',
  'price_cross',
  'spike_pct',
  'rsi_zone',
  'price_cross_ma',
  'ma_cross',
];

function fmtNum(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}

/** Единая модель события уведомления (её понимают все каналы доставки). */
function makeEvent(raw) {
  const r = raw || {};
  const now = r.ts || Date.now();
  return {
    id: r.id || `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    ts: now,
    title: String(r.title || 'Stocks'),
    body: String(r.body || ''),
    tag: String(r.tag || r.symbol || r.kind || 'stocks'),
    symbol: r.symbol || null,
    kind: r.kind || 'info',
    urgency: r.urgency || 'normal',
    source: r.source || 'system',
    data: r.data || null,
  };
}

function normalizeRule(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '');
  if (!TYPES.includes(type)) return null;
  const symbol = String(raw.symbol || '').trim().toUpperCase();
  if (!symbol) return null;
  const rule = Object.assign({}, raw, { type, symbol });
  rule.id = String(raw.id || `${type}:${symbol}:${index}`);
  rule.enabled = raw.enabled !== false;
  const cooldown = Number(raw.cooldownMin);
  rule.cooldownMin = Number.isFinite(cooldown) && cooldown > 0 ? cooldown : 0;
  return rule;
}

/** Проверить и нормализовать конфиг data/notifications.json. */
function normalizeConfig(cfg) {
  const src = cfg && typeof cfg === 'object' ? cfg : {};
  const rules = [];
  const seen = new Set();
  for (const [i, raw] of (Array.isArray(src.rules) ? src.rules : []).entries()) {
    const r = normalizeRule(raw, i);
    if (!r) continue;
    let id = r.id;
    let k = 2;
    while (seen.has(id)) id = `${r.id}#${k++}`;
    r.id = id;
    seen.add(id);
    rules.push(r);
  }
  const pollSec = Number(src.pollSec);
  return {
    pollSec: Number.isFinite(pollSec) && pollSec > 0 ? Math.max(1, Math.round(pollSec)) : 15,
    rules,
  };
}

function cooled(st, rule, now) {
  if (!rule.cooldownMin) return false;
  return st.lastFiredAt != null && now - st.lastFiredAt < rule.cooldownMin * 60_000;
}

function evaluateRule(rule, view, st, now) {
  if (!rule || !view || !st) return null;
  if (typeof now !== 'number' || !Number.isFinite(now)) now = Date.now();
  if (rule.enabled === false) return null;
  const name = rule.name || rule.symbol;
  const v = view;
  let out = null;

  if (rule.type === 'price_above' || rule.type === 'price_below' || rule.type === 'price_cross') {
    const p = Number(v.price);
    const level = Number(rule.level);
    if (!Number.isFinite(p) || !Number.isFinite(level)) return null;
    const side = p >= level ? 1 : -1;
    const prev = st.side;
    st.side = side;
    if (prev == null || prev === side) return null; /* первое наблюдение / без перехода */
    if (rule.type === 'price_above' && side !== 1) return null;
    if (rule.type === 'price_below' && side !== -1) return null;
    const up = side === 1;
    out = {
      title: rule.type === 'price_cross'
        ? `${name}: пробой ${up ? 'вверх' : 'вниз'} ${fmtNum(level)}`
        : `${name}: цена ${up ? 'выше' : 'ниже'} ${fmtNum(level)}`,
      body: `Цена ${fmtNum(p)} · уровень ${fmtNum(level)}`,
      tag: `rule-${rule.id}`,
      kind: rule.type,
      symbol: rule.symbol,
      urgency: 'normal',
      data: { level, price: p, direction: up ? 'up' : 'down' },
    };
  } else if (rule.type === 'spike_pct') {
    const p = Number(v.price);
    const vts = Number(v.ts);
    const ts = Number.isFinite(vts) ? vts : now;
    if (!Number.isFinite(p)) return null;
    const windowMin = Number(rule.windowMin) > 0 ? Number(rule.windowMin) : 15;
    const threshold = Math.abs(Number(rule.thresholdPct) > 0 ? Number(rule.thresholdPct) : 2);
    const windowMs = windowMin * 60_000;
    if (!Array.isArray(st.samples)) st.samples = [];
    st.samples.push({ ts, price: p });
    if (st.samples.length > 400) st.samples.splice(0, st.samples.length - 400);
    const cutoff = ts - windowMs;
    let base = null;
    for (const s of st.samples) if (s.ts <= cutoff) base = s;
    while (st.samples.length > 1 && st.samples[1].ts <= cutoff) st.samples.shift();
    if (!base || !(base.price > 0)) return null;
    const pct = ((p - base.price) / base.price) * 100;
    /* edge-triggered: гаснет после срабатывания и взводится снова, только когда
       скачок опустился ниже порога — иначе при плато спамило бы каждую минуту */
    if (Math.abs(pct) < threshold) { st.spikeArmed = true; return null; }
    if (st.spikeArmed === false) return null;
    st.spikeArmed = false;
    const up = pct > 0;
    out = {
      title: `${name}: ${up ? '+' : ''}${fmtNum(pct)}% за ${windowMin} мин`,
      body: `Цена ${fmtNum(p)} (было ${fmtNum(base.price)})`,
      tag: `rule-${rule.id}`,
      kind: 'spike_pct',
      symbol: rule.symbol,
      urgency: 'high',
      data: { pct: Math.round(pct * 100) / 100, price: p, basePrice: base.price },
    };
  } else if (rule.type === 'rsi_zone') {
    const val = Number(v.rsi);
    if (!Number.isFinite(val)) return null;
    const oversold = rule.zone === 'oversold';
    const level = Number.isFinite(Number(rule.level)) ? Number(rule.level) : (oversold ? 30 : 70);
    const inZone = oversold ? val <= level : val >= level;
    const prev = st.inZone;
    st.inZone = inZone;
    if (prev == null || prev === inZone || !inZone) return null;
    const period = Number(rule.period) > 0 ? Number(rule.period) : 14;
    const range = String(rule.range || '1y').toUpperCase();
    out = {
      title: `${name}: RSI ${fmtNum(val)} — ${oversold ? 'перепроданность' : 'перекупленность'}`,
      body: `RSI(${period}) на ${range}, зона ${oversold ? '≤' : '≥'} ${level}`,
      tag: `rule-${rule.id}`,
      kind: 'rsi_zone',
      symbol: rule.symbol,
      urgency: 'normal',
      data: { rsi: val, level, zone: oversold ? 'oversold' : 'overbought' },
    };
  } else if (rule.type === 'price_cross_ma') {
    const p = Number(v.price);
    const ma = Number(v.ma);
    if (!Number.isFinite(p) || !Number.isFinite(ma)) return null;
    const side = p >= ma ? 1 : -1;
    const prev = st.maSide;
    st.maSide = side;
    if (prev == null || prev === side) return null;
    const up = side === 1;
    const maKind = String(rule.ma || 'ema').toUpperCase();
    const period = Number(rule.period) > 0 ? Number(rule.period) : 200;
    out = {
      title: `${name}: цена пересекла ${maKind} ${period} ${up ? 'вверх' : 'вниз'}`,
      body: `Цена ${fmtNum(p)} · ${maKind} ${period} = ${fmtNum(ma)}`,
      tag: `rule-${rule.id}`,
      kind: 'price_cross_ma',
      symbol: rule.symbol,
      urgency: 'normal',
      data: { price: p, ma, direction: up ? 'up' : 'down' },
    };
  } else if (rule.type === 'ma_cross') {
    const fast = Number(v.fast);
    const slow = Number(v.slow);
    if (!Number.isFinite(fast) || !Number.isFinite(slow)) return null;
    const side = fast >= slow ? 1 : -1;
    const prev = st.crossSide;
    st.crossSide = side;
    if (prev == null || prev === side) return null;
    const up = side === 1;
    const fastP = Number(rule.fast) > 0 ? Number(rule.fast) : 50;
    const slowP = Number(rule.slow) > 0 ? Number(rule.slow) : 200;
    out = {
      title: `${name}: ${up ? 'золотой крест' : 'мёртвый крест'} EMA ${fastP}/${slowP}`,
      body: `EMA ${fastP} = ${fmtNum(fast)} · EMA ${slowP} = ${fmtNum(slow)}`,
      tag: `rule-${rule.id}`,
      kind: 'ma_cross',
      symbol: rule.symbol,
      urgency: 'normal',
      data: { fast, slow, direction: up ? 'golden' : 'death' },
    };
  }

  if (!out) return null;
  if (cooled(st, rule, now)) return null;
  st.lastFiredAt = now;
  return out;
}

/**
 * Пробное уведомление по правилу на текущих данных (без изменения состояния
 * edge-triggered правил). Возвращает событие в том же формате, что и настоящее,
 * плюс `met`: true — условие сейчас выполнено, false — нет, null — сценарий
 * срабатывает только на переходе (пробный показ всё равно корректен).
 */
function previewRule(rule, view) {
  if (!rule || !view) return null;
  const name = rule.name || rule.symbol;
  const v = view;
  let out = null;
  if (rule.type === 'price_above' || rule.type === 'price_below' || rule.type === 'price_cross') {
    const p = Number(v.price);
    const level = Number(rule.level);
    if (!Number.isFinite(p) || !Number.isFinite(level)) return null;
    const up = p >= level;
    out = {
      title: rule.type === 'price_cross'
        ? `${name}: пробой ${up ? 'вверх' : 'вниз'} ${fmtNum(level)}`
        : `${name}: цена ${rule.type === 'price_above' ? 'выше' : 'ниже'} ${fmtNum(level)}`,
      body: `Сейчас ${fmtNum(p)} · уровень ${fmtNum(level)}`,
      tag: `rule-${rule.id}`,
      kind: rule.type,
      symbol: rule.symbol,
      urgency: 'normal',
      met: rule.type === 'price_above' ? p >= level
        : rule.type === 'price_below' ? p <= level : null,
      data: { level, price: p, direction: up ? 'up' : 'down' },
    };
  } else if (rule.type === 'spike_pct') {
    const p = Number(v.price);
    if (!Number.isFinite(p)) return null;
    const windowMin = Number(rule.windowMin) > 0 ? Number(rule.windowMin) : 15;
    const threshold = Math.abs(Number(rule.thresholdPct) > 0 ? Number(rule.thresholdPct) : 2);
    out = {
      title: `${name}: скачок ±${fmtNum(threshold)}% за ${windowMin} мин`,
      body: `Сейчас ${fmtNum(p)} · пример: сработает при резком движении за ${windowMin} мин`,
      tag: `rule-${rule.id}`,
      kind: 'spike_pct',
      symbol: rule.symbol,
      urgency: 'high',
      met: null,
      data: { thresholdPct: threshold, windowMin, price: p },
    };
  } else if (rule.type === 'rsi_zone') {
    const val = Number(v.rsi);
    if (!Number.isFinite(val)) return null;
    const oversold = rule.zone === 'oversold';
    const level = Number.isFinite(Number(rule.level)) ? Number(rule.level) : (oversold ? 30 : 70);
    const inZone = oversold ? val <= level : val >= level;
    const period = Number(rule.period) > 0 ? Number(rule.period) : 14;
    const range = String(rule.range || '1y').toUpperCase();
    out = {
      title: `${name}: RSI ${fmtNum(val)} — ${oversold ? 'перепроданность' : 'перекупленность'}`,
      body: `RSI(${period}) на ${range}, зона ${oversold ? '≤' : '≥'} ${level}`,
      tag: `rule-${rule.id}`,
      kind: 'rsi_zone',
      symbol: rule.symbol,
      urgency: 'normal',
      met: inZone,
      data: { rsi: val, level, zone: oversold ? 'oversold' : 'overbought' },
    };
  } else if (rule.type === 'price_cross_ma') {
    const p = Number(v.price);
    const ma = Number(v.ma);
    if (!Number.isFinite(p) || !Number.isFinite(ma)) return null;
    const up = p >= ma;
    const maKind = String(rule.ma || 'ema').toUpperCase();
    const period = Number(rule.period) > 0 ? Number(rule.period) : 200;
    out = {
      title: `${name}: цена пересекла ${maKind} ${period} ${up ? 'вверх' : 'вниз'}`,
      body: `Цена ${fmtNum(p)} · ${maKind} ${period} = ${fmtNum(ma)}`,
      tag: `rule-${rule.id}`,
      kind: 'price_cross_ma',
      symbol: rule.symbol,
      urgency: 'normal',
      met: null,
      data: { price: p, ma, direction: up ? 'up' : 'down' },
    };
  } else if (rule.type === 'ma_cross') {
    const fast = Number(v.fast);
    const slow = Number(v.slow);
    if (!Number.isFinite(fast) || !Number.isFinite(slow)) return null;
    const up = fast >= slow;
    const fastP = Number(rule.fast) > 0 ? Number(rule.fast) : 50;
    const slowP = Number(rule.slow) > 0 ? Number(rule.slow) : 200;
    out = {
      title: `${name}: ${up ? 'золотой крест' : 'мёртвый крест'} EMA ${fastP}/${slowP}`,
      body: `EMA ${fastP} = ${fmtNum(fast)} · EMA ${slowP} = ${fmtNum(slow)}`,
      tag: `rule-${rule.id}`,
      kind: 'ma_cross',
      symbol: rule.symbol,
      urgency: 'normal',
      met: null,
      data: { fast, slow, direction: up ? 'golden' : 'death' },
    };
  }
  return out;
}

module.exports = { TYPES, fmtNum, makeEvent, normalizeRule, normalizeConfig, evaluateRule, previewRule };

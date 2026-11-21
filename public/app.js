/* Stocks App — фронтенд без зависимостей */
'use strict';

/* ================= Утилиты ================= */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function loadLS(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    const val = raw != null ? JSON.parse(raw) : fallback;
    return val == null ? fallback : val;
  } catch { return fallback; }
}

function saveLS(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function fetchJSON(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) {
      let msg = 'HTTP ' + r.status;
      try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* ignore */ }
      throw new Error(msg);
    }
    return await r.json();
  } finally { clearTimeout(t); }
}

/* ---------- Символы: AAPL | MOEX:SBER | SPB:AAPL ---------- */

function splitSymbol(raw) {
  const m = /^(MOEX|SPB):(.+)$/i.exec(String(raw));
  if (m) return { source: m[1].toUpperCase(), ticker: m[2].toUpperCase(), display: m[2].toUpperCase() };
  return { source: null, ticker: String(raw).toUpperCase(), display: String(raw).toUpperCase() };
}

/* ---------- Форматирование ---------- */

const nfCache = new Map();

function priceFmt(v, currency) {
  if (v == null) return '—';
  try {
    if (currency != null) {
      if (!nfCache.has(currency)) {
        nfCache.set(currency, new Intl.NumberFormat('ru-RU', { style: 'currency', currency, maximumFractionDigits: 2 }));
      }
      return nfCache.get(currency).format(v);
    }
  } catch { /* неизвестная валюта — обычное число */ }
  return v.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}

function signedFmt(v, currency) {
  if (v == null) return '—';
  return (v > 0 ? '+' : '') + priceFmt(v, currency);
}

function pctFmt(v) {
  if (v == null) return '—';
  return (v > 0 ? '+' : '') + v.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' %';
}

function volumeFmt(v) {
  if (v == null) return '—';
  if (v >= 1e9) return (v / 1e9).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' млрд';
  if (v >= 1e6) return (v / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' млн';
  if (v >= 1e3) return (v / 1e3).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' тыс.';
  return v.toLocaleString('ru-RU');
}

function numShort(v) {
  const abs = Math.abs(v);
  if (abs >= 1e9) return (v / 1e9).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' млрд';
  if (abs >= 1e6) return (v / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' млн';
  return v.toLocaleString('ru-RU', { maximumFractionDigits: abs >= 1000 ? 0 : 2 });
}

function numFull(v) {
  return v.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}

function sourceLabel(q) {
  if (!q) return '—';
  if (q.demo) return 'Демо-данные';
  if (q.source === 'MOEX') return 'MOEX ISS (МосБиржа)';
  if (q.source === 'SPB') {
    if (q.priceSource === 'MOEX') return 'СПБ Биржа · цены МосБиржи';
    if (q.priceSource === 'YF') return 'СПБ Биржа · цены Yahoo';
    return 'spbexchange.ru';
  }
  return 'Yahoo Finance';
}

/* ================= Состояние ================= */

const DEFAULT_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'MOEX:IMOEX', 'MOEX:SBER', 'SPB:AAPL'];
const POPULAR = ['AAPL', 'NVDA', 'MOEX:IMOEX', 'MOEX:SBER', 'MOEX:GAZP', 'SPB:TSLA', 'BTC-USD'];
const LS_SYMBOLS = 'stocks-app.watchlist.v1';
const LS_INTERVAL = 'stocks-app.interval.v1';

const INTERVALS = [
  { v: 5, label: '5 сек' },
  { v: 15, label: '15 сек' },
  { v: 30, label: '30 сек' },
  { v: 60, label: '1 мин' },
  { v: 300, label: '5 мин' },
  { v: 0, label: 'вручную' },
];

const RANGES = [
  { key: '1d', label: '1Д' },
  { key: '5d', label: '5Д' },
  { key: '1mo', label: '1М' },
  { key: '6mo', label: '6М' },
  { key: '1y', label: '1Г' },
  { key: '5y', label: '5Л' },
];

const state = {
  symbols: null,
  intervalSec: 15,
  online: true,
  quotes: new Map(),     // symbol -> quote
  lastPrices: new Map(),  // symbol -> прошлая цена (для «мигалки»)
  selected: null,         // тикер в детальном просмотре
  range: '1mo',
  lastChart: null,        // последний ответ /api/chart
  chartGeom: null,       // геометрия отрисовки для ховера
  timerId: null,
  nextTickAt: 0,
  searchSeq: 0,
};

const hover = { idx: null };

/* ================= Canvas ================= */

function setupCanvas(canvas, cssW, cssH) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  canvas.style.width = cssW + 'px';
  canvas.style.height = cssH + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function hexA(hex, a) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${a})`;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* ---------- Спарклайн (мини-график дня) ---------- */

function drawSpark(canvas, points, up) {
  if (!points || points.length < 2) return;
  const W = 110, H = 34;
  const ctx = setupCanvas(canvas, W, H);
  const vals = points.map((p) => p[1]);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (min === max) { min -= 1; max += 1; }
  const color = up ? '#22c55e' : '#ef4444';
  const x = (i) => (i / (points.length - 1)) * (W - 2) + 1;
  const y = (v) => H - 3 - ((v - min) / (max - min)) * (H - 6);

  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(x(i), y(p[1])) : ctx.moveTo(x(i), y(p[1]))));
  ctx.lineTo(x(points.length - 1), H);
  ctx.lineTo(x(0), H);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, hexA(color, 0.25));
  g.addColorStop(1, hexA(color, 0));
  ctx.fillStyle = g;
  ctx.fill();

  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(x(i), y(p[1])) : ctx.moveTo(x(i), y(p[1]))));
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/* ================= Список наблюдения ================= */

function renderWatchlist() {
  const body = $('#watchBody');
  body.textContent = '';
  $('#emptyState').hidden = state.symbols.length > 0;

  for (const symbol of state.symbols) {
    body.appendChild(buildRow(symbol, state.quotes.get(symbol)));
  }

  const newPrices = new Map();
  for (const [s, q] of state.quotes) {
    if (q && q.price != null) newPrices.set(s, q.price);
  }
  state.lastPrices = newPrices;
}

function buildRow(symbol, q) {
  const tr = el('tr', 'row');
  const parts = splitSymbol(symbol);
  tr.dataset.symbol = symbol;

  const tdSym = el('td', 'col-symbol');
  tdSym.appendChild(el('span', 'sym', parts.display));
  if (parts.source) tdSym.appendChild(el('span', 'tag src-' + parts.source.toLowerCase(), parts.source));
  if (q && q.demo) tdSym.appendChild(el('span', 'tag', 'demo'));
  tr.appendChild(tdSym);

  if (!q) {
    tr.appendChild(el('td', 'col-name muted', '…'));
    tr.appendChild(el('td', 'num muted', '…'));
    tr.appendChild(el('td', 'num muted', '—'));
    tr.appendChild(el('td', 'num muted', '—'));
    tr.appendChild(el('td', 'num muted', '—'));
    tr.appendChild(el('td', 'col-spark'));
  } else if (q.notFound) {
    tr.classList.add('row-error');
    tr.appendChild(el('td', 'col-name muted', 'Тикер не найден'));
    tr.appendChild(el('td', 'num muted', '—'));
    tr.appendChild(el('td', 'num muted', '—'));
    tr.appendChild(el('td', 'num muted', '—'));
    tr.appendChild(el('td', 'num muted', '—'));
    tr.appendChild(el('td', 'col-spark'));
  } else {
    const up = (q.change != null ? q.change : 0) >= 0;
    tr.appendChild(el('td', 'col-name', q.name || ''));

    const tdPrice = el('td', 'num price', q.price != null ? priceFmt(q.price, q.currency) : '—');
    const prev = state.lastPrices.get(symbol);
    if (prev != null && q.price != null && prev !== q.price) {
      tdPrice.classList.add(q.price > prev ? 'flash-up' : 'flash-down');
    }
    tr.appendChild(tdPrice);

    tr.appendChild(el('td', 'num ' + (up ? 'up' : 'down'), signedFmt(q.change, q.currency)));

    const tdPct = el('td', 'num');
    tdPct.appendChild(el('span', 'pill ' + (up ? 'up' : 'down'), pctFmt(q.changePercent)));
    tr.appendChild(tdPct);

    const range = q.dayLow != null && q.dayHigh != null
      ? `${priceFmt(q.dayLow, q.currency)} — ${priceFmt(q.dayHigh, q.currency)}`
      : '—';
    tr.appendChild(el('td', 'num', range));

    const tdSpark = el('td', 'col-spark');
    const cv = el('canvas');
    tdSpark.appendChild(cv);
    drawSpark(cv, q.spark, up);
    tr.appendChild(tdSpark);
  }

  const tdRm = el('td', 'col-rm');
  const rm = el('button', 'rm', '✕');
  rm.title = 'Удалить из списка';
  rm.addEventListener('click', (e) => { e.stopPropagation(); removeSymbol(symbol); });
  tdRm.appendChild(rm);
  tr.appendChild(tdRm);

  tr.addEventListener('click', () => {
    if (!(q && q.notFound)) openDetail(symbol);
  });
  return tr;
}

function addSymbol(sym) {
  sym = String(sym || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!sym) return;
  if (state.symbols.includes(sym)) { toast(`${sym} уже в списке`); return; }
  if (state.symbols.length >= 30) { toast('Максимум 30 тикеров'); return; }
  state.symbols.push(sym);
  saveLS(LS_SYMBOLS, state.symbols);
  refreshNow();
}

function removeSymbol(sym) {
  state.symbols = state.symbols.filter((s) => s !== sym);
  saveLS(LS_SYMBOLS, state.symbols);
  state.quotes.delete(sym);
  if (state.selected === sym) closeDetail();
  renderWatchlist();
}

/* ================= Обновление котировок ================= */

async function refreshNow() {
  scheduleNext();
  if (!state.symbols.length) {
    state.quotes.clear();
    renderWatchlist();
    updateBadge();
    return;
  }
  const url = '/api/quotes?symbols=' + encodeURIComponent(state.symbols.join(','));
  try {
    const data = await fetchJSON(url);
    const map = new Map();
    for (const q of data.quotes || []) {
      let key = q.symbol;
      /* авто-резолв: сервер мог определить биржу — запоминаем на будущее */
      if (q.resolved && q.resolved !== q.symbol) {
        const i = state.symbols.indexOf(q.symbol);
        if (i !== -1) {
          state.symbols[i] = q.resolved;
          saveLS(LS_SYMBOLS, state.symbols);
        }
        key = q.resolved;
        q.symbol = key;
      }
      map.set(key, q);
    }
    state.quotes = map;
    state.online = true;
    renderWatchlist();
    $('#lastUpdate').textContent = 'обновлено ' + new Date().toLocaleTimeString('ru-RU');
    if (state.selected && state.lastChart) {
      renderDetailHeader(state.lastChart);
      renderDetailMeta(state.lastChart);
    }
  } catch (err) {
    state.online = false;
    toast('Не удалось обновить котировки: ' + err.message);
  }
  updateBadge();
}

function scheduleNext() {
  clearTimeout(state.timerId);
  if (state.intervalSec > 0) {
    state.nextTickAt = Date.now() + state.intervalSec * 1000;
    state.timerId = setTimeout(refreshNow, state.intervalSec * 1000);
  } else {
    state.nextTickAt = 0;
  }
  tick();
}

function updateBadge() {
  const qs = [...state.quotes.values()].filter(Boolean);
  const demoCount = qs.filter((q) => q.demo).length;
  const badge = $('#connBadge');
  if (!state.online) {
    badge.className = 'badge err';
    badge.textContent = 'Нет соединения с сервером';
  } else if (qs.length === 0) {
    badge.className = 'badge';
    badge.textContent = '…';
  } else if (demoCount === 0) {
    badge.className = 'badge ok';
    badge.textContent = 'Онлайн · Yahoo + МосБиржа + СПБ';
  } else {
    badge.className = 'badge warn';
    badge.textContent = `Демо-данные: ${demoCount} из ${qs.length}`;
  }
}

function tick() {
  const cd = $('#countdown');
  if (state.intervalSec > 0 && state.nextTickAt) {
    const left = Math.max(0, Math.round((state.nextTickAt - Date.now()) / 1000));
    cd.textContent = `обновление через ${left} с`;
  } else {
    cd.textContent = '';
  }
}

/* ================= Поиск с подсказками ================= */

let searchTimer = null;

function hideSuggest() {
  $('#suggestList').hidden = true;
}

async function doSuggest(q) {
  const seq = ++state.searchSeq;
  try {
    const data = await fetchJSON('/api/search?q=' + encodeURIComponent(q));
    if (seq !== state.searchSeq) return;
    renderSuggest(data.items || []);
  } catch { hideSuggest(); }
}

function renderSuggest(items) {
  const list = $('#suggestList');
  list.textContent = '';
  if (!items.length) {
    list.appendChild(el('li', 'sug-empty', 'Ничего не найдено'));
  } else {
    for (const it of items) {
      const parts = splitSymbol(it.symbol);
      const li = el('li');
      li.appendChild(el('span', 'sug-sym', parts.display + (parts.source ? ' ' : '')));
      if (parts.source) li.lastChild.appendChild(el('span', 'tag src-' + parts.source.toLowerCase(), parts.source));
      li.appendChild(el('span', 'sug-name', it.name || ''));
      if (it.exchange) li.appendChild(el('span', 'sug-exch', it.exchange));
      li.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        addSymbol(it.symbol);
        $('#symbolInput').value = '';
        hideSuggest();
      });
      list.appendChild(li);
    }
  }
  list.hidden = false;
}

/* ================= Детальный просмотр ================= */

function openDetail(symbol) {
  state.selected = symbol;
  hover.idx = null;
  const panel = $('#detailPanel');
  panel.hidden = false;
  $('#detailSymbol').textContent = splitSymbol(symbol).display;
  $('#detailName').textContent = '';
  $('#detailPrice').textContent = '…';
  $('#detailChange').textContent = '';
  $('#detailMeta').textContent = '';
  $('#analyticsBlock').hidden = true;
  state.lastChart = null;
  updateRangeBar();
  loadChart();
}

function closeDetail() {
  state.selected = null;
  state.lastChart = null;
  state.chartGeom = null;
  hover.idx = null;
  $('#detailPanel').hidden = true;
}

async function loadChart() {
  if (!state.selected) return;
  const symbol = state.selected;
  const range = state.range;
  const status = $('#chartStatus');
  status.textContent = 'Загрузка…';
  status.hidden = false;
  try {
    const r = await fetchJSON(`/api/chart/${encodeURIComponent(symbol)}?range=${range}`);
    if (r.resolved && state.symbols.includes(symbol)) {
      const i = state.symbols.indexOf(symbol);
      state.symbols[i] = r.resolved;
      saveLS(LS_SYMBOLS, state.symbols);
    }
    if (state.selected !== symbol || state.range !== range) return; // ответ устарел
    if (r.resolved && r.resolved !== symbol) state.selected = r.resolved;
    state.lastChart = r;
    hover.idx = null;
    status.hidden = true;
    renderChart();
    renderDetailHeader(r);
    renderDetailMeta(r);
    renderAnalytics(r);
  } catch (err) {
    status.textContent = 'Ошибка загрузки графика: ' + err.message;
    status.hidden = false;
  }
}

function renderDetailHeader(r) {
  const q = state.quotes.get(state.selected);
  const price = q && q.price != null ? q.price : r.price;
  const currency = (q && q.currency !== undefined) ? q.currency : r.currency;
  $('#detailSymbol').textContent = splitSymbol(state.selected).display;

  let name = (q && q.name) || r.name || '';
  const exchange = (q && q.exchange) || r.exchange || '';
  if (exchange) name += ' · ' + exchange;
  if (r.demo) name += '  (демо-данные)';
  if (q && q.note && !r.demo) name += '  (' + q.note + ')';
  $('#detailName').textContent = name;

  const priceEl = $('#detailPrice');
  priceEl.textContent = priceFmt(price, currency);

  let change = null, pct = null;
  if (q && q.change != null) {
    change = q.change;
    pct = q.changePercent;
  } else if (r.previousClose != null && price != null) {
    change = price - r.previousClose;
    pct = (change / r.previousClose) * 100;
  }
  const changeEl = $('#detailChange');
  if (change == null) {
    changeEl.className = 'pill';
    changeEl.textContent = '—';
    return;
  }
  const up = change >= 0;
  changeEl.className = 'pill ' + (up ? 'up' : 'down');
  changeEl.textContent = `${signedFmt(change, currency)}  ${pctFmt(pct)}`;
}

function renderDetailMeta(r) {
  const q = state.quotes.get(state.selected);
  const cur = q && q.currency !== undefined ? q.currency : r.currency;
  const prevClose = q ? q.previousClose : r.previousClose;
  let dayRange = '—';
  const lo = q ? q.dayLow : r.dayLow;
  const hi = q ? q.dayHigh : r.dayHigh;
  if (lo != null && hi != null) dayRange = `${priceFmt(lo, cur)} — ${priceFmt(hi, cur)}`;

  const items = [
    ['Пред. закрытие', priceFmt(prevClose, cur)],
    ['Дн. диапазон', dayRange],
    ['Объём', volumeFmt(q ? q.volume : r.volume)],
    ['Биржа', (q && q.exchange) || r.exchange || '—'],
    ['Валюта', cur != null ? cur : 'пункты'],
    ['Источник', sourceLabel(q || r)],
  ];
  if (r.chartSource) items.push(['Свечи графика', r.demo ? 'Демо' : r.chartSource]);

  const box = $('#detailMeta');
  box.textContent = '';
  for (const [k, v] of items) {
    const d = el('div', 'meta-item');
    d.appendChild(el('span', 'meta-k', k));
    d.appendChild(el('span', 'meta-v', v));
    box.appendChild(d);
  }
}

/* ---------- Аналитика за период ---------- */

function renderAnalytics(r) {
  const box = $('#analyticsBlock');
  const pts = r.points;
  if (!pts || pts.length < 5) { box.hidden = true; return; }
  box.hidden = false;

  const closes = pts.map((p) => p[1]);
  const vols = pts.map((p) => (p.length > 2 ? p[2] : null));
  const hasVol = vols.some((v) => v != null && v > 0);
  const first = closes[0];
  const last = closes[closes.length - 1];
  const periodPct = first ? (last / first - 1) * 100 : 0;

  let min = Infinity, max = -Infinity;
  for (const c of closes) { if (c < min) min = c; if (c > max) max = c; }

  /* доходности и волатильность */
  const rets = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0) rets.push(closes[i] / closes[i - 1] - 1);
  }
  let annVol = null;
  if (rets.length >= 5) {
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
    const sd = Math.sqrt(variance);
    const minutes = ({ '5m': 5, '10m': 10, '15m': 15, '30m': 30, '60m': 60 })[r.interval] || null;
    const perYear = ({ '1d': 252, '1wk': 52, '1mo': 12 })[r.interval] || (minutes ? 252 * (390 / minutes) : 252);
    annVol = sd * Math.sqrt(perYear) * 100;
  }

  /* SMA20 */
  let sma20 = null;
  if (closes.length >= 20) {
    const last20 = closes.slice(-20);
    sma20 = last20.reduce((a, b) => a + b, 0) / 20;
  }

  const posInRange = max > min ? ((last - min) / (max - min)) * 100 : 50;

  let avgVol = null;
  if (hasVol) {
    const vv = vols.filter((v) => v != null && v > 0);
    avgVol = vv.reduce((a, b) => a + b, 0) / vv.length;
  }

  const upPeriod = periodPct >= 0;
  const items = [
    ['Изм. за период', pctFmt(periodPct), upPeriod ? 'up' : 'down'],
    ['Минимум / Максимум', `${numFull(min)} / ${numFull(max)}`, ''],
    ['Позиция в диапазоне', Math.round(posInRange) + ' %', ''],
    ['Волатильность (годовая)', annVol != null ? '≈ ' + numFull(annVol) + ' %' : '—', ''],
  ];
  if (sma20 != null) {
    items.push(['SMA20', `${numFull(sma20)} · ${last >= sma20 ? 'выше' : 'ниже'}`, last >= sma20 ? 'up' : 'down']);
  }
  if (avgVol != null) {
    items.push(['Средний объём', volumeFmt(avgVol), '']);
  }

  const boxRow = $('#analyticsRow');
  boxRow.textContent = '';
  for (const [k, v, cls] of items) {
    const d = el('div', 'meta-item' + (cls ? ' ' + cls : ''));
    d.appendChild(el('span', 'meta-k', k));
    d.appendChild(el('span', 'meta-v', v));
    boxRow.appendChild(d);
  }
}

/* ---------- Отрисовка графика ---------- */

function upColor(r) {
  const pts = r.points;
  return pts[pts.length - 1][1] >= pts[0][1] ? '#22c55e' : '#ef4444';
}

function fmtTick(ts) {
  const d = new Date(ts);
  if (state.range === '1d' || state.range === '5d') {
    return d.toLocaleTimeString('ru-RU', state.range === '1d'
      ? { hour: '2-digit', minute: '2-digit' }
      : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  }
  if (state.range === '5y') return d.toLocaleDateString('ru-RU', { month: 'short', year: '2-digit' });
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' });
}

function fmtFullTick(ts) {
  const d = new Date(ts);
  const date = d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'long' });
  if (state.range === '1d' || state.range === '5d') {
    return `${date}, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
  }
  return date + (state.range === '5y' ? ' ' + d.getFullYear() : '');
}

function renderChart() {
  const r = state.lastChart;
  const canvas = $('#detailChart');
  const wrap = $('#chartWrap');
  const W = Math.max(320, wrap.clientWidth);
  const H = Math.max(240, wrap.clientHeight);
  const ctx = setupCanvas(canvas, W, H);
  ctx.clearRect(0, 0, W, H);

  if (!r || !r.points || r.points.length < 2) {
    ctx.fillStyle = '#64748b';
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Нет данных за выбранный период', W / 2, H / 2);
    state.chartGeom = null;
    hideTooltip();
    return;
  }

  const pts = r.points;
  const pad = { l: 62, r: 72, t: 18, b: 30 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  let min = Infinity, max = -Infinity;
  for (const p of pts) {
    if (p[1] < min) min = p[1];
    if (p[1] > max) max = p[1];
  }
  const padY = (max - min) * 0.08 || Math.max(1e-9, Math.abs(max) * 0.001);
  min -= padY; max += padY;

  const t0 = pts[0][0];
  const t1 = pts[pts.length - 1][0];
  const spanT = (t1 - t0) || 1;
  const X = (t) => pad.l + ((t - t0) / spanT) * iw;
  const Y = (v) => pad.t + (1 - (v - min) / (max - min)) * ih;

  const color = upColor(r);

  /* сетка + подписи Y */
  ctx.font = '10px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const v = min + ((max - min) * i) / 4;
    const y = Y(v);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(W - pad.r, y);
    ctx.stroke();
    ctx.fillStyle = '#7c8aa0';
    ctx.fillText(numShort(v), pad.l - 8, y);
  }

  /* подписи X */
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let i = 0; i <= 4; i++) {
    const idx = Math.round((pts.length - 1) * (i / 4));
    const x = Math.min(Math.max(X(pts[idx][0]), pad.l + 24), W - pad.r - 24);
    ctx.fillStyle = '#7c8aa0';
    ctx.fillText(fmtTick(pts[idx][0]), x, H - pad.b + 9);
  }

  /* заливка под линией */
  const grad = ctx.createLinearGradient(0, pad.t, 0, H - pad.b);
  grad.addColorStop(0, hexA(color, 0.28));
  grad.addColorStop(1, hexA(color, 0));
  ctx.beginPath();
  ctx.moveTo(X(pts[0][0]), Y(pts[0][1]));
  for (let i = 1; i < pts.length; i++) ctx.lineTo(X(pts[i][0]), Y(pts[i][1]));
  ctx.lineTo(X(t1), H - pad.b);
  ctx.lineTo(X(t0), H - pad.b);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  /* линия */
  ctx.beginPath();
  ctx.moveTo(X(pts[0][0]), Y(pts[0][1]));
  for (let i = 1; i < pts.length; i++) ctx.lineTo(X(pts[i][0]), Y(pts[i][1]));
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  /* пунктир уровня последней цены + тег справа */
  const lastV = pts[pts.length - 1][1];
  const lastY = Y(lastV);
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = hexA(color, 0.5);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.l, lastY);
  ctx.lineTo(W - pad.r, lastY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(X(t1), lastY, 3.5, 0, Math.PI * 2);
  ctx.fill();

  const label = numShort(lastV);
  ctx.font = 'bold 11px system-ui, sans-serif';
  const tagW = Math.min(ctx.measureText(label).width + 12, pad.r - 10);
  roundRect(ctx, W - pad.r + 5, lastY - 9, tagW, 18, 4);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = '#0b0f17';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, W - pad.r + 5 + tagW / 2, lastY);

  state.chartGeom = { pts, X, Y, pad, W, H };

  /* ховер */
  if (hover.idx != null && hover.idx < pts.length) {
    const p = pts[hover.idx];
    const x = X(p[0]);
    const y = Y(p[1]);
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
    ctx.beginPath();
    ctx.moveTo(x, pad.t);
    ctx.lineTo(x, H - pad.b);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#e7ecf3';
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0b0f17';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    showTooltip(p, x, y);
  } else {
    hideTooltip();
  }
}

function showTooltip(p, x, y) {
  const tip = $('#chartTooltip');
  const r = state.lastChart;
  const cur = r.currency !== undefined ? r.currency : null;
  tip.innerHTML = `<b>${escapeHtml(priceFmt(p[1], cur))}</b><span class="tip-time">${escapeHtml(fmtFullTick(p[0]))}</span>`;
  tip.hidden = false;
  const wrap = $('#chartWrap');
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let left = x + 14;
  if (left + tw > wrap.clientWidth - 6) left = x - tw - 14;
  let top = y - th / 2;
  top = Math.max(4, Math.min(top, wrap.clientHeight - th - 4));
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

function hideTooltip() {
  $('#chartTooltip').hidden = true;
}

/* ================= Прочий UI ================= */

function toast(msg) {
  const t = el('div', 'toast', msg);
  $('#toasts').appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, 3500);
}

function buildIntervalSelect() {
  const sel = $('#intervalSelect');
  sel.textContent = '';
  for (const it of INTERVALS) {
    const o = el('option', null, it.label);
    o.value = String(it.v);
    sel.appendChild(o);
  }
  sel.value = String(state.intervalSec);
}

function buildRangeBar() {
  const bar = $('#rangeBar');
  bar.textContent = '';
  for (const r of RANGES) {
    const b = el('button', 'range-btn', r.label);
    b.dataset.range = r.key;
    b.addEventListener('click', () => {
      if (state.range === r.key) return;
      state.range = r.key;
      hover.idx = null;
      updateRangeBar();
      loadChart();
    });
    bar.appendChild(b);
  }
  updateRangeBar();
}

function updateRangeBar() {
  $$('.range-btn').forEach((b) => b.classList.toggle('active', b.dataset.range === state.range));
}

function buildChips() {
  const box = $('#chips');
  box.textContent = '';
  for (const s of POPULAR) {
    const c = el('button', 'chip', s);
    c.addEventListener('click', () => addSymbol(s));
    box.appendChild(c);
  }
}

/* ================= Инициализация ================= */

function bindEvents() {
  const input = $('#symbolInput');
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (!q) { hideSuggest(); return; }
    searchTimer = setTimeout(() => doSuggest(q), 250);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      addSymbol(input.value);
      input.value = '';
      hideSuggest();
    }
  });
  input.addEventListener('blur', () => setTimeout(hideSuggest, 150));

  $('#refreshBtn').addEventListener('click', () => refreshNow());

  $('#intervalSelect').addEventListener('change', (e) => {
    state.intervalSec = Number(e.target.value);
    saveLS(LS_INTERVAL, state.intervalSec);
    scheduleNext();
  });

  $('#closeDetail').addEventListener('click', closeDetail);

  const canvas = $('#detailChart');
  canvas.addEventListener('mousemove', (e) => {
    const g = state.chartGeom;
    if (!g) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < g.pts.length; i++) {
      const d = Math.abs(g.X(g.pts[i][0]) - mx);
      if (d < bestD) { bestD = d; best = i; }
    }
    hover.idx = best;
    renderChart();
  });
  canvas.addEventListener('mouseleave', () => {
    hover.idx = null;
    if (state.chartGeom) renderChart();
  });

  window.addEventListener('resize', () => {
    if (state.selected && state.lastChart) renderChart();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#suggestList').hidden) hideSuggest();
      else if (!$('#detailPanel').hidden) closeDetail();
    }
  });
}

function init() {
  let symbols = loadLS(LS_SYMBOLS, DEFAULT_SYMBOLS);
  if (!Array.isArray(symbols)) symbols = DEFAULT_SYMBOLS;
  /* миграция: Yahoo давно не транслирует МосБиржу — тикеры вида SBER.ME
     заменяем на код без суффикса, дальше авто-резолв подберёт МосБиржу */
  symbols = symbols.map((s) => String(s).replace(/\.ME$/i, ''));
  state.symbols = symbols;

  let iv = Number(loadLS(LS_INTERVAL, 15));
  if (!INTERVALS.some((i) => i.v === iv)) iv = 15;
  state.intervalSec = iv;

  buildIntervalSelect();
  buildRangeBar();
  buildChips();
  bindEvents();
  renderWatchlist();
  refreshNow();
  setInterval(tick, 1000);
}

document.addEventListener('DOMContentLoaded', init);

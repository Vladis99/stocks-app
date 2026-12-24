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

/**
 * Плашка биржи рядом с тикером. У MOEX она лишняя — биржа и так понятна
 * по группам (акции РФ, индексы, валюта…). SPB оставляем: SPB:SBER и
 * MOEX:SBER живут в одной группе «Акции РФ», и их надо различать.
 */
function sourceTag(parts) {
  if (!parts.source || parts.source === 'MOEX') return null;
  return el('span', 'tag src-spb', parts.source);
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

function numShort(v) {
  const abs = Math.abs(v);
  if (abs >= 1e9) return (v / 1e9).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' млрд';
  if (abs >= 1e6) return (v / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' млн';
  return v.toLocaleString('ru-RU', { maximumFractionDigits: abs >= 1000 ? 0 : 2 });
}

function numFull(v) {
  return v.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}

/* ================= Состояние ================= */

const DEFAULT_SYMBOLS = ['AAPL', 'NVDA', 'MOEX:IMOEX', 'MOEX:SBER', 'MOEX:GAZP', 'BABA', '0700.HK', 'BTC-USD', 'BR1!', 'MX1!', 'USD000UTSTOM', 'CNYRUB_TOM'];
const SUGGESTED_SYMBOLS = ['SPY', 'MSFT', 'TSLA', 'MOEX:YDEX', 'GC=F', 'NQ1!', 'HSI1!'];
const POPULAR = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'SPY', 'MOEX:IMOEX', 'MOEX:SBER', 'MOEX:GAZP', 'MOEX:YDEX', 'SPB:TSLA', 'BABA', '0700.HK', '000001.SS', 'MX1!', 'BR1!', 'NQ1!', 'HSI1!', 'USD000UTSTOM', 'CNYRUB_TOM', 'EURUSD=X', 'USDCNY=X', 'BTC-USD', 'ETH-USD', 'BZ=F', 'GC=F'];
const LS_SYMBOLS = 'stocks-app.watchlist.v1';
const LS_WATCHLIST_REV = 'stocks-app.watchlist.rev';
const LS_INTERVAL = 'stocks-app.interval.v1';
const LS_INDICATORS = 'stocks-app.indicators.v1';
const LS_CHART_STYLE = 'stocks-app.chartstyle.v1';
const LS_DRAWINGS = 'stocks-app.drawings.v1';
const LS_DRAWINGS_HIDDEN = 'stocks-app.drawingshidden.v1';
const LS_RANGE = 'stocks-app.range.v1';
const LS_ALERTS = 'stocks-app.alerts.v1';
const LS_LEFT_W = 'stocks-app.leftwidth.v1';
const LS_LOGO_COLORS = 'stocks-app.logocolors.v1'; /* тикер -> цвет значка */

/* Палитра для выбора цвета значка тикера: 24 готовых цвета + свой цвет */
const LOGO_PALETTE = [
  '#ef4444', '#dc2626', '#f97316', '#ea580c',
  '#f59e0b', '#eab308', '#a3e635', '#84cc16',
  '#22c55e', '#16a34a', '#10b981', '#14b8a6',
  '#06b6d4', '#0ea5e9', '#3b82f6', '#2563eb',
  '#6366f1', '#8b5cf6', '#a855f7', '#d946ef',
  '#ec4899', '#f43f5e', '#94a3b8', '#475569',
];

/* Группы списка наблюдения — пользовательские: [{id, name, auto}].
   Создаются кнопкой «+ Группа», тикеры распределяются перетаскиванием.
   «Без группы» — неявная секция в конце для нераспределённых. */
const LS_USER_GROUPS = 'stocks-app.usergroups.v1';
const LS_ASSIGN = 'stocks-app.assign.v1';
const LS_ASSIGN_MIGRATED = 'stocks-app.assign.migrated.v1';

/* Стартовый набор групп (создаётся один раз, дальше можно переименовывать
   и удалять); seed — ключ авто-категории для ОДНОКРАТНОЙ раскладки
   существующих тикеров при переходе на ручные группы. */
const GROUP_SEED = [
  { seed: 'commodity', name: 'Товарка' },
  { seed: 'crypto', name: 'Крипта' },
  { seed: 'forex', name: 'Валюты' },
  { seed: 'russia', name: 'Рынок РФ' },
  { seed: 'index', name: 'Индексы' },
  { seed: 'america', name: 'Америка' },
  { seed: 'china', name: 'Китай' },
];

/* Колонки списка наблюдения: порядок — перетаскиванием заголовков,
   видимость — меню «Колонки»; выбор сохраняется. */
const LS_COLS = 'stocks-app.columns.v1';
const LS_COL_WIDTHS = 'stocks-app.colwidths.v1';
const COLUMNS = [
  { key: 'symbol', label: 'Тикер', fixed: true },
  { key: 'name', label: 'Название' },
  { key: 'price', label: 'Цена', num: true },
  { key: 'change', label: 'Изм.', num: true },
  { key: 'pct', label: 'Изм. %', num: true },
  { key: 'fourPct', label: '4Ч %', num: true },
  { key: 'hourPct', label: 'Час %', num: true },
  { key: 'range', label: 'Диапазон', num: true },
  { key: 'spark4h', label: '4Ч' },
  { key: 'sparkHour', label: 'Час' },
  { key: 'rm', label: '', fixed: true },
];
/* «Диапазон» скрыт по умолчанию (компактность); включается в меню «Колонки» */
const DEFAULT_HIDDEN = ['range'];
/* Ширина колонок: пока пользователь не тянул ручки, таблица
   раскладывается автоматически; после первого изменения ширины
   фиксируем текущие пиксели и дальше храним их. */
const COL_MIN_WIDTH = 44;
/* Группировка списка: по классу актива / свои группы / без групп */
const LS_GROUP_MODE = 'stocks-app.groupmode.v1';
const LS_COLLAPSED = 'stocks-app.collapsed.v1';
const LS_AUTO_PAUSED = 'stocks-app.autopaused.v1';

const AUTO_GROUPS = [
  { key: 'index', name: 'Индексы' },
  { key: 'russia', name: 'Акции РФ' },
  { key: 'america', name: 'Акции США' },
  { key: 'china', name: 'Акции Азии' },
  { key: 'forex', name: 'Валюта' },
  { key: 'commodity', name: 'Сырьё и фьючерсы' },
  { key: 'crypto', name: 'Криптовалюты' },
  { key: 'other', name: 'Прочее' },
];

const INTERVALS = [
  { v: 5, label: '5 сек' },
  { v: 15, label: '15 сек' },
  { v: 30, label: '30 сек' },
  { v: 60, label: '1 мин' },
  { v: 300, label: '5 мин' },
  { v: 0, label: 'вручную' },
];

/* 4-часовик открывается по умолчанию при клике по тикеру */
const DEFAULT_RANGE = '4h';
/* Панель таймфреймов по возрастанию размера свечи: подпись = размер свечи.
   Выбранный таймфрейм сохраняется при переключении тикеров; по умолчанию 4Ч.
   10М — 10-минутки текущей сессии; 1Д — дневные свечи за год; 1Н — недельные за 2 года; 1М — месячные за 5 лет. */
const RANGES = [
  { key: '1d', label: '10М', title: '10-минутные свечи текущей сессии' },
  { key: '1h', label: '1Ч', title: 'Часовые свечи (~40 дней — хватает на EMA 200)' },
  { key: '4h', label: '4Ч', title: '4-часовые свечи (~90 дней — хватает на EMA 200)' },
  { key: '1y', label: '1Д', title: 'Дневные свечи за год («дневка»)' },
  { key: '1w', label: '1Н', title: 'Недельные свечи за 4 года (хватает на EMA 200)' },
  { key: '5y', label: '1М', title: 'Месячные свечи (стартовые 5 лет; история старше догружается колесом)' },
];

const INDICATOR_DEFS = [
  { key: 'volume', label: 'Объём', title: 'Вертикальная гистограмма объёма торгов по свечам' },
  { key: 'vprofile', label: 'Профиль объёма', title: 'Горизонтальный профиль объёма за видимый диапазон (как Volume Profile / VPVR в TradingView): тонкие серо-синие полосы по уровням цены, POC — самый длинный уровень' },
  { key: 'rsi', label: 'RSI', title: 'Индекс относительной силы (классический период 14)' },
  { key: 'macd', label: 'MACD', title: 'MACD (12, 26, 9): линия, сигнальная, гистограмма' },
  { key: 'ema', label: 'EMA', title: 'EMA 20, 50, 100 и 200 поверх цены' },
  { key: 'sma', label: 'SMA', title: 'SMA 200 поверх цены (пунктир)' },
  { key: 'fbma', label: 'FBMA', title: 'FBMA: EMA 20/50/100/200 + SMA 200 с подписями значений, облако между EMA 20 и 50 и ATR-панель (стоп/тейк по ATR). Пока включён, заменяет обычный набор EMA/SMA' },
];

const CHART_STYLES = [
  { v: 'line', label: 'Линия' },
  { v: 'candles', label: 'Свечи' },
];

/* FBMA — набор средних + ATR-панель, как в одноимённом индикаторе TradingView.
   Состав: четыре EMA (20/50/100/200) и SMA 200; облако — только между
   быстрыми EMA 20 и 50. Подписи значений — для всех линий. */
const FBMA = {
  ema: [20, 50, 100, 200],
  colors: ['#22d3ee', '#818cf8', '#fbbf24', '#fb7185'],
  sma: 200,
  smaColor: '#e2e8f0',
  atr: 14,
  slMult: 1.0,
  tpMult: 1.5,
};

/* RSI: период 14, жёлтая MA по RSI — 14 (как в индикаторе RSI на TradingView) */

const state = {
  symbols: null,
  intervalSec: 15,
  online: true,
  quotes: new Map(),     // symbol -> quote
  lastPrices: new Map(),  // symbol -> прошлая цена (для «мигалки»)
  selected: null,        // тикер в детальном просмотре
  range: DEFAULT_RANGE,
  chartStyle: 'candles', // 'line' | 'candles'
  lastChart: null,        // последний ответ /api/chart
  chartGeom: null,       // геометрия отрисовки для ховера
  indicators: { volume: true, vprofile: true, rsi: true, macd: true, ema: true, sma: false, fbma: false },
  userGroups: null,     // пользовательские группы: [{id, name, auto, seed?}]
  assign: {},           // symbol -> id группы (нет записи = «Без группы»)
  colOrder: null,       // порядок колонок таблицы
  colHidden: null,      // Set скрытых колонок
  colWidths: null,      // {key: px} — ширины колонок (null = авто)
  groupMode: 'auto',    // 'auto' | 'manual' | 'none'
  collapsed: null,      // Set свёрнутых групп
  autoPaused: null,     // Set категорий на паузе (авто-группировка)
  cutOpen: false,       // открыт ли авторазрез
  alerts: [],           // алерты по цене: {id, symbol, level, dir, state, firedAt, priceAtFire}
  alertsUnread: 0,      // сработавшие, не просмотренные
  notifications: [],    // последние уведомления серверных сценариев (сессия)
  serverRules: [],      // правила сценариев с сервера (data/notifications.json)
  serverRulesRuntime: {}, // id правила -> { ts, view, met } последнего опроса
  serverRulesSig: '',   // отпечаток для пропуска лишних перерисовок
  serverRulesError: null,
  logoColors: null,     // symbol -> цвет значка (выбирается кликом по логотипу)
  view: null,           // окно графика [i0, i1] при зуме (null = всё)
  priceZoom: 1,         // ручной масштаб цены (1 = авто-подгонка)
  pricePan: 0,          // ручной сдвиг графика по вертикали (доля диапазона)
  axisDrag: null,       // перетаскивание ценовой/временной оси
  drawTool: null,       // 'line' | 'level' | null
  drawPts: [],          // якоря строящейся линии
  drawCursor: null,     // позиция курсора в режиме рисования
  panning: null,        // сдвиг графика мышью
  drawDrag: null,       // перетаскивание якоря/линии/уровня/линейки
  suppressDrawClick: false, // после перетаскивания не создавать новый объект
  drawings: null,       // {lines:[], levels:[]} для текущего тикера
  drawingsHidden: false, // скрыть все рисунки (линии, уровни, линейки), не удаляя их
  measures: [],         // измерения-линейки: [{t1,p1,t2,p2}] (сессия, не сохраняются)
  measureAnchor: null,  // первый якорь строящегося измерения
  lastHeaderPrice: null, // последняя цена в шапке — для вспышки
  historyLoading: false, // идёт догрузка старой истории при отдалении
  historyExhausted: false, // старше загруженного история уже не отдаётся
  historyDesired: null, // сколько баров хочет показать пользователь (колесо загружает)
  historySeq: 0, // токен: старый ответ после смены тикера/ТФ игнорируется
  timerId: null,
  nextTickAt: 0,
  searchSeq: 0,
};

const hover = { idx: null, x: null, y: null };
const drag = { symbol: null };
const colDrag = { key: null };

/* ================= Чистая логика (public/lib/*) ================= */

const {
  calcEMA, calcSMA, calcRSI, calcMACD, calcATR, calcVolumeProfile,
  findDivergences,
  buildTimeAxis,
  segDist, distToLine, hitDrawing, hitMeasure, hitAnyMeasure, applyDrawDrag,
  evaluateAlert,
} = window.StocksLib;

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
  const W = 80, H = 22;
  if (!points || points.length < 2) {
    /* пустой мини-график всё равно должен занимать 80×22, иначе canvas
       растянет строку до своих 300×150 по умолчанию */
    setupCanvas(canvas, W, H);
    return;
  }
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

/* ---------- Группы: категория тикера и перенос между группами ---------- */

/* Эвристика до загрузки котировки (чтобы группы не прыгали). */
function guessCategory(symbol) {
  const s = String(symbol).toUpperCase();
  if (/[A-Z0-9]{2,8}-USD$/.test(s)) return 'crypto';
  if (s.endsWith('=F')) return 'commodity';
  if (s.endsWith('=X')) return 'forex'; /* валютные пары Yahoo: EURUSD=X, USDCNY=X */
  if (/^[A-Z]{3}RUB(_TOM|_TOD)?$/.test(s)) return 'forex'; /* валютный рынок МосБиржи */
  if (s.startsWith('^')) return 'index';
  if (/^MX\d!$/.test(s)) return 'index'; /* непрерывные фьючерсы MIX */
  if (/\.(SS|SZ|HK)$/.test(s)) return 'china';
  if (s.startsWith('MOEX:')) return 'russia';
  return 'america';
}

/* ---------- Пользовательские группы: хранение и перенос тикеров ---------- */

function saveUserGroups() { saveLS(LS_USER_GROUPS, state.userGroups); }
function saveAssign() { saveLS(LS_ASSIGN, state.assign); }

function initUserGroups() {
  const saved = loadLS(LS_USER_GROUPS, null);
  if (Array.isArray(saved) && saved.length && saved.every((g) => g && g.id && g.name)) {
    state.userGroups = saved.map((g) => ({
      id: g.id,
      name: String(g.name),
      auto: g.auto !== false,
      seed: g.seed || null,
    }));
  } else {
    state.userGroups = GROUP_SEED.map((g, i) => ({
      id: 'g' + Date.now() + i,
      name: g.name,
      auto: true,
      seed: g.seed,
    }));
    saveUserGroups();
  }
  const savedAssign = loadLS(LS_ASSIGN, null);
  state.assign = (savedAssign && typeof savedAssign === 'object' && !Array.isArray(savedAssign)) ? savedAssign : {};
}

/* Однократная раскладка существующих тикеров по категориям бирж при
   переходе на ручные группы — последнее авто-определение. */
function maybeMigrateAssignments() {
  if (loadLS(LS_ASSIGN_MIGRATED, false)) return;
  saveLS(LS_ASSIGN_MIGRATED, true);
  let changed = false;
  for (const s of state.symbols) {
    if (state.assign[s]) continue;
    const q = state.quotes.get(s);
    const cat = (q && q.category) || guessCategory(s);
    const g = state.userGroups.find((t) => t.seed === cat);
    if (g) { state.assign[s] = g.id; changed = true; }
  }
  if (changed) saveAssign();
}

/* Тикеры группы (gid == null — «Без группы»). */
function symbolsOfGroup(gid) {
  return state.symbols.filter((s) => (gid == null
    ? (state.assign[s] == null || !state.userGroups.some((g) => g.id === state.assign[s]))
    : state.assign[s] === gid));
}

/* Перестановка внутри списка (before — вставить перед target);
   бросок на строку другой группы переносит тикер туда. */
function moveSymbol(src, target, before) {
  if (!src || src === target) return;
  /* в авто-режиме группы равны классу актива — перенос между разными
     классами не имеет смысла, разрешаем только порядок внутри группы */
  if (state.groupMode === 'auto' && categoryOf(src) !== categoryOf(target)) return;
  const srcG = state.assign[src];
  const tgtG = state.assign[target];
  if (state.groupMode === 'manual' && srcG !== tgtG) {
    if (tgtG == null) delete state.assign[src];
    else state.assign[src] = tgtG;
    saveAssign();
  }
  const from = state.symbols.indexOf(src);
  if (from === -1) return;
  state.symbols.splice(from, 1);
  const to = state.symbols.indexOf(target);
  if (to === -1) state.symbols.push(src);
  else if (before) state.symbols.splice(to, 0, src);
  else state.symbols.splice(to + 1, 0, src);
  saveLS(LS_SYMBOLS, state.symbols);
  renderWatchlist();
}

/* Перенос тикера на заголовок группы — в начало группы. */
function moveToGroup(src, gid) {
  if (!src || state.groupMode !== 'manual') return;
  if (gid == null) delete state.assign[src];
  else state.assign[src] = gid;
  saveAssign();
  const from = state.symbols.indexOf(src);
  if (from !== -1) state.symbols.splice(from, 1);
  const idx = state.symbols.findIndex((s) => (gid == null ? state.assign[s] == null : state.assign[s] === gid));
  if (idx === -1) state.symbols.push(src);
  else state.symbols.splice(idx, 0, src);
  saveLS(LS_SYMBOLS, state.symbols);
  renderWatchlist();
}

function clearDropHints() {
  $$('.drop-above, .drop-below, .drop-into', $('#watchBody'))
    .forEach((n) => n.classList.remove('drop-above', 'drop-below', 'drop-into'));
}

/* ---------- Колонки: порядок и видимость ---------- */

function saveCols() {
  saveLS(LS_COLS, { order: state.colOrder, hidden: [...state.colHidden] });
}

/* ---------- Ширина колонок: ручки на заголовках ---------- */

/* Запасные ширины для колонок, которые стали видимы уже после того,
   как пользователь один раз зафиксировал ширины. */
const COL_FALLBACK_WIDTH = {
  symbol: 92, name: 150, price: 100, change: 84, pct: 72, fourPct: 64,
  hourPct: 64, range: 170, spark4h: 90, sparkHour: 90, rm: 32,
};

function saveColWidths() { saveLS(LS_COL_WIDTHS, state.colWidths); }

function initColumnWidths() {
  const saved = loadLS(LS_COL_WIDTHS, null);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    state.colWidths = null;
    return;
  }
  const valid = new Set(COLUMNS.map((c) => c.key));
  const out = {};
  for (const [key, w] of Object.entries(saved)) {
    if (!valid.has(key)) continue;
    const n = Number(w);
    if (Number.isFinite(n) && n > 0) out[key] = Math.max(COL_MIN_WIDTH, Math.round(n));
  }
  state.colWidths = Object.keys(out).length ? out : null;
}

function applyColWidths() {
  const table = $('table.watch');
  const cg = $('#watchCols');
  if (!table || !cg) return;
  cg.textContent = '';
  if (!state.colWidths) {
    table.classList.remove('fixed-layout');
    table.style.width = '';
    table.style.minWidth = '';
    return;
  }
  table.classList.add('fixed-layout');
  let total = 0;
  for (const col of visibleColumns()) {
    const w = state.colWidths[col.key] || COL_FALLBACK_WIDTH[col.key] || 90;
    total += w;
    const c = document.createElement('col');
    c.style.width = w + 'px';
    cg.appendChild(c);
  }
  /* фиксированные ширины не растягиваем; если карточка шире — пусть
     таблица заполнит её, но колонки не «прыгают» при перетаскивании */
  table.style.width = total + 'px';
  table.style.minWidth = '100%';
}

/* Перед первым изменением ширины фиксируем текущую раскладку в пикселях,
   чтобы дальше тянуть колонки без скачка. */
function freezeColumnWidths() {
  if (state.colWidths) return;
  const widths = {};
  for (const th of $$('#watchHead th')) {
    if (!th.dataset.col) continue;
    widths[th.dataset.col] = Math.max(COL_MIN_WIDTH, Math.round(th.getBoundingClientRect().width));
  }
  state.colWidths = widths;
  saveColWidths();
}

function startColumnResize(key, e) {
  e.preventDefault();
  e.stopPropagation();
  freezeColumnWidths();
  const th = e.currentTarget.closest('th');
  const grip = e.currentTarget;
  const startX = e.clientX;
  const startW = state.colWidths[key] || (th ? th.getBoundingClientRect().width : COL_FALLBACK_WIDTH[key] || 90);
  grip.classList.add('active');
  document.body.classList.add('col-resizing');
  if (th) th.draggable = false;

  const move = (ev) => {
    state.colWidths[key] = Math.max(COL_MIN_WIDTH, Math.round(startW + (ev.clientX - startX)));
    applyColWidths();
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    grip.classList.remove('active');
    document.body.classList.remove('col-resizing');
    if (th) th.draggable = true;
    saveColWidths();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up, { once: true });
}

function resetColumnWidth(key) {
  if (!state.colWidths) return;
  delete state.colWidths[key];
  if (!Object.keys(state.colWidths).length) state.colWidths = null;
  saveColWidths();
  applyColWidths();
}

function resetAllColumnWidths() {
  state.colWidths = null;
  saveColWidths();
  applyColWidths();
}

/* Автоширина: временный клон таблицы без фиксированных ширин сам
   подстраивается под содержимое — снимаем с него размеры колонок. */
function autoFitColumns() {
  const table = $('table.watch');
  if (!table) return;
  const cols = visibleColumns();
  const clone = table.cloneNode(true);
  clone.classList.remove('fixed-layout');
  clone.removeAttribute('style');
  clone.style.position = 'absolute';
  clone.style.left = '-10000px';
  clone.style.top = '0';
  clone.style.width = 'auto';
  clone.style.visibility = 'hidden';
  const cg = clone.querySelector('colgroup');
  if (cg) cg.remove();
  for (const r of clone.querySelectorAll('tr.group-head')) r.remove();
  document.body.appendChild(clone);

  const head = clone.querySelector('#watchHead');
  const widths = {};
  for (let i = 0; i < cols.length; i++) {
    const col = cols[i];
    const th = head && head.children[i];
    const w = th ? th.getBoundingClientRect().width : (COL_FALLBACK_WIDTH[col.key] || 90);
    const min = col.key === 'rm' ? 26 : COL_MIN_WIDTH;
    const maxAllowed = col.key === 'name' ? 320 : 260;
    widths[col.key] = Math.max(min, Math.min(maxAllowed, Math.ceil(w) + 2));
  }
  clone.remove();

  state.colWidths = widths;
  saveColWidths();
  applyColWidths();
}

function initColumns() {
  const valid = COLUMNS.map((c) => c.key);
  const saved = loadLS(LS_COLS, null);
  let order = (saved && Array.isArray(saved.order)) ? saved.order.filter((k) => valid.includes(k)) : valid.slice();
  /* новые колонки добавляются перед кнопкой удаления, а не после неё */
  for (const k of valid) {
    if (order.includes(k)) continue;
    const rmIdx = order.indexOf('rm');
    if (rmIdx === -1) order.push(k);
    else order.splice(rmIdx, 0, k);
  }
  state.colOrder = order;
  let hidden = (saved && Array.isArray(saved.hidden)) ? saved.hidden.filter((k) => valid.includes(k)) : DEFAULT_HIDDEN.slice();
  hidden = hidden.filter((k) => !(COLUMNS.find((c) => c.key === k) || {}).fixed);
  state.colHidden = new Set(hidden);
}

function visibleColumns() {
  const byKey = new Map(COLUMNS.map((c) => [c.key, c]));
  return state.colOrder
    .map((k) => byKey.get(k))
    .filter((c) => c && (!state.colHidden.has(c.key) || c.fixed));
}

function renderTableHead() {
  const tr = $('#watchHead');
  tr.textContent = '';
  for (const col of visibleColumns()) {
    const th = el('th', col.num ? 'num' : '', col.label);
    th.dataset.col = col.key;
    if (col.key === 'spark4h') th.title = 'Мини-график: движение за последние 4 часа';
    if (col.key === 'sparkHour') th.title = 'Движение за последний час';
    if (!col.fixed) {
      th.title = (th.title ? th.title + ' — ' : '') + 'перетащите, чтобы изменить порядок';
      th.draggable = true;
      bindHeaderDnD(th, col.key);
    }
    if (col.key !== 'rm') {
      const grip = el('span', 'col-grip');
      grip.title = 'Потяните, чтобы изменить ширину колонки · двойной клик — авто';
      grip.addEventListener('mousedown', (e) => startColumnResize(col.key, e));
      grip.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        resetColumnWidth(col.key);
      });
      th.appendChild(grip);
    }
    tr.appendChild(th);
  }
  applyColWidths();
}

function bindHeaderDnD(th, key) {
  th.addEventListener('dragstart', (e) => {
    colDrag.key = key;
    th.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', key); } catch { /* ignore */ }
  });
  th.addEventListener('dragend', () => {
    th.classList.remove('dragging');
    $$('#watchHead .drop-left, #watchHead .drop-right')
      .forEach((n) => n.classList.remove('drop-left', 'drop-right'));
    colDrag.key = null;
  });
  th.addEventListener('dragover', (e) => {
    if (!colDrag.key || colDrag.key === key) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = th.getBoundingClientRect();
    const before = e.clientX < rect.left + rect.width / 2;
    th.classList.toggle('drop-left', before);
    th.classList.toggle('drop-right', !before);
  });
  th.addEventListener('dragleave', () => th.classList.remove('drop-left', 'drop-right'));
  th.addEventListener('drop', (e) => {
    e.preventDefault();
    th.classList.remove('drop-left', 'drop-right');
    const src = colDrag.key;
    if (!src || src === key) { colDrag.key = null; return; }
    const rect = th.getBoundingClientRect();
    const before = e.clientX < rect.left + rect.width / 2;
    colDrag.key = null;
    moveColumn(src, key, before);
  });
}

function moveColumn(src, target, before) {
  const from = state.colOrder.indexOf(src);
  if (from === -1) return;
  state.colOrder.splice(from, 1);
  const to = state.colOrder.indexOf(target);
  if (to === -1) state.colOrder.push(src);
  else if (before) state.colOrder.splice(to, 0, src);
  else state.colOrder.splice(to + 1, 0, src);
  saveCols();
  renderTableHead();
  renderWatchlist();
}

function buildColsPanel() {
  const panel = $('#colsPanel');
  panel.textContent = '';
  for (const col of COLUMNS) {
    if (col.fixed) continue;
    const row = el('label', 'cols-row');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = !state.colHidden.has(col.key);
    cb.addEventListener('change', () => {
      if (cb.checked) state.colHidden.delete(col.key);
      else state.colHidden.add(col.key);
      saveCols();
      renderTableHead();
      renderWatchlist();
    });
    row.appendChild(cb);
    row.appendChild(el('span', null, col.label));
    panel.appendChild(row);
  }
  const reset = el('button', 'btn small', 'Сбросить');
  reset.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    state.colOrder = COLUMNS.map((c) => c.key);
    state.colHidden = new Set(DEFAULT_HIDDEN.slice());
    saveCols();
    buildColsPanel();
    renderTableHead();
    renderWatchlist();
  });
  panel.appendChild(reset);

  const resetW = el('button', 'btn small', 'Сбросить ширины');
  resetW.title = 'Вернуть автоматическую ширину колонок';
  resetW.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    resetAllColumnWidths();
  });
  panel.appendChild(resetW);
}

function toggleColsPanel(show) {
  const panel = $('#colsPanel');
  if (show == null) show = panel.hidden;
  if (show) buildColsPanel();
  panel.hidden = !show;
}

/* ================= Список наблюдения ================= */

/* Категория тикера для авто-группировки: из котировки, а до её загрузки —
   по эвристике (чтобы группы не прыгали). */
function categoryOf(symbol) {
  const q = state.quotes.get(symbol);
  return (q && q.category) || guessCategory(symbol);
}

function isCollapsed(key) {
  return state.collapsed && state.collapsed.has(key);
}

function toggleGroupCollapsed(key) {
  if (!state.collapsed) state.collapsed = new Set();
  if (state.collapsed.has(key)) state.collapsed.delete(key);
  else state.collapsed.add(key);
  saveLS(LS_COLLAPSED, [...state.collapsed]);
  renderWatchlist();
}

/* Строки внутри группы помечаем классом — по нему рисуется отступ
   и направляющая линия, чтобы было видно вложенность. */
function appendGroupRows(body, symbols) {
  for (const symbol of symbols) {
    const row = buildRow(symbol, state.quotes.get(symbol));
    row.classList.add('in-group');
    body.appendChild(row);
  }
}

function renderWatchlist() {
  const body = $('#watchBody');
  body.textContent = '';
  $('#emptyState').hidden = state.symbols.length > 0;

  if (state.groupMode === 'none') {
    for (const symbol of state.symbols) body.appendChild(buildRow(symbol, state.quotes.get(symbol)));
  } else if (state.groupMode === 'auto') {
    /* Общепринятый вид: разделы по классу актива в фиксированном порядке,
       пустые скрыты, заголовок сворачивает раздел. */
    const buckets = new Map(AUTO_GROUPS.map((g) => [g.key, []]));
    for (const symbol of state.symbols) {
      const cat = categoryOf(symbol);
      const key = buckets.has(cat) ? cat : 'other';
      buckets.get(key).push(symbol);
    }
    for (const g of AUTO_GROUPS) {
      const syms = buckets.get(g.key);
      if (!syms.length) continue;
      const groupKey = 'auto:' + g.key;
      body.appendChild(buildGroupHead(g, syms.length, false, groupKey));
      if (!isCollapsed(groupKey)) {
        appendGroupRows(body, syms);
      }
    }
  } else {
    /* ручные группы — видны всегда (даже пустые), чтобы можно было
       перетащить тикеры; порядок = порядок создания */
    for (const g of state.userGroups) {
      const syms = symbolsOfGroup(g.id);
      body.appendChild(buildGroupHead(g, syms.length, false, g.id));
      if (!isCollapsed(g.id)) {
        appendGroupRows(body, syms);
      }
    }
    const unassigned = symbolsOfGroup(null);
    if (unassigned.length) {
      body.appendChild(buildGroupHead({ id: null, name: 'Без группы', auto: true }, unassigned.length, true, 'unassigned'));
      if (!isCollapsed('unassigned')) {
        appendGroupRows(body, unassigned);
      }
    }
  }

  const newPrices = new Map();
  for (const [s, q] of state.quotes) {
    if (q && q.price != null) newPrices.set(s, q.price);
  }
  state.lastPrices = newPrices;
}

function buildGroupHead(g, count, isUnassigned, groupKey) {
  const tr = el('tr', 'group-head');
  const key = groupKey != null ? groupKey : (isUnassigned ? 'unassigned' : g.id);
  if (isCollapsed(key)) tr.classList.add('collapsed');
  const td = el('td');
  td.colSpan = visibleColumns().length;
  td.appendChild(el('span', 'group-caret', '▾'));
  td.appendChild(el('span', 'group-title', g.name));
  td.appendChild(el('span', 'group-count', String(count)));
  td.addEventListener('click', () => toggleGroupCollapsed(key));
  tr.title = isCollapsed(key) ? 'Развернуть группу' : 'Свернуть группу';

  tr.appendChild(td);

  /* приём перетаскивания: перенос тикера в эту группу (в начало) —
     только в ручном режиме */
  tr.addEventListener('dragover', (e) => {
    if (state.groupMode !== 'manual' || !drag.symbol) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    tr.classList.add('drop-into');
  });
  tr.addEventListener('dragleave', () => tr.classList.remove('drop-into'));
  tr.addEventListener('drop', (e) => {
    if (state.groupMode !== 'manual') return;
    e.preventDefault();
    tr.classList.remove('drop-into');
    if (drag.symbol) moveToGroup(drag.symbol, isUnassigned ? null : g.id);
    drag.symbol = null;
  });
  return tr;
}

/* Процент изменения по хвосту свечей (мини-графики «4Ч»/«Час»). */
function tailPctOf(points) {
  if (!points || points.length < 2) return null;
  const first = points[0][1];
  const last = points[points.length - 1][1];
  return first ? (last / first - 1) * 100 : null;
}

/* Процент изменения за последний час — по тем же точкам,
   что и мини-график «Час». */
function hourPctOf(q) {
  return tailPctOf(q && q.sparkHour);
}

/* Ячейка строки по ключу колонки. */
function cellFor(col, symbol, q, parts) {
  const key = col.key;

  /* удаление — для любых состояний строки */
  if (key === 'rm') {
    const td = el('td', 'col-rm');
    const rm = el('button', 'rm', '✕');
    rm.title = 'Удалить из списка';
    rm.addEventListener('click', (e) => { e.stopPropagation(); removeSymbol(symbol); });
    td.appendChild(rm);
    return td;
  }

  /* строка ещё грузится / тикер не найден / источник недоступен */
  if (!q || q.notFound || q.unavailable) {
    if (key === 'symbol') {
      const td = el('td', 'col-symbol');
      td.appendChild(logoChip(symbol));
      td.appendChild(el('span', 'sym', parts.display));
      const tg = sourceTag(parts);
      if (tg) td.appendChild(tg);
      return td;
    }
    if (key === 'name') {
      const text = !q ? '…' : (q.notFound ? 'Тикер не найден' : 'Источник недоступен');
      return el('td', 'col-name muted', text);
    }
    if (key === 'spark4h' || key === 'sparkHour') return el('td', 'col-spark');
    return el('td', 'num muted', '—');
  }

  /* загруженная строка */
  const up = (q.change != null ? q.change : 0) >= 0;
  switch (key) {
    case 'symbol': {
      const td = el('td', 'col-symbol');
      td.appendChild(logoChip(symbol));
      td.appendChild(el('span', 'sym', parts.display));
      const tg = sourceTag(parts);
      if (tg) td.appendChild(tg);
      return td;
    }
    case 'name':
      return el('td', 'col-name', q.name || '');
    case 'price': {
      const td = el('td', 'num price');
      td.appendChild(document.createTextNode(q.price != null ? priceFmt(q.price, q.currency) : '—'));
      /* стрелка направления за торговую сессию (для инструментов без сессии —
         за последний торговый день): зелёная вверх, красная вниз */
      const dir = q.change != null ? q.change
        : (q.changePercent != null ? q.changePercent : (q.previousClose != null && q.price != null ? q.price - q.previousClose : null));
      if (dir != null && Math.abs(dir) > 1e-9) {
        const rising = dir > 0;
        const arrow = el('span', 'price-arrow ' + (rising ? 'up' : 'down'), rising ? '▲' : '▼');
        arrow.title = rising ? 'Выше закрытия предыдущей сессии' : 'Ниже закрытия предыдущей сессии';
        td.appendChild(arrow);
      }
      const prev = state.lastPrices.get(symbol);
      if (prev != null && q.price != null && prev !== q.price) {
        td.classList.add(q.price > prev ? 'flash-up' : 'flash-down');
      }
      return td;
    }
    case 'change':
      return el('td', 'num ' + (up ? 'up' : 'down'), signedFmt(q.change, q.currency));
    case 'pct': {
      const td = el('td', 'num');
      td.appendChild(el('span', 'pill ' + (up ? 'up' : 'down'), pctFmt(q.changePercent)));
      return td;
    }
    case 'hourPct': {
      const hp = hourPctOf(q);
      if (hp == null) {
        const td = el('td', 'num muted', '—');
        if (q.intraday === false) td.title = 'Нет внутридневных данных — инструмент рассчитывается раз в день';
        return td;
      }
      const td = el('td', 'num');
      td.appendChild(el('span', 'pill ' + (hp >= 0 ? 'up' : 'down'), pctFmt(hp)));
      td.title = 'Изменение за последний час';
      return td;
    }
    case 'fourPct': {
      const fp = tailPctOf(q.spark4h);
      if (fp == null) {
        const td = el('td', 'num muted', '—');
        if (q.intraday === false) td.title = 'Нет внутридневных данных — инструмент рассчитывается раз в день';
        return td;
      }
      const td = el('td', 'num');
      td.appendChild(el('span', 'pill ' + (fp >= 0 ? 'up' : 'down'), pctFmt(fp)));
      td.title = 'Изменение за последние 4 часа';
      return td;
    }
    case 'range': {
      const range = q.dayLow != null && q.dayHigh != null
        ? `${priceFmt(q.dayLow, q.currency)} — ${priceFmt(q.dayHigh, q.currency)}`
        : '—';
      return el('td', 'num', range);
    }
    case 'spark4h': {
      const pts = Array.isArray(q.spark4h) ? q.spark4h : [];
      const td = el('td', 'col-spark');
      if (pts.length < 2) {
        td.classList.add('muted');
        td.textContent = '—';
        td.title = q.intraday === false
          ? 'Нет внутридневных данных — инструмент рассчитывается раз в день'
          : 'Нет данных за последние 4 часа';
        return td;
      }
      const up4 = pts[pts.length - 1][1] >= pts[0][1];
      const cv = el('canvas');
      cv.title = 'Движение за последние 4 часа';
      td.appendChild(cv);
      drawSpark(cv, pts, up4);
      return td;
    }
    case 'sparkHour': {
      const pts = Array.isArray(q.sparkHour) ? q.sparkHour : [];
      const td = el('td', 'col-spark');
      if (pts.length < 2) {
        td.classList.add('muted');
        td.textContent = '—';
        td.title = q.intraday === false
          ? 'Нет внутридневных данных — инструмент рассчитывается раз в день'
          : 'Нет данных за последний час';
        return td;
      }
      const hourUp = pts[pts.length - 1][1] >= pts[0][1];
      const cv = el('canvas');
      cv.title = 'Движение за последний час';
      td.appendChild(cv);
      drawSpark(cv, pts, hourUp);
      return td;
    }
    default:
      return el('td', null, '');
  }
}

function buildRow(symbol, q) {
  const tr = el('tr', 'row');
  const parts = splitSymbol(symbol);
  tr.dataset.symbol = symbol;

  if (q && (q.notFound || q.unavailable)) tr.classList.add('row-error');
  for (const col of visibleColumns()) {
    tr.appendChild(cellFor(col, symbol, q, parts));
  }

  tr.addEventListener('click', () => {
    if (!(q && q.notFound)) openDetail(symbol);
  });

  /* перетаскивание: тянуть строку — меняется порядок; бросить на строку
     другой группы — переносится в неё; на заголовок группы — в начало */
  tr.draggable = true;
  tr.addEventListener('dragstart', (e) => {
    drag.symbol = symbol;
    tr.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', symbol); } catch { /* ignore */ }
  });
  tr.addEventListener('dragend', () => {
    tr.classList.remove('dragging');
    clearDropHints();
    drag.symbol = null;
  });
  tr.addEventListener('dragover', (e) => {
    if (!drag.symbol || drag.symbol === symbol) return;
    if (state.groupMode === 'auto' && categoryOf(drag.symbol) !== categoryOf(symbol)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = tr.getBoundingClientRect();
    const before = e.clientY < rect.top + rect.height / 2;
    tr.classList.toggle('drop-above', before);
    tr.classList.toggle('drop-below', !before);
  });
  tr.addEventListener('dragleave', () => tr.classList.remove('drop-above', 'drop-below'));
  tr.addEventListener('drop', (e) => {
    e.preventDefault();
    tr.classList.remove('drop-above', 'drop-below');
    const src = drag.symbol;
    if (!src || src === symbol) { drag.symbol = null; return; }
    const rect = tr.getBoundingClientRect();
    const before = e.clientY < rect.top + rect.height / 2;
    drag.symbol = null;
    moveSymbol(src, symbol, before);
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

/* Тикеры для автообновления: паузные группы исключаются,
   «Без группы» обновляется всегда; открытый тикер — всегда. */
function autoSymbols() {
  let list;
  if (state.groupMode === 'auto') {
    const paused = state.autoPaused || new Set();
    list = state.symbols.filter((s) => !paused.has(categoryOf(s)));
  } else if (state.groupMode === 'none') {
    list = state.symbols.slice();
  } else {
    const active = new Set(state.userGroups.filter((g) => g.auto !== false).map((g) => g.id));
    list = state.symbols.filter((s) => {
      const gid = state.assign[s];
      return gid == null || active.has(gid);
    });
  }
  if (state.selected && state.symbols.includes(state.selected) && !list.includes(state.selected)) {
    list.push(state.selected);
  }
  return list;
}

/* ---------- Единый цикл: состояние -> отрисовка ---------- */

/**
 * Применить свежие котировки к состоянию (с авто-резолвом биржи).
 * Вся логика слияния — здесь, а не в сетевом коде.
 */
function applyQuotes(quotes) {
  const map = new Map(state.quotes);
  const aliasNotes = new Set();
  let symbolsChanged = false;
  for (const q of quotes || []) {
    let key = q.symbol;
    if (q.resolved && q.resolved !== q.symbol) {
      const i = state.symbols.indexOf(q.symbol);
      if (i !== -1) {
        const already = state.symbols.indexOf(q.resolved);
        if (already !== -1 && already !== i) {
          /* такая бумага уже есть в списке (SPB:AAPL → AAPL) — строку-псевдоним
             убираем, чтобы не было двух одинаковых строк */
          state.symbols.splice(i, 1);
          delete state.assign[q.symbol];
        } else {
          state.symbols[i] = q.resolved;
          if (state.assign[q.symbol] != null) state.assign[q.resolved] = state.assign[q.symbol];
          delete state.assign[q.symbol];
        }
        if (state.selected === q.symbol) state.selected = q.resolved;
        symbolsChanged = true;
      }
      if (q.alias) aliasNotes.add(`${q.alias} → ${q.resolved}`);
      key = q.resolved;
      q.symbol = key;
    }
    map.set(key, q);
  }
  if (symbolsChanged) {
    saveLS(LS_SYMBOLS, state.symbols);
    saveAssign();
  }
  state.quotes = map;
  for (const note of aliasNotes) toast(`Тикер ${note}`);
}

/**
 * Отрисовать весь видимый интерфейс из состояния.
 * После любых изменений state достаточно вызвать renderAll() —
 * больше не нужно помнить про каждый виджет отдельно.
 */
function renderAll(opts = {}) {
  renderWatchlist();
  renderAlertsBadge();
  if (state.selected) {
    renderDetailHeader(state.lastChart);
    if (opts.chart && state.lastChart) renderChart();
  }
  if (!$('#alertsPanel').hidden) renderAlertsPanel();
}

/* Тихая перезагрузка данных графика (без сброса зума/рисунков) —
   вызывается вместе с обновлением котировок, чтобы график не «застывал». */
let chartRefreshBusy = false;
async function refreshChartSilent() {
  if (!state.selected || chartRefreshBusy || document.hidden) return;
  /* график ещё не загружен (например, прошлая попытка упала) — грузим как при открытии */
  if (!state.lastChart) {
    if (!$('#detailPanel').hidden) loadChart();
    return;
  }
  const symbol = state.selected;
  const range = state.range;
  const oldPts = state.lastChart.points || [];
  const oldLen = oldPts.length;
  chartRefreshBusy = true;
  try {
    const r = await fetchJSON(`/api/chart/${encodeURIComponent(symbol)}?range=${range}`);
    if (state.selected !== symbol || state.range !== range) return; /* устарел */
    /* старшая история, догруженная зумом, не должна теряться при тихом обновлении */
    if (oldPts.length && r.points && r.points.length) {
      const firstFresh = r.points[0][0];
      const older = oldPts.filter((p) => p[0] < firstFresh);
      if (older.length) r.points = older.concat(r.points);
    }
    const newLen = r.points ? r.points.length : 0;
    /* если пользователь смотрел последние свечи — окно следует за данными */
    if (state.view) {
      const count = state.view[1] - state.view[0];
      if (state.view[1] >= oldLen - 1) {
        state.view = count >= newLen ? null : [Math.max(0, newLen - count), newLen];
      }
    }
    state.lastChart = r;
    renderAll({ chart: true });
    if (state.cutOpen) showCut();
  } catch { /* тихо: график остаётся с прежними данными */ }
  finally { chartRefreshBusy = false; }
}

/**
 * Проверка актуальности: /api/health сравнивает время запуска процесса с
 * mtime src/server.js (stale — сервер крутит старый код), а mtime public/app.js
 * сравниваем с тем, что видели при загрузке страницы (appMtime изменился —
 * интерфейс на сервере новее открытой вкладки, нужен Ctrl+F5).
 */
let uiSeenAppMtime = null;
async function checkServerHealth() {
  let h;
  try { h = await fetchJSON('/api/health'); } catch { return; }
  const box = $('#staleWarn');
  if (!box) return;
  const msgs = [];
  if (h && h.appMtime) {
    if (uiSeenAppMtime == null) uiSeenAppMtime = h.appMtime;
    else if (h.appMtime !== uiSeenAppMtime) {
      msgs.push('Интерфейс на сервере обновился — нажмите Ctrl+F5, чтобы загрузить новую версию.');
    }
  }
  if (h && h.stale) {
    const fmt = (ms) => new Date(ms).toLocaleString('ru-RU');
    msgs.push(`⚠ Сервер запущен ${fmt(h.startedAt)}, а его код изменён позже (${fmt(h.codeMtime)}). `
      + 'Перезапустите сервер (scripts\\stop.cmd → scripts\\start.cmd) — иначе серверная часть работает по-старому.');
  }
  box.hidden = !msgs.length;
  if (msgs.length) box.textContent = msgs.join(' ');
}

async function refreshNow(fetchAll) {
  scheduleNext();
  checkServerHealth();
  const fetchSyms = fetchAll ? state.symbols.slice() : autoSymbols();
  if (fetchSyms.length) {
    const url = '/api/quotes?symbols=' + encodeURIComponent(fetchSyms.join(','));
    try {
      const data = await fetchJSON(url);
      applyQuotes(data.quotes); /* слияние + авто-резолв бирж */
      state.online = true;
      checkAlerts(); /* пороги алертов проверяем на каждом обновлении */
      maybeMigrateAssignments(); /* однократная раскладка по категориям бирж */
      renderAll(); /* весь UI из состояния — ничего не забыть */
      $('#lastUpdate').textContent = 'обновлено ' + new Date().toLocaleTimeString('ru-RU');
      if (state.selected) {
        await refreshChartSilent(); /* свежие свечи без сброса зума */
      }
    } catch (err) {
      state.online = false;
      const isNet = err && (err.name === 'TypeError' || /failed to fetch/i.test(String(err.message)));
      toast(isNet
        ? 'Сервер не запущен — запустите start.cmd (или node server.js)'
        : 'Не удалось обновить котировки: ' + err.message);
    }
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
  const badCount = qs.filter((q) => q.unavailable).length;
  const badge = $('#connBadge');
  if (!state.online) {
    badge.className = 'badge err';
    badge.textContent = 'Нет соединения с сервером';
  } else if (qs.length === 0) {
    badge.className = 'badge';
    badge.textContent = '…';
  } else if (badCount === 0) {
    badge.className = 'badge ok';
    badge.textContent = 'Онлайн · Yahoo + МосБиржа + СПБ';
  } else if (badCount === qs.length) {
    badge.className = 'badge err';
    badge.textContent = 'Источники недоступны';
  } else {
    badge.className = 'badge warn';
    badge.textContent = `Недоступно: ${badCount} из ${qs.length}`;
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
      const symSpan = el('span', 'sug-sym', parts.display);
      const st = sourceTag(parts);
      if (st) symSpan.appendChild(st);
      li.appendChild(symSpan);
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
  /* таймфрейм не сбрасываем — сохраняется при переключении тикеров */
  hover.idx = null;
  const panel = $('#detailPanel');
  panel.hidden = false;
  $('#detailPlaceholder').hidden = true;
  /* на широких экранах график открывается справа от списка */
  $('main').classList.add('with-detail');
  if (!window.matchMedia('(min-width: 1080px)').matches) {
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  hideCut();
  state.drawings = drawingsFor(symbol);
  state.view = null;
  state.priceZoom = 1;
  state.pricePan = 0;
  state.drawPts = [];
  state.measures = [];
  state.measureAnchor = null;
  setDrawTool(null);
  const sp0 = splitSymbol(symbol);
  $('#detailSymbol').textContent = sp0.source ? `${sp0.source}:${sp0.display}` : sp0.display;
  $('#detailName').textContent = '';
  $('#detailPrice').textContent = '…';
  $('#detailChange').textContent = '';
  state.lastChart = null;
  state.lastHeaderPrice = null;
  updateRangeBar();
  loadChart();
}

function closeDetail() {
  state.selected = null;
  state.lastChart = null;
  state.chartGeom = null;
  hover.idx = null;
  $('#detailPanel').hidden = true;
  $('#detailPlaceholder').hidden = false;
  $('main').classList.remove('with-detail');
}

/** Индекс первого бара с меткой времени >= t (бинарный поиск). */
function firstBarAtOrAfter(pts, t) {
  let lo = 0, hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid][0] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo < pts.length ? lo : pts.length - 1;
}

/** Индекс последнего бара с меткой времени <= t (или -1). */
function lastBarAtOrBefore(pts, t) {
  let lo = 0, hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid][0] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Сколько баров комфортно показывать в окне при текущей ширине графика.
 *  ~9.5 px на слот (с учётом 15% воздуха справа шаг между свечами ≈8 px,
 *  тело ≈0.55 слота) — между свечами остаётся видимый зазор ~3 px.
 *  При 5.5 px/бар зазор был меньше 1 px, и свечи сливались в ленту. */
function wantBars() {
  const wrap = $('#chartWrap');
  const width = wrap && wrap.clientWidth ? wrap.clientWidth : 820;
  const plot = Math.max(320, width - 62 - 72);
  return Math.max(40, Math.min(110, Math.round(plot / 9.5)));
}

/**
 * Стартовое окно графика после загрузки.
 *
 * Правила (в порядке приоритета):
 *  1. Смена таймфрейма того же тикера — сохраняем видимый ДИАПАЗОН ДАТ
 *     (как TradingView), если он влезает в читаемое число баров (≤ 1.25×want).
 *     Например, смотря последний месяц на 1Д и переходя на 4Ч, видим тот же
 *     месяц; год на 1Д → на 4Ч это 500 баров, поэтому откатываемся к п.2.
 *  2. 1Ч и 4Ч — последние wantBars() баров (≈70–110 в зависимости от ширины;
 *     год истории остаётся в памяти и доступен колесом мыши / перетаскиванием).
 *  Нарисованные линии окно НЕ расширяют: иначе старая линия «склеивала»
 *  график в сотни баров. Если линии вне окна — внизу подсказка
 *  «↤ линий вне окна: N — показать», по клику окно расширяется до них.
 */
function defaultView(range, chart, prev) {
  const pts = chart && chart.points ? chart.points : [];
  const n = pts.length;
  if (!n) return null;
  const want = wantBars();
  const maxPreserve = Math.round(want * 1.25);
  const intraday = range === '1h' || range === '4h';

  let view = null;

  /* 1) смена таймфрейма — держим тот же диапазон дат, если он помещается */
  if (prev && prev.points && prev.points.length && prev.range && prev.range !== range) {
    const pPts = prev.points;
    let p0 = 0, p1 = pPts.length;
    if (Array.isArray(prev.view)) {
      p0 = Math.max(0, Math.min(prev.view[0], pPts.length - 1));
      p1 = Math.max(p0 + 1, Math.min(prev.view[1], pPts.length));
    }
    const i0 = firstBarAtOrAfter(pts, pPts[p0][0]);
    const i1 = lastBarAtOrBefore(pts, pPts[p1 - 1][0]);
    const count = i1 - i0 + 1;
    if (count >= 10 && count <= maxPreserve) view = [i0, i1 + 1];
  }

  /* 2) «близкий» старт для внутридневных ТФ */
  if (!view && intraday && n > want) view = [n - want, n];

  return view;
}

async function loadChart() {
  if (!state.selected) return;
  const symbol = state.selected;
  const range = state.range;
  /* новая загрузка отменяет незавершённую догрузку старой истории */
  state.historySeq++;
  state.historyLoading = false;
  state.historyExhausted = false;
  state.historyDesired = null;
  state.pricePan = 0;
  /* снимок прошлого графика до await: для сохранения диапазона дат при смене ТФ */
  const prevSnap = (state.lastChart && state.lastChart.points && state.lastChart.points.length)
    ? { points: state.lastChart.points, range: state.lastChart.range, view: state.view }
    : null;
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
    /* источник отдал дневную историю вместо интрадей — переключаем панель */
    if (r.fallbackRange && state.range !== r.fallbackRange && r.points && r.points.length) {
      const prev = RANGES.find((x) => x.key === r.range);
      state.range = r.fallbackRange;
      saveLS(LS_RANGE, state.range);
      updateRangeBar();
      toast(`Для ${splitSymbol(state.selected).display} нет свечей ${prev ? prev.label : r.range} — открыт дневной график`);
    }
    state.lastChart = r;
    state.view = defaultView(state.range, r, prevSnap);
    state.drawPts = [];
    state.drawCursor = null;
    if (r.resolved && r.resolved !== symbol) state.drawings = drawingsFor(state.selected);
    hover.idx = null;
    status.hidden = true;
    renderChart();
    renderDetailHeader(r);
    if (state.cutOpen) showCut(); /* пересчёт разреза под новый таймфрейм */
  } catch (err) {
    const isNet = err && (err.name === 'TypeError' || /failed to fetch/i.test(String(err.message)));
    status.textContent = isNet
      ? 'Сервер не запущен — запустите start.cmd (или node server.js в папке проекта)'
      : 'График недоступен: ' + err.message;
    status.hidden = false;
  }
}

/**
 * Догрузка более старой истории того же тикера/таймфрейма (общий механизм для
 * всех ТФ: колесо за пределы загруженного просит /api/chart?...&before=<ts>).
 * Новые старые свечи добавляются в начало state.lastChart.points, окно
 * сдвигается на число добавленных баров, чтобы текущий вид не «прыгал».
 */
async function loadOlderHistory(desiredCount) {
  if (state.historyLoading || state.historyExhausted) return;
  if (!state.selected || !state.lastChart || !Array.isArray(state.lastChart.points)) return;
  const chart = state.lastChart;
  const full = chart.points;
  if (!full.length) return;
  const symbol = state.selected;
  const range = state.range;
  const beforeTs = full[0][0];
  const token = state.historySeq;
  state.historyLoading = true;
  if (desiredCount != null) state.historyDesired = desiredCount;
  const status = $('#chartStatus');
  if (status) { status.textContent = 'Загрузка истории…'; status.hidden = false; }
  try {
    const r = await fetchJSON(`/api/chart/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}&before=${beforeTs}`);
    if (token !== state.historySeq || state.selected !== symbol || state.range !== range) return;
    const cur = state.lastChart;
    if (!cur || !Array.isArray(cur.points) || !cur.points.length) return;
    const existing = cur.points;
    const existingFirst = existing[0][0];
    const seen = new Set(existing.map((p) => p[0]));
    const older = ((r && r.points) || []).filter((p) => p && p[0] < existingFirst && !seen.has(p[0]));
    if (!older.length) {
      state.historyExhausted = true;
      state.historyDesired = null;
      return;
    }
    const prepended = older.length;
    cur.points = older.concat(existing);
    const desired = state.historyDesired;
    if (desired != null) {
      const count = Math.max(15, Math.min(cur.points.length, desired));
      state.view = count >= cur.points.length ? null : [cur.points.length - count, cur.points.length];
      state.historyDesired = null;
    } else if (Array.isArray(state.view)) {
      state.view = [state.view[0] + prepended, state.view[1] + prepended];
    }
    hover.idx = null;
    renderChart();
  } catch (err) {
    /* старше истории нет или источник не отдал — не повторяем запрос на каждый тик колеса */
    if (token === state.historySeq) {
      state.historyExhausted = true;
      state.historyDesired = null;
    }
  } finally {
    if (token === state.historySeq) {
      state.historyLoading = false;
      if (status) status.hidden = true;
    }
  }
}

/**
 * Кружок с логотипом тикера. Пока картинка не загрузилась (или её нет —
 * например, у российских бумаг и фьючерсов), показываем монограмму из букв
 * с детерминированным цветом: список остаётся ровным и читаемым.
 */
function logoInitials(sym) {
  const base = String(sym).replace(/^(MOEX|SPB):/, '').replace(/[=^]/g, '');
  const letters = base.replace(/[^0-9A-Za-zА-Яа-яЁё]/g, '');
  return (letters.slice(0, 2) || base.slice(0, 2) || '?').toUpperCase();
}

function logoColor(sym) {
  let h = 0;
  for (const ch of String(sym)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 45% 30%)`;
}

function logoChip(symbol, extraClass) {
  const box = el('span', 'logo' + (extraClass ? ' ' + extraClass : ''));
  box.textContent = logoInitials(symbol);
  const custom = state.logoColors ? state.logoColors[symbol] : null;
  box.style.background = custom || logoColor(symbol);
  if (custom) box.classList.add('custom');
  box.title = 'Клик — выбрать цвет значка';
  box.addEventListener('click', (e) => {
    e.stopPropagation(); /* не открывать карточку тикера */
    e.preventDefault();
    openLogoPalette(symbol, box);
  });
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.loading = 'lazy';
  img.addEventListener('load', () => box.classList.add('has-img'));
  img.addEventListener('error', () => img.remove());
  img.src = '/api/logo/' + encodeURIComponent(symbol);
  box.appendChild(img);
  return box;
}

/* ---------- Палитра цвета значка тикера ---------- */

let logoPaletteEl = null;

function closeLogoPalette() {
  if (logoPaletteEl) { logoPaletteEl.remove(); logoPaletteEl = null; }
}

function setLogoColor(symbol, color) {
  if (!state.logoColors) state.logoColors = {};
  if (color) state.logoColors[symbol] = color;
  else delete state.logoColors[symbol];
  saveLS(LS_LOGO_COLORS, state.logoColors);
  closeLogoPalette();
  renderWatchlist();
  renderDetailHeader(state.lastChart || {});
}

function openLogoPalette(symbol, anchor) {
  if (logoPaletteEl && logoPaletteEl.dataset.symbol === symbol) { closeLogoPalette(); return; }
  closeLogoPalette();
  const pal = el('div', 'logo-palette');
  pal.dataset.symbol = symbol;
  const current = state.logoColors ? state.logoColors[symbol] : null;

  for (const c of LOGO_PALETTE) {
    const sw = el('button', 'logo-swatch' + (current === c ? ' active' : ''));
    sw.style.background = c;
    sw.title = c;
    sw.addEventListener('click', (e) => { e.stopPropagation(); setLogoColor(symbol, c); });
    pal.appendChild(sw);
  }
  const reset = el('button', 'logo-swatch logo-swatch-reset', '×');
  reset.title = 'Сбросить цвет (вернуть автоматический)';
  reset.addEventListener('click', (e) => { e.stopPropagation(); setLogoColor(symbol, null); });
  pal.appendChild(reset);

  /* произвольный цвет: системный пикер, чтобы не ограничивать 24 оттенками */
  const customWrap = el('label', 'logo-swatch logo-swatch-custom');
  customWrap.title = 'Свой цвет…';
  const customInput = document.createElement('input');
  customInput.type = 'color';
  customInput.value = /^#[0-9a-f]{6}$/i.test(current || '') ? current : '#2dd4bf';
  customInput.addEventListener('click', (e) => e.stopPropagation());
  customInput.addEventListener('change', () => { setLogoColor(symbol, customInput.value); });
  customWrap.appendChild(customInput);
  pal.appendChild(customWrap);

  document.body.appendChild(pal);
  const r = anchor.getBoundingClientRect();
  const pw = pal.offsetWidth || 180;
  const ph = pal.offsetHeight || 80;
  const left = Math.max(6, Math.min(r.left, window.innerWidth - pw - 6));
  const top = (r.bottom + ph + 8 < window.innerHeight) ? r.bottom + 6 : Math.max(6, r.top - ph - 6);
  pal.style.left = left + 'px';
  pal.style.top = top + 'px';
  logoPaletteEl = pal;
}

function renderDetailHeader(r) {
  r = r || {}; /* шапку можно обновлять и без загруженного графика */
  const q = state.quotes.get(state.selected);
  /* цена и изменение строго из одного источника: если есть котировка —
     только её поля; данные графика (prevClose другого рынка) не подмешиваем,
     иначе получались «изменения» вроде 177$ − 326$ = −46% */
  const haveQuote = !!(q && q.price != null);
  const price = haveQuote ? q.price : r.price;
  const currency = (q && q.currency !== undefined) ? q.currency : r.currency;
  const symEl = $('#detailSymbol');
  const sp = splitSymbol(state.selected);
  /* префикс биржи показываем и в заголовке: SPB:AAPL и AAPL — разные строки */
  symEl.textContent = sp.source ? `${sp.source}:${sp.display}` : sp.display;
  if (state.headerLogoFor !== state.selected) {
    state.headerLogoFor = state.selected;
    /* контейнер ищем от стабильного родителя .detail-title: если искать
       от symEl.parentElement, после первого же обёртывания это окажется
       сама строка с логотипом — и логотипы начнут гнездиться друг в друге */
    const title = document.querySelector('.detail-title') || symEl.parentElement;
    let row = title.querySelector('.detail-sym-row');
    if (!row) {
      row = el('div', 'detail-sym-row');
      title.insertBefore(row, symEl);
      row.appendChild(symEl);
    }
    row.querySelectorAll('.logo').forEach((n) => n.remove());
    row.insertBefore(logoChip(state.selected, 'logo-lg'), symEl);
  }

  let name;
  if (q && q.unavailable) {
    name = 'Источник временно недоступен';
  } else {
    name = (q && q.name) || r.name || '';
    const exchange = (q && q.exchange) || r.exchange || '';
    if (exchange) name += ' · ' + exchange;
  }
  $('#detailName').textContent = name;

  const priceEl = $('#detailPrice');
  const newText = priceFmt(price, currency);
  const prevPrice = state.lastHeaderPrice;
  if (priceEl.textContent !== newText) {
    priceEl.textContent = newText;
    /* заметная вспышка при изменении цены */
    if (prevPrice != null && price != null && price !== prevPrice) {
      priceEl.classList.remove('flash-up', 'flash-down');
      void priceEl.offsetWidth; /* перезапуск анимации */
      priceEl.classList.add(price > prevPrice ? 'flash-up' : 'flash-down');
    }
  }
  if (price != null) state.lastHeaderPrice = price;

  let change = null, pct = null;
  if (haveQuote) {
    if (q.change != null) {
      change = q.change;
      pct = q.changePercent;
    }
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

/* ---------- Авторазрез: сводка индикаторов по текущему графику ---------- */

/**
 * Считает тренд-сигналы по свечам. Голоса:
 * цена vs EMA 20/50/100/200, цена vs SMA 20, MACD vs сигнальная,
 * направление гистограммы MACD, положение EMA50 относительно EMA200.
 * Сигналы, для которых не хватило баров (например, EMA 200 на 10-минутках),
 * исключаются из голосования, а не считаются «против» — иначе на короткой
 * истории вердикт был бы ложно медвежьим.
 */
function analyzeSeries(points, interval) {
  const closes = points.map((p) => p[1]);
  const n = closes.length;
  if (n < 30) return null;
  const i = n - 1;
  const last = closes[i];

  const fv = (v) => (v == null ? '—' : numFull(v));
  const side = (v) => (v == null ? '—' : (v ? 'выше' : 'ниже'));
  const clsOf = (v) => (v == null ? '' : (v ? 'up' : 'down'));

  const rsi = calcRSI(closes, 14);
  const ema20 = calcEMA(closes, 20);
  const ema50 = calcEMA(closes, 50);
  const ema100 = calcEMA(closes, 100);
  const ema200 = calcEMA(closes, 200);
  const sma20S = calcSMA(closes, 20);
  const sma200S = calcSMA(closes, 200);
  const m = calcMACD(closes);

  const rsiV = rsi[i];
  const above = (series) => (series[i] == null ? null : last >= series[i]);
  const above20 = above(ema20);
  const above50 = above(ema50);
  const above100 = above(ema100);
  const above200 = above(ema200);
  const aboveSma20 = above(sma20S);
  const aboveSma200 = above(sma200S);
  const macdBull = m.macd[i] != null && m.signal[i] != null ? m.macd[i] >= m.signal[i] : null;
  const histRising = m.hist[i] != null && m.hist[i - 1] != null ? m.hist[i] > m.hist[i - 1] : null;

  /* золотой / мёртвый крест: где EMA50 пересекла EMA200 и когда это было */
  function crossState() {
    if (ema50[i] == null || ema200[i] == null) return null;
    for (let k = i; k > Math.max(0, i - 60); k--) {
      if (ema50[k - 1] == null || ema200[k - 1] == null) break;
      const now = ema50[k] >= ema200[k];
      const before = ema50[k - 1] >= ema200[k - 1];
      if (now !== before) return { bull: now, ago: i - k };
    }
    return { bull: ema50[i] >= ema200[i], ago: null };
  }
  const cross = crossState();

  /* голосование: только доступные сигналы */
  const votes = [above20, above50, above100, above200, aboveSma20,
    macdBull, histRising, cross ? cross.bull : null].filter((v) => v != null);
  const total = votes.length;
  const bulls = votes.filter(Boolean).length;

  let min = Infinity, max = -Infinity;
  for (const p of points) {
    const c = p[1];
    if (c < min) min = c;
    if (c > max) max = c;
    if (p.length > 5 && p[4] != null && p[5] != null) {
      if (p[4] > max) max = p[4];
      if (p[5] < min) min = p[5];
    }
  }
  const pos = max > min ? ((last - min) / (max - min)) * 100 : 50;

  /* годовая волатильность */
  let annVol = null;
  const rets = [];
  for (let k = 1; k < n; k++) {
    if (closes[k - 1] > 0) rets.push(closes[k] / closes[k - 1] - 1);
  }
  if (rets.length >= 10) {
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
    const minutes = ({ '5m': 5, '10m': 10, '15m': 15, '30m': 30, '60m': 60, '1h': 60, '4h': 240 })[interval] || null;
    const perYear = ({ '1d': 252, '1wk': 52, '1mo': 12 })[interval] || (minutes ? 252 * (390 / minutes) : 252);
    annVol = Math.sqrt(variance) * Math.sqrt(perYear) * 100;
  }

  let rsiText = '—', rsiCls = '';
  if (rsiV != null) {
    if (rsiV >= 70) { rsiText = rsiV.toFixed(1) + ' · перекуплен'; rsiCls = 'down'; }
    else if (rsiV <= 30) { rsiText = rsiV.toFixed(1) + ' · перепродан'; rsiCls = 'up'; }
    else rsiText = rsiV.toFixed(1) + ' · нейтрально';
  }

  const crossText = cross == null
    ? '—'
    : (cross.bull ? 'золотой' : 'мёртвый')
      + (cross.ago != null ? ` крест · ${cross.ago} бар. назад` : ` крест · ${numFull(Math.abs(ema50[i] - ema200[i]))}`);

  /* средняя, для которой не хватило истории, показывается одним прочерком */
  const maRow = (label, series, aboveV) => [
    label,
    series[i] == null ? '—' : `${fv(series[i])} · ${side(aboveV)}`,
    clsOf(aboveV),
  ];

  const rows = [
    ['RSI(14)', rsiText, rsiCls],
    maRow('Цена vs EMA20', ema20, above20),
    maRow('Цена vs EMA50', ema50, above50),
    maRow('Цена vs EMA100', ema100, above100),
    maRow('Цена vs EMA200', ema200, above200),
    maRow('SMA20', sma20S, aboveSma20),
    maRow('SMA200', sma200S, aboveSma200),
    ['EMA50 / EMA200', crossText, cross == null ? '' : (cross.bull ? 'up' : 'down')],
    ['MACD / сиг.', `${fv(m.macd[i])} / ${fv(m.signal[i])} · ${macdBull == null ? '—' : (macdBull ? 'бычье' : 'медвежье')}`, clsOf(macdBull)],
    ['Гист. MACD', m.hist[i] == null ? '—' : (histRising ? 'растёт' : 'падает'), clsOf(histRising)],
    ['Волатильность', annVol != null ? '≈ ' + numFull(annVol) + ' % год.' : '—', ''],
    ['Диапазон периода', `${numShort(min)} … ${numShort(max)} · ${Math.round(pos)} %`, pos >= 50 ? 'up' : 'down'],
  ];

  /* пороги — доля голосов, а не абсолютное число: набор сигналов зависит
     от того, сколько истории отдал источник */
  const ratio = total ? bulls / total : 0.5;
  let verdict, vCls;
  if (ratio >= 0.85) { verdict = 'Сильный бычий тренд'; vCls = 'up'; }
  else if (ratio >= 0.65) { verdict = 'Бычий уклон'; vCls = 'up'; }
  else if (ratio > 0.35) { verdict = 'Смешанный / боковик'; vCls = 'neutral'; }
  else if (ratio > 0.15) { verdict = 'Медвежий уклон'; vCls = 'down'; }
  else { verdict = 'Сильный медвежий тренд'; vCls = 'down'; }

  let note = '';
  if (rsiV != null && rsiV <= 30) note = 'перепроданность — возможен технический отскок';
  else if (rsiV != null && rsiV >= 70) note = 'перекупленность — риск отката';
  if (ema200[i] == null) {
    const warn = 'мало истории для EMA 200 — длинные средние не участвуют в голосовании';
    note = note ? `${note}; ${warn}` : warn;
  }

  return { rows, bulls, total, verdict, vCls, note };
}

function renderCutPart(a, verdictSel, rowsSel) {
  const v = $(verdictSel);
  v.textContent = '';
  v.appendChild(el('span', 'muted', 'Тренд:'));
  v.appendChild(el('span', 'pill ' + (a.vCls || 'neutral'), a.verdict));
  v.appendChild(el('span', 'cut-votes', `сигналы: ${a.bulls} за рост · ${a.total - a.bulls} против`));
  if (a.note) v.appendChild(el('span', 'cut-note', '· ' + a.note));

  const box = $(rowsSel);
  box.textContent = '';
  for (const [k, val, cls] of a.rows) {
    const d = el('div', 'meta-item' + (cls ? ' ' + cls : ''));
    d.appendChild(el('span', 'meta-k', k));
    d.appendChild(el('span', 'meta-v', val));
    box.appendChild(d);
  }
}

let cutSeq = 0;

/** Перерисовать график после изменения вёрстки (открыли/закрыли «Разрез»:
 *  высота графика в колонке меняется, канвас должен подстроиться). */
function rerenderChartSoon() {
  if (!state.selected || !state.lastChart) return;
  requestAnimationFrame(() => renderChart());
}

function showCut() {
  const r = state.lastChart;
  const tf = (RANGES.find((x) => x.key === state.range) || {}).label || state.range;
  state.cutOpen = true;
  $('#cutBtn').classList.add('active');
  $('#cutBlock').hidden = false;
  $('#cutTitle').textContent = `⚡ Разрез — ${tf}`;
  rerenderChartSoon();

  /* данных не хватает: показываем это явно, а не оставляем на экране
     цифры с предыдущего таймфрейма */
  const a = (r && r.points) ? analyzeSeries(r.points, r.interval) : null;
  if (!a) {
    const n = (r && r.points) ? r.points.length : 0;
    const v = $('#cutVerdict');
    v.textContent = '';
    v.appendChild(el('span', 'muted', `мало свечей (${n}) для разреза — выберите старший таймфрейм`));
    $('#cutRows').textContent = '';
    $('#cutDaily').hidden = true;
    return;
  }
  renderCutPart(a, '#cutVerdict', '#cutRows');
  if (state.range === '1y') {
    $('#cutDaily').hidden = true;
  } else {
    loadDailyCut();
  }
}

function hideCut() {
  state.cutOpen = false;
  cutSeq++;
  $('#cutBlock').hidden = true;
  $('#cutBtn').classList.remove('active');
  rerenderChartSoon();
}

async function loadDailyCut() {
  const symbol = state.selected;
  if (!symbol) return;
  const seq = ++cutSeq;
  const daily = $('#cutDaily');
  daily.hidden = false;
  const verdictBox = $('#cutDailyVerdict');
  const rowsBox = $('#cutDailyRows');
  verdictBox.textContent = 'Считаю дневные свечи…';
  verdictBox.className = 'cut-verdict';
  rowsBox.textContent = '';
  try {
    const r = await fetchJSON(`/api/chart/${encodeURIComponent(symbol)}?range=1y`);
    if (seq !== cutSeq || !state.cutOpen || state.selected !== symbol) return;
    const a = analyzeSeries(r.points, r.interval);
    if (!a) { verdictBox.textContent = 'Мало дневных данных'; return; }
    renderCutPart(a, '#cutDailyVerdict', '#cutDailyRows');
  } catch (err) {
    if (seq !== cutSeq) return;
    verdictBox.textContent = 'Дневные недоступны: ' + err.message;
  }
}

/* ---------- Отрисовка графика с индикаторами ---------- */

function upColor(r) {
  const pts = r.points;
  return pts[pts.length - 1][1] >= pts[0][1] ? '#22c55e' : '#ef4444';
}

/** Год для подписи: показываем, только если свеча не из текущего года. */
function yearSuffix(d) {
  return d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : '';
}

function fmtTick(ts) {
  const d = new Date(ts);
  const ys = yearSuffix(d);
  if (state.range === '1d') {
    const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    return ys ? d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' }) + ys + ' ' + time : time;
  }
  if (state.range === '4h' || state.range === '1h') {
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' }) + ys
      + ' ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }
  if (state.range === '5y') return d.toLocaleDateString('ru-RU', { month: 'short' }) + ' ' + d.getFullYear();
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' }) + ys;
}

function fmtFullTick(ts) {
  const d = new Date(ts);
  const ys = yearSuffix(d);
  const showYear = !!ys || state.range === '5y';
  const date = d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'long' })
    + (showYear ? ` ${d.getFullYear()}` : '');
  if (state.range === '1d' || state.range === '1h' || state.range === '4h') {
    return `${date}, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
  }
  return date;
}

/** Высота .chart-wrap, если её задаёт flex-раскладка (десктопная правая
 *  колонка тянется до низа экрана); 0 — раскладка фиксированная (узкий экран). */
function chartWrapFlexHeight() {
  const wrap = $('#chartWrap');
  if (!wrap) return 0;
  const grow = getComputedStyle(wrap).flexGrow;
  if (!grow || grow === '0') return 0;
  return wrap.clientHeight || 0;
}

function baseChartHeight(paneSum) {
  const avail = chartWrapFlexHeight();
  if (avail > 0) return Math.max(180, Math.round(avail - (paneSum || 0)));
  return Math.round(Math.min(Math.max(window.innerHeight * 0.40, 240), 400));
}

/** Рамка и подпись нижней панели. */
function paneFrame(ctx, W, pad, top, label) {
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.l, top);
  ctx.lineTo(W - pad.r, top);
  ctx.stroke();
  ctx.font = '9px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#7c8aa0';
  ctx.fillText(label, pad.l + 4, top + 2);
}

/** Линия по серии (null — разрыв). */
function seriesLine(ctx, series, pts, X, Y, color, width) {
  ctx.beginPath();
  let started = false;
  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    if (v == null) { started = false; continue; }
    const x = X(pts[i][0]);
    const y = Y(v);
    if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/* ---------- Рисование: линии и уровни (сохраняются по тикеру) ---------- */

function drawingsFor(symbol) {
  const all = loadLS(LS_DRAWINGS, {});
  return (all && typeof all === 'object' && all[symbol]) || { lines: [], levels: [] };
}

function saveDrawings() {
  if (!state.selected || !state.drawings) return;
  const all = loadLS(LS_DRAWINGS, {});
  all[state.selected] = state.drawings;
  saveLS(LS_DRAWINGS, all);
}

function setDrawTool(tool) {
  /* начали рисовать при скрытых рисунках — показываем их обратно,
     иначе новый объект было бы не видно */
  if (tool && state.drawingsHidden) {
    state.drawingsHidden = false;
    saveLS(LS_DRAWINGS_HIDDEN, false);
    updateIndicatorBar();
  }
  state.drawTool = tool || null;
  state.drawPts = [];
  state.drawCursor = null;
  state.measureAnchor = null;
  $$('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  if (state.lastChart) renderChart();
}

function toggleDrawingsHidden() {
  state.drawingsHidden = !state.drawingsHidden;
  saveLS(LS_DRAWINGS_HIDDEN, state.drawingsHidden);
  if (state.drawingsHidden) {
    state.drawTool = null;
    state.drawPts = [];
    state.drawCursor = null;
    state.measureAnchor = null;
    $$('.tool-btn').forEach((b) => b.classList.remove('active'));
  }
  updateIndicatorBar();
  if (state.lastChart) renderChart();
}

/** Удалить рисунок/уровень/линейку под точкой (px, py) — клавиша Delete. */
function deleteDrawingAt(px, py) {
  const g = state.chartGeom;
  if (!g || !state.drawings || state.drawingsHidden) return false;
  const mHit = hitAnyMeasure(g, state.measures, px, py);
  if (mHit) {
    state.measures = state.measures.filter((m) => m !== mHit.measure);
    state.measureAnchor = null;
    state.suppressDrawClick = false;
    renderChart();
    return true;
  }
  let best = null, bestD = 9;
  state.drawings.levels.forEach((lv, i) => {
    const d = Math.abs(g.Yp(lv.p) - py);
    if (py >= g.priceTop && py <= g.priceTop + g.priceH && d < bestD) {
      bestD = d;
      best = { kind: 'levels', i };
    }
  });
  state.drawings.lines.forEach((L, i) => {
    const d = distToLine(g, L, px, py);
    if (d < bestD) { bestD = d; best = { kind: 'lines', i }; }
  });
  if (!best) return false;
  state.drawings[best.kind].splice(best.i, 1);
  saveDrawings();
  renderChart();
  return true;
}

/** Пиксели -> (время, цена) по геометрии графика. */
function geomToData(g, px, py) {
  const x = Math.min(Math.max(px, g.pad.l), g.pad.l + g.iw);
  const t = g.invX(x);
  const y = Math.min(Math.max(py, g.priceTop), g.priceTop + g.priceH);
  const p = g.max - ((y - g.priceTop) / g.priceH) * (g.max - g.min);
  return { t, p };
}

/** Какая ось под курсором: 'price' (слева, где цены), 'time' (снизу) или null. */
function axisHit(g, px, py) {
  if (!g) return null;
  if (px <= g.pad.l + 2 && py >= g.priceTop && py <= g.priceTop + g.priceH) return 'price';
  if (py >= g.H - g.pad.b - 2 && px >= g.pad.l && px <= g.W - g.pad.r) return 'time';
  return null;
}

/** Линии вне видимого окна (но в пределах загруженных данных): счётчик и
 *  индекс самой ранней из них — чтобы предложить кнопкой расширить окно. */
function offViewInfo(pts, full) {
  if (state.drawingsHidden) return { count: 0, earliest: null };
  const lines = (state.drawings && state.drawings.lines) || [];
  if (!lines.length || !pts.length || !full.length) return { count: 0, earliest: null };
  const visA = pts[0][0];
  const visB = pts[pts.length - 1][0];
  const dataA = full[0][0];
  const dataB = full[full.length - 1][0];
  let count = 0;
  let earliest = null;
  for (const L of lines) {
    const lo = Math.min(L.t1, L.t2);
    const hi = Math.max(L.t1, L.t2);
    if (hi >= visA && lo <= visB) continue;      /* видимая часть есть */
    if (hi < dataA || lo > dataB) continue;      /* вне загруженных данных */
    count++;
    const idx = firstBarAtOrAfter(full, Math.max(lo, dataA));
    if (earliest == null || idx < earliest) earliest = idx;
  }
  return { count, earliest };
}

/** Показать/спрятать подсказку «линий вне окна» под графиком. */
function updateOffViewHint(pts, full) {
  const hint = $('#offViewHint');
  if (!hint) return;
  const info = offViewInfo(pts, full);
  state.offViewLines = info;
  if (info.count > 0) {
    hint.hidden = false;
    hint.textContent = `↤ линий вне окна: ${info.count} — показать`;
  } else {
    hint.hidden = true;
  }
}

/** Клик по подсказке: расширить окно просмотра до самой ранней линии. */
function expandViewToDrawings() {
  if (state.drawingsHidden || !state.lastChart || !state.lastChart.points) return;
  const full = state.lastChart.points;
  const lines = (state.drawings && state.drawings.lines) || [];
  if (!lines.length) return;
  const dataA = full[0][0];
  const dataB = full[full.length - 1][0];
  let earliest = null;
  for (const L of lines) {
    for (const t of [L.t1, L.t2]) {
      const tt = Math.max(dataA, Math.min(dataB, t));
      const idx = firstBarAtOrAfter(full, tt);
      if (earliest == null || idx < earliest) earliest = idx;
    }
  }
  if (earliest == null) return;
  const end = Array.isArray(state.view) ? state.view[1] : full.length;
  state.view = [Math.max(0, Math.min(earliest - 3, end - 15)), end];
  hover.idx = null;
  renderChart();
}

function renderChart() {
  const r = state.lastChart;
  const wrap = $('#chartWrap');
  const canvas = $('#detailChart');

  /* нет данных */
  if (!r || !r.points || r.points.length < 2) {
    const H0 = baseChartHeight(0);
    wrap.style.height = chartWrapFlexHeight() ? '' : H0 + 'px';
    const W = Math.max(320, wrap.clientWidth);
    const ctx = setupCanvas(canvas, W, H0);
    ctx.clearRect(0, 0, W, H0);
    ctx.fillStyle = '#64748b';
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Нет данных за выбранный период', W / 2, H0 / 2);
    state.chartGeom = null;
    hideTooltip();
    const oh = $('#offViewHint');
    if (oh) oh.hidden = true;
    return;
  }

  /* окно просмотра (зум/сдвиг) по полному массиву свечей;
     индикаторы считаются по всем свечам, отрисовка — по окну */
  const full = r.points;
  /* живая цена: подтягиваем последнюю точку к текущей котировке, чтобы
     шапка, красный пунктир и последняя свеча всегда совпадали (все тикеры/ТФ) */
  const liveQ = state.quotes && (state.quotes.get(state.selected) || state.quotes.get(r.symbol));
  if (liveQ && liveQ.price != null && !liveQ.notFound && !liveQ.unavailable && full.length) {
    const lastPt = full[full.length - 1];
    if (lastPt[1] !== liveQ.price) {
      lastPt[1] = liveQ.price;
      if (lastPt[4] != null && liveQ.price > lastPt[4]) lastPt[4] = liveQ.price;
      if (lastPt[5] != null && liveQ.price < lastPt[5]) lastPt[5] = liveQ.price;
    }
  }
  let i0 = 0, i1 = full.length;
  if (state.view) {
    i0 = Math.max(0, Math.min(state.view[0], Math.max(0, full.length - 15)));
    i1 = Math.min(full.length, Math.max(i0 + 15, state.view[1]));
  }
  const pts = full.slice(i0, i1);
  updateOffViewHint(pts, full);
  const closesFull = full.map((p) => p[1]);
  const vols = pts.map((p) => (p.length > 2 ? p[2] : null));
  const closes = pts.map((p) => p[1]);
  const ind = state.indicators;

  /* FBMA включает собственный набор средних и заменяет обычные EMA/SMA;
     в режиме «скрыть рисунки» средние не считаем и не рисуем — вернутся при показе */
  const overlaysHidden = !!state.drawingsHidden;
  const fbmaActive = !!ind.fbma;
  const fbmaOn = fbmaActive && !overlaysHidden;
  const emaOn = !!ind.ema && !fbmaActive && !overlaysHidden;
  const smaOn = !!ind.sma && !fbmaActive && !overlaysHidden;

  /* индикаторы: полный расчёт, срез под окно */
  const ema20F = emaOn ? calcEMA(closesFull, 20) : null;
  const ema50F = emaOn ? calcEMA(closesFull, 50) : null;
  const ema100F = emaOn ? calcEMA(closesFull, 100) : null;
  const ema200F = emaOn ? calcEMA(closesFull, 200) : null;
  const sma200F = smaOn ? calcSMA(closesFull, 200) : null;
  const fbEmaF = fbmaOn ? FBMA.ema.map((p) => calcEMA(closesFull, p)) : null;
  const fbSmaF = fbmaOn ? calcSMA(closesFull, FBMA.sma) : null;
  const atrF = fbmaOn ? calcATR(full, FBMA.atr) : null;
  const rsiF = ind.rsi ? calcRSI(closesFull, 14) : null;
  const macdF = ind.macd ? calcMACD(closesFull, 12, 26, 9) : null;
  const cut = (arr) => (arr ? arr.slice(i0, i1) : null);
  const ema20 = cut(ema20F);
  const ema50 = cut(ema50F);
  const ema100 = cut(ema100F);
  const ema200 = cut(ema200F);
  const sma200 = cut(sma200F);
  const fbEmas = fbEmaF ? fbEmaF.map(cut) : null;
  const fbSma = cut(fbSmaF);
  const rsi = cut(rsiF);
  /* дивергенции цены и RSI: цена идёт дальше, импульс — нет.
     Считаются по видимому окну, показываем не больше трёх последних. */
  const divergences = (!overlaysHidden && rsi && pts.length > 20)
    ? findDivergences(pts, rsi, { pivot: 3, minDiff: 2, maxScan: 220 }).slice(-3)
    : [];
  const macd = macdF
    ? { macd: macdF.macd.slice(i0, i1), signal: macdF.signal.slice(i0, i1), hist: macdF.hist.slice(i0, i1) }
    : null;
  const showVol = ind.volume && vols.some((v) => v != null && v > 0);

  /* раскладка панелей */
  const pad = { l: 62, r: 72, t: 16, b: 26 };
  const gap = 10;
  const paneDefs = [];
  if (showVol) paneDefs.push({ id: 'vol', h: 62 });
  if (rsi) paneDefs.push({ id: 'rsi', h: 130 });
  if (macd) paneDefs.push({ id: 'macd', h: 82 });
  const paneSum = paneDefs.reduce((a, p) => a + p.h + gap, 0);
  /* в десктопной раскладке график занимает всю высоту правой колонки
     (высоту меряем у flex-контейнера до отрисовки), в узкой — прежний clamp */
  const base = baseChartHeight(paneSum);
  const H = base + paneSum;
  wrap.style.height = chartWrapFlexHeight() ? '' : H + 'px';
  const W = Math.max(320, wrap.clientWidth);
  const ctx = setupCanvas(canvas, W, H);
  ctx.clearRect(0, 0, W, H);

  const iw = W - pad.l - pad.r;
  /* ось с равномерным шагом свечей (без дыр и слипания), время — для линий/ховера */
  const axis = buildTimeAxis(full.map((p) => p[0]), i0, i1, pad, iw);
  const X = axis.X;
  const invX = axis.invX;
  const t0 = axis.t0;
  const tLast = axis.tLast;

  /* ---------- панель цены ---------- */
  const priceTop = pad.t;
  const priceH = base - pad.t - pad.b;
  /* горизонтальный профиль объёма по видимому окну (VPVR): как в TradingView —
     тонкие серо-синие полосы с шагом ~3.6px, поэтому число строк зависит от
     высоты панели цены; вместе с «скрыть рисунки» прячем наложения, как EMA */
  const vprofileRows = Math.max(48, Math.min(180, Math.round(priceH / 3.6)));
  const vprofile = !!ind.vprofile && !overlaysHidden
    ? calcVolumeProfile(pts, { rows: vprofileRows, valueArea: 0.7 })
    : null;
  let min = Infinity, max = -Infinity;
  for (const p of pts) {
    const c = p[1];
    if (c < min) min = c;
    if (c > max) max = c;
    if (p.length > 5 && p[4] != null && p[5] != null) {
      if (p[4] > max) max = p[4];
      if (p[5] < min) min = p[5];
    }
  }
  const maLines = [];
  if (ema20) maLines.push({ s: ema20, color: '#f59e0b', label: 'EMA 20' });
  if (ema50) maLines.push({ s: ema50, color: '#a78bfa', label: 'EMA 50' });
  if (ema100) maLines.push({ s: ema100, color: '#38bdf8', label: 'EMA 100' });
  if (ema200) maLines.push({ s: ema200, color: '#fb7185', label: 'EMA 200' });
  if (sma200) maLines.push({ s: sma200, color: '#e2e8f0', label: 'SMA 200', dash: [5, 4] });
  if (fbEmas) {
    fbEmas.forEach((s, i) => maLines.push({
      s,
      color: FBMA.colors[i % FBMA.colors.length],
      label: `EMA ${FBMA.ema[i]}`,
    }));
  }
  if (fbSma) maLines.push({ s: fbSma, color: FBMA.smaColor, label: `SMA ${FBMA.sma}`, dash: [6, 4] });
  /* в окне может не оказаться данных (например, EMA 200 при <200 барах) —
     такую линию не рисуем и не подписываем, чтобы не врать легендой */
  const drawnMa = maLines.filter((l) => l.s && l.s.some((v) => v != null));
  for (const l of drawnMa) {
    for (const v of l.s) if (v != null) { if (v < min) min = v; if (v > max) max = v; }
  }
  /* нарисованные линии и уровни участвуют в шкале цены: иначе объект,
     нарисованный на другом таймфрейме, оказывается за пределами видимого
     диапазона цен и молча обрезается клипом */
  if (!state.drawingsHidden) {
    const DR0 = state.drawings || { lines: [], levels: [] };
    const visFrom = pts[0][0];
    const visTo = pts[pts.length - 1][0];
    for (const L of DR0.lines) {
      const lo = Math.min(L.t1, L.t2);
      const hi = Math.max(L.t1, L.t2);
      if (hi < visFrom || lo > visTo) continue; /* отрезок вне окна — его не видно */
      if (L.t2 === L.t1) {
        if (L.p1 < min) min = L.p1;
        if (L.p1 > max) max = L.p1;
        continue;
      }
      const priceAt = (t) => L.p1 + (L.p2 - L.p1) * ((t - L.t1) / (L.t2 - L.t1));
      for (const t of [Math.max(lo, visFrom), Math.min(hi, visTo)]) {
        const v = priceAt(t);
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    for (const lv of DR0.levels) {
      if (lv.p < min) min = lv.p;
      if (lv.p > max) max = lv.p;
    }
  }
  const padY = (max - min) * 0.08 || Math.abs(max) * 0.001 || 1;
  min -= padY; max += padY;
  /* ручной вертикальный масштаб: растягиваем/сжимаем диапазон вокруг центра */
  const pz = state.priceZoom || 1;
  if (pz !== 1) {
    const mid = (min + max) / 2;
    const half = ((max - min) / 2) * pz;
    min = mid - half;
    max = mid + half;
  }
  /* ручной сдвиг графика по вертикали (перетаскивание вверх/вниз):
     сдвигаем ценовой диапазон на долю его высоты */
  if (state.pricePan) {
    const panShift = (max - min) * state.pricePan;
    min += panShift;
    max += panShift;
  }
  const Yp = (v) => priceTop + (1 - (v - min) / (max - min)) * priceH;

  /* сетка + подписи Y */
  ctx.font = '10px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const v = min + ((max - min) * i) / 4;
    const y = Yp(v);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(W - pad.r, y);
    ctx.stroke();
    ctx.fillStyle = '#7c8aa0';
    ctx.fillText(numShort(v), pad.l - 8, y);
  }

  const color = upColor(r);
  const asCandles = state.chartStyle === 'candles'
    && pts.every((p) => p.length > 5 && p[3] != null && p[4] != null && p[5] != null);

  if (asCandles) {
    /* свечи: тело open-close, тень high-low */
    /* тело ≈0.55 слота: при шаге между свечами ~8 px виден зазор ~3 px,
       и свечи не сливаются в ленту; минимум 1px — для очень плотного графика
       (например, после «показать линии вне окна») */
    const bodyW = Math.max(1, Math.min(12, (iw / pts.length) * 0.55));
    for (let i = 0; i < pts.length; i++) {
      const t = pts[i][0];
      const c = pts[i][1];
      const o = pts[i][3];
      const h = pts[i][4];
      const l = pts[i][5];
      const up = c >= o;
      const col = up ? '#22c55e' : '#ef4444';
      const xC = X(t);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xC, Yp(h));
      ctx.lineTo(xC, Yp(l));
      ctx.stroke();
      const yO = Yp(o);
      const yC = Yp(c);
      const top = Math.min(yO, yC);
      const bh = Math.max(1, Math.abs(yC - yO));
      ctx.fillStyle = up ? 'rgba(34, 197, 94, 0.85)' : 'rgba(239, 68, 68, 0.85)';
      ctx.fillRect(xC - bodyW / 2, top, bodyW, bh);
    }
  } else {
    /* заливка под линией цены (не заходит в «воздух» справа) */
    const grad = ctx.createLinearGradient(0, priceTop, 0, priceTop + priceH);
    grad.addColorStop(0, hexA(color, 0.28));
    grad.addColorStop(1, hexA(color, 0));
    ctx.beginPath();
    ctx.moveTo(X(t0), Yp(closes[0]));
    for (let i = 1; i < pts.length; i++) ctx.lineTo(X(pts[i][0]), Yp(closes[i]));
    ctx.lineTo(X(tLast), priceTop + priceH);
    ctx.lineTo(X(t0), priceTop + priceH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    /* линия цены */
    ctx.beginPath();
    ctx.moveTo(X(t0), Yp(closes[0]));
    for (let i = 1; i < pts.length; i++) ctx.lineTo(X(pts[i][0]), Yp(closes[i]));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  /* Профиль объёма (VPVR) — внешний вид как у стандартного Volume Profile
     в TradingView: частые тонкие горизонтальные полосы одного серо-синего
     цвета, прижатые к правому краю панели цены; POC — самая длинная полоса. */
  if (vprofile) {
    /* полосы умещаются в правом «воздухе» графика (13% ширины, не больше 120px) */
    const profW = Math.max(40, Math.min(Math.round(iw * 0.13), 120));
    const xRight = Math.round(W - pad.r);
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, priceTop, iw, priceH);
    ctx.clip();
    ctx.fillStyle = '#3d414c';
    for (let i = 0; i < vprofile.rows.length; i++) {
      const row = vprofile.rows[i];
      if (!(row.volume > 0)) continue;
      const w = Math.max(1, Math.round((row.volume / vprofile.maxVolume) * profW));
      const yTop = Yp(row.high);
      const yBot = Yp(row.low);
      const rowPx = Math.abs(yBot - yTop);
      const h = Math.max(1, Math.min(3, rowPx * 0.58));
      const y = Math.round((yTop + yBot) / 2 - h / 2);
      ctx.fillRect(xRight - w, y, w, h);
    }
    ctx.restore();
  }

  /* облако между парами средних (как в FBMA): зелёное, когда быстрая средняя
     выше медленной, и красное, когда ниже — с разрывом на пересечениях */
  function cloudFill(a, b) {
    if (!a || !b) return;
    const UP = 'rgba(34,197,94,0.16)';
    const DOWN = 'rgba(239,68,68,0.16)';
    let seg = [];
    const flush = () => {
      if (seg.length >= 2) {
        const isUp = a[seg[seg.length - 1]] >= b[seg[seg.length - 1]];
        ctx.beginPath();
        for (const k of seg) ctx.lineTo(X(pts[k][0]), Yp(a[k]));
        for (let j = seg.length - 1; j >= 0; j--) ctx.lineTo(X(pts[seg[j]][0]), Yp(b[seg[j]]));
        ctx.closePath();
        ctx.fillStyle = isUp ? UP : DOWN;
        ctx.fill();
      }
      seg = [];
    };
    for (let k = 0; k < a.length; k++) {
      if (a[k] == null || b[k] == null) { flush(); continue; }
      if (seg.length) {
        const last = seg[seg.length - 1];
        if ((a[k] >= b[k]) !== (a[last] >= b[last])) flush(); /* пересечение средних */
      }
      seg.push(k);
    }
    flush();
  }
  if (fbmaOn && fbEmas) {
    /* облако только между быстрыми EMA 20 и 50; между долгими средними
       заливки нет — она только засоряла график */
    cloudFill(fbEmas[0], fbEmas[1]);
  }

  /* скользящие средние поверх цены + легенда (позиции по фактической ширине текста) */
  if (drawnMa.length) {
    for (const l of drawnMa) {
      ctx.save();
      if (l.dash) ctx.setLineDash(l.dash);
      seriesLine(ctx, l.s, pts, X, Yp, l.color, 1.5);
      ctx.restore();
    }
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    let lx = pad.l + 6;
    for (const l of drawnMa) {
      ctx.fillStyle = l.color;
      ctx.fillText(l.label, lx, priceTop + 4);
      lx += ctx.measureText(l.label).width + 12;
    }
  }

  /* FBMA: подписи значений средних у правого края и ATR-панель */
  if (fbmaOn) {
    const sigs = [];
    for (const l of drawnMa) {
      let v = null;
      for (let k = l.s.length - 1; k >= 0; k--) if (l.s[k] != null) { v = l.s[k]; break; }
      if (v == null) continue;
      sigs.push({ text: `${l.label} ${numShort(v)}`, y: Yp(v), color: l.color });
    }
    sigs.sort((a, b) => a.y - b.y);
    let prevY = -Infinity;
    for (const s of sigs) {
      s.y = Math.max(s.y, prevY + 11);
      prevY = s.y;
      s.y = Math.min(Math.max(s.y, priceTop + 8), priceTop + priceH - 8);
    }
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const rx = W - pad.r - 4;
    for (const s of sigs) {
      const tw = ctx.measureText(s.text).width;
      ctx.fillStyle = 'rgba(10,14,22,0.72)';
      ctx.fillRect(rx - tw - 5, s.y - 8, tw + 10, 16);
      ctx.fillStyle = s.color;
      ctx.fillText(s.text, rx, s.y);
    }

    /* ATR-панель: волатильность и уровни стопа/тейка от последней цены */
    const atrV = atrF ? atrF[i1 - 1] : null;
    if (atrV != null && pts.length) {
      const lastClose = pts[pts.length - 1][1];
      const sl = lastClose - FBMA.slMult * atrV;
      const tp = lastClose + FBMA.tpMult * atrV;
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(
        `ATR ${FBMA.atr} = ${numShort(atrV)} · SL ${FBMA.slMult}× = ${numShort(sl)} · TP ${FBMA.tpMult}× = ${numShort(tp)}`,
        W - pad.r - 6, priceTop - 12);
    }
  }

  /* вторая половина дивергенции — линия по цене между теми же барами */
  for (const d of divergences) {
    const col = d.kind === 'bull' ? 'rgba(74, 222, 128, 0.75)' : 'rgba(248, 113, 113, 0.75)';
    ctx.save();
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(X(pts[d.i1][0]), Yp(d.price1));
    ctx.lineTo(X(pts[d.i2][0]), Yp(d.price2));
    ctx.stroke();
    ctx.restore();
    for (const [i, v] of [[d.i1, d.price1], [d.i2, d.price2]]) {
      ctx.beginPath();
      ctx.arc(X(pts[i][0]), Yp(v), 2.4, 0, Math.PI * 2);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }
  }

  /* пользовательские линии и уровни: якоря в координатах время-цена,
     поэтому сохраняются при смене таймфрейма; клип по ценовой панели */
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad.l, priceTop, iw, priceH);
  ctx.clip();

  const DR = state.drawings || { lines: [], levels: [] };
  if (!state.drawingsHidden) {
    for (const lv of DR.levels) {
      const y = Yp(lv.p);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(W - pad.r, y);
      ctx.stroke();
      /* ценник уровня справа */
      ctx.font = '10px system-ui, sans-serif';
      const lvLabel = numShort(lv.p);
      const lw = Math.min(ctx.measureText(lvLabel).width + 10, pad.r - 12);
      roundRect(ctx, W - pad.r - lw - 3, y - 8, lw, 16, 4);
      ctx.fillStyle = 'rgba(34, 211, 238, 0.92)';
      ctx.fill();
      ctx.fillStyle = '#0b0f17';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lvLabel, W - pad.r - 3 - lw / 2, y);
    }
    for (const L of DR.lines) {
      const ax1 = X(L.t1), ay1 = Yp(L.p1);
      const ax2 = X(L.t2), ay2 = Yp(L.p2);
      /* отрезок между якорями — тянется за концы, как в TradingView */
      ctx.strokeStyle = 'rgba(249, 115, 22, 0.95)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ax1, ay1);
      ctx.lineTo(ax2, ay2);
      ctx.stroke();
      /* маркеры-точки на обоих концах (перетаскивание меняет длину/наклон) */
      for (const hp of [[ax1, ay1], [ax2, ay2]]) {
        ctx.beginPath();
        ctx.arc(hp[0], hp[1], 4, 0, Math.PI * 2);
        ctx.fillStyle = '#f97316';
        ctx.fill();
        ctx.strokeStyle = '#0b0f17';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }

  /* алерты по цене этого тикера: штриховой уровень с колокольчиком;
     сработавший — приглушённый, активный — янтарный */
  if (!state.drawingsHidden) for (const a of state.alerts) {
    if (a.symbol !== state.selected) continue;
    const y = Yp(a.level);
    if (y < priceTop || y > priceTop + priceH) continue;
    const active = a.state === 'active';
    ctx.setLineDash(active ? [6, 5] : [2, 6]);
    ctx.strokeStyle = active ? 'rgba(245, 158, 11, 0.8)' : 'rgba(245, 158, 11, 0.3)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(W - pad.r, y);
    ctx.stroke();
    ctx.setLineDash([]);
    const alLabel = (active ? '🔔 ' : '✓ ') + numShort(a.level);
    ctx.font = 'bold 10px system-ui, sans-serif';
    const alw = Math.min(ctx.measureText(alLabel).width + 10, pad.r - 8);
    roundRect(ctx, W - pad.r - alw - 3, y - 8, alw, 16, 4);
    ctx.fillStyle = active ? 'rgba(245, 158, 11, 0.92)' : 'rgba(148, 163, 184, 0.55)';
    ctx.fill();
    ctx.fillStyle = '#0b0f17';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(alLabel, W - pad.r - 3 - alw / 2, y);
  }

  /* предпросмотр рисования */
  if (!state.drawingsHidden && state.drawTool === 'level' && state.drawCursor) {
    const y = Yp(state.drawCursor.p);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.7)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(W - pad.r, y);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (!state.drawingsHidden && state.drawTool === 'line') {
    for (const aPt of state.drawPts) {
      ctx.fillStyle = 'rgba(249, 115, 22, 1)';
      ctx.beginPath();
      ctx.arc(X(aPt.t), Yp(aPt.p), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (state.drawPts.length === 1 && state.drawCursor) {
      const a0 = state.drawPts[0];
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(249, 115, 22, 0.7)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(X(a0.t), Yp(a0.p));
      ctx.lineTo(X(state.drawCursor.t), Yp(state.drawCursor.p));
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  /* измерения: рамки между якорями + проценты */
  if (!state.drawingsHidden) for (const MS of state.measures) {
    const x1 = X(MS.t1), x2 = X(MS.t2);
    const y1 = Yp(MS.p1), y2 = Yp(MS.p2);
    const bx = Math.min(x1, x2), by = Math.min(y1, y2);
    const bw = Math.max(2, Math.abs(x2 - x1)), bh = Math.max(2, Math.abs(y2 - y1));
    const up = MS.p2 >= MS.p1;
    ctx.fillStyle = up ? 'rgba(34, 197, 94, 0.10)' : 'rgba(239, 68, 68, 0.10)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = up ? 'rgba(34, 197, 94, 0.8)' : 'rgba(239, 68, 68, 0.8)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.setLineDash([]);
    ctx.fillStyle = '#e7ecf3';
    for (const [ax, ay] of [[x1, y1], [x2, y2]]) {
      ctx.beginPath();
      ctx.arc(ax, ay, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    /* подпись: проценты · дельта · число свечей */
    const pct = MS.p1 ? ((MS.p2 - MS.p1) / MS.p1) * 100 : 0;
    let bars = 0;
    let i1 = -1, i2 = -1;
    const tA = Math.min(MS.t1, MS.t2), tB = Math.max(MS.t1, MS.t2);
    for (let i = 0; i < full.length; i++) {
      if (i1 < 0 && full[i][0] >= tA) i1 = i;
      if (full[i][0] >= tB) { i2 = i; break; }
    }
    if (i1 >= 0 && i2 >= 0) bars = Math.max(0, i2 - i1);
    const dl = MS.p2 - MS.p1;
    const label = `${(up ? '+' : '') + pct.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`
      + ` · ${(dl >= 0 ? '+' : '') + numFull(dl)} · ${bars} свечей`;
    ctx.font = 'bold 11px system-ui, sans-serif';
    const tw = Math.min(ctx.measureText(label).width + 14, W - pad.l - pad.r);
    let lx = bx + bw / 2 - tw / 2;
    lx = Math.min(Math.max(lx, pad.l), W - pad.r - tw);
    const ly = by - 24 < priceTop ? Math.min(by + bh + 6, priceTop + priceH - 20) : by - 24;
    roundRect(ctx, lx, ly, tw, 18, 4);
    ctx.fillStyle = up ? 'rgba(34, 197, 94, 0.92)' : 'rgba(239, 68, 68, 0.92)';
    ctx.fill();
    ctx.fillStyle = '#0b0f17';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, lx + tw / 2, ly + 9);
  }
  /* предпросмотр измерения */
  if (!state.drawingsHidden && state.drawTool === 'measure' && state.measureAnchor && state.drawCursor) {
    const a = state.measureAnchor;
    const x1 = X(a.t), x2 = X(state.drawCursor.t);
    const y1 = Yp(a.p), y2 = Yp(state.drawCursor.p);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.7)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    ctx.setLineDash([]);
    ctx.fillStyle = '#e7ecf3';
    ctx.beginPath();
    ctx.arc(x1, y1, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  /* подсказка масштаба */
  if (state.view || (state.priceZoom || 1) !== 1 || state.pricePan) {
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#7c8aa0';
    ctx.fillText(`свечей: ${pts.length}/${full.length} · оси тянутся · 2×клик — сброс`, W - pad.r - 4, priceTop + 4);
  }

  /* последняя цена: пунктир + тег справа */
  const lastV = closes[closes.length - 1];
  const lastY = Yp(lastV);
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = hexA(color, 0.5);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.l, lastY);
  ctx.lineTo(W - pad.r, lastY);
  ctx.stroke();
  ctx.setLineDash([]);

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

  /* ---------- нижние панели ---------- */
  let paneY = priceTop + priceH + gap;
  const barW = Math.max(1, Math.min(10, (iw / pts.length) * 0.7));

  /* объёмы */
  if (showVol) {
    const h = paneDefs.find((p) => p.id === 'vol').h;
    paneFrame(ctx, W, pad, paneY, 'ОБЪЁМ');
    let maxV = 0;
    for (const v of vols) if (v != null && v > maxV) maxV = v;
    const Yv = (v) => paneY + h - 4 - (v / maxV) * (h - 18);
    for (let i = 0; i < pts.length; i++) {
      const v = vols[i];
      if (v == null || v <= 0) continue;
      const up = i === 0 ? true : closes[i] >= closes[i - 1];
      ctx.fillStyle = up ? 'rgba(34, 197, 94, 0.55)' : 'rgba(239, 68, 68, 0.55)';
      const bx = X(pts[i][0]) - barW / 2;
      const by = Yv(v);
      ctx.fillRect(bx, by, barW, paneY + h - 4 - by);
    }
    ctx.font = '9px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#7c8aa0';
    ctx.fillText(numShort(maxV), pad.l - 8, paneY + 10);
    paneY += h + gap;
  }

  /* RSI */
  if (rsi) {
    const h = paneDefs.find((p) => p.id === 'rsi').h;
    paneFrame(ctx, W, pad, paneY, '');
    const top = paneY + 16;
    const bottom = paneY + h - 10;

    /* Шкала подстраивается под видимые значения (раньше была жёстко 0–100 —
       при обычных 30–70 половина панели пустовала). Диапазон всегда включает
       зоны 30/70, чтобы границы были видны. */
    let dMin = Infinity, dMax = -Infinity;
    for (let i = 0; i < rsi.length; i++) {
      const v = rsi[i];
      if (v != null) { if (v < dMin) dMin = v; if (v > dMax) dMax = v; }
    }
    let lo = 0, hi = 100;
    if (Number.isFinite(dMin)) {
      const span = Math.max(4, dMax - dMin);
      lo = Math.max(0, Math.min(dMin - span * 0.12, 28));
      hi = Math.min(100, Math.max(dMax + span * 0.12, 72));
    }
    const Yr = (v) => top + (1 - (v - lo) / (hi - lo)) * (bottom - top);

    /* зона 30–70 — лёгкая заливка, как в TradingView */
    ctx.fillStyle = 'rgba(139, 92, 246, 0.09)';
    ctx.fillRect(pad.l, Yr(70), iw, Yr(30) - Yr(70));

    /* уровни 70 / 50 / 30 — тонкий пунктир */
    for (const [lvl, alpha] of [[70, 0.55], [50, 0.3], [30, 0.55]]) {
      const y = Yr(lvl);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = `rgba(148, 163, 184, ${alpha})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(W - pad.r, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    /* подписи шкалы справа (как у TradingView) */
    ctx.font = '9px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let lvl = 10; lvl <= 90; lvl += 10) {
      if (lvl < lo || lvl > hi) continue;
      const y = Yr(lvl);
      if (y < top - 2 || y > bottom + 2) continue;
      const strong = lvl === 70 || lvl === 50 || lvl === 30;
      ctx.fillStyle = strong ? 'rgba(148, 163, 184, 0.85)' : 'rgba(148, 163, 184, 0.45)';
      ctx.fillText(String(lvl), W - pad.r + 6, y);
    }

    /* линия RSI (фиолетовая) — тонкая */
    seriesLine(ctx, rsi, pts, X, Yr, '#a78bfa', 1.4);

    /* заголовок панели: RSI 14  <значение> */
    let lastRsi = null;
    for (let i = rsi.length - 1; i >= 0; i--) {
      if (rsi[i] != null) { lastRsi = rsi[i]; break; }
    }
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    let lx = pad.l + 6;
    ctx.fillStyle = '#8a97ab';
    ctx.fillText('RSI 14', lx, paneY + 4);
    lx += ctx.measureText('RSI 14').width + 8;
    if (lastRsi != null) {
      ctx.fillStyle = '#c084fc';
      ctx.fillText(lastRsi.toFixed(2), lx, paneY + 4);
    }

    /* дивергенции: пунктир по RSI + подпись, на ценовой панели — вторая половина */
    for (const d of divergences) {
      const col = d.kind === 'bull' ? 'rgba(74, 222, 128, 0.85)' : 'rgba(248, 113, 113, 0.85)';
      ctx.save();
      ctx.setLineDash([5, 3]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(X(pts[d.i1][0]), Yr(d.rsi1));
      ctx.lineTo(X(pts[d.i2][0]), Yr(d.rsi2));
      ctx.stroke();
      ctx.restore();
      for (const [i, v] of [[d.i1, d.rsi1], [d.i2, d.rsi2]]) {
        ctx.beginPath();
        ctx.arc(X(pts[i][0]), Yr(v), 2.6, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }
      const label = d.kind === 'bull' ? 'див. ↑' : 'див. ↓';
      ctx.font = '9px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = col;
      ctx.fillText(label, X(pts[d.i2][0]), Yr(d.rsi2) - 5);
    }
    paneY += h + gap;
  }

  /* MACD */
  if (macd) {
    const h = paneDefs.find((p) => p.id === 'macd').h;
    paneFrame(ctx, W, pad, paneY, 'MACD 12 · 26 · 9');
    let mMin = 0, mMax = 0;
    for (const arr of [macd.macd, macd.signal, macd.hist]) {
      for (const v of arr) {
        if (v == null) continue;
        if (v < mMin) mMin = v;
        if (v > mMax) mMax = v;
      }
    }
    const mPad = (mMax - mMin) * 0.1 || Math.abs(mMax) * 0.05 || 1;
    mMax += mPad; mMin -= mPad;
    const Ym = (v) => paneY + 13 + (1 - (v - mMin) / (mMax - mMin)) * (h - 26);
    const zeroY = Ym(0);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, zeroY);
    ctx.lineTo(W - pad.r, zeroY);
    ctx.stroke();
    for (let i = 0; i < macd.hist.length; i++) {
      const v = macd.hist[i];
      if (v == null) continue;
      ctx.fillStyle = v >= 0 ? 'rgba(34, 197, 94, 0.45)' : 'rgba(239, 68, 68, 0.45)';
      const bx = X(pts[i][0]) - barW / 2;
      const y = Math.min(Ym(v), zeroY);
      ctx.fillRect(bx, y, barW, Math.max(1, Math.abs(Ym(v) - zeroY)));
    }
    seriesLine(ctx, macd.macd, pts, X, Ym, '#60a5fa', 1.5);
    seriesLine(ctx, macd.signal, pts, X, Ym, '#f59e0b', 1.2);
    paneY += h + gap;
  }

  /* подписи X */
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = '10px system-ui, sans-serif';
  for (let i = 0; i <= 4; i++) {
    const idx = Math.round((pts.length - 1) * (i / 4));
    const x = Math.min(Math.max(X(pts[idx][0]), pad.l + 24), W - pad.r - 24);
    ctx.fillStyle = '#7c8aa0';
    ctx.fillText(fmtTick(pts[idx][0]), x, H - pad.b + 7);
  }

  state.chartGeom = { pts, X, invX, Yp, pad, W, H, priceTop, priceH, barW, iw, t0, min, max };

  /* перекрестие по курсору (как в TradingView): вертикаль через все панели
     с датой на нижней оси и горизонталь с ценой на шкале — в панели цены */
  if (hover.idx != null && hover.idx < pts.length && hover.x != null && hover.y != null) {
    const p = pts[hover.idx];
    const dotX = X(p[0]);
    const dotY = Yp(p[1]);
    const cx = Math.min(Math.max(hover.x, pad.l), W - pad.r);
    const cy = hover.y;
    const inPrice = cy >= priceTop && cy <= priceTop + priceH;

    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, priceTop);
    ctx.lineTo(cx, H - pad.b);
    ctx.stroke();
    if (inPrice) {
      ctx.beginPath();
      ctx.moveTo(pad.l, cy);
      ctx.lineTo(W - pad.r, cy);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    /* ценник перекрестия на шкале цены (слева) */
    if (inPrice) {
      const priceAt = max - ((cy - priceTop) / priceH) * (max - min);
      const plabel = numShort(priceAt);
      ctx.font = 'bold 11px system-ui, sans-serif';
      const pw = Math.min(ctx.measureText(plabel).width + 10, pad.l - 8);
      const pLeft = pad.l - pw - 2;
      roundRect(ctx, pLeft, cy - 9, pw, 18, 4);
      ctx.fillStyle = '#cbd5e1';
      ctx.fill();
      ctx.fillStyle = '#0b0f17';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(plabel, pLeft + pw / 2, cy);
    }

    /* дата перекрестия на оси времени (снизу) */
    const tlabel = fmtTick(invX(cx));
    ctx.font = 'bold 11px system-ui, sans-serif';
    const dw = ctx.measureText(tlabel).width + 12;
    let dx = cx - dw / 2;
    dx = Math.max(pad.l, Math.min(dx, W - pad.r - dw));
    const dTop = H - pad.b + 4;
    roundRect(ctx, dx, dTop, dw, 18, 4);
    ctx.fillStyle = '#cbd5e1';
    ctx.fill();
    ctx.fillStyle = '#0b0f17';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tlabel, dx + dw / 2, dTop + 9);
    ctx.restore();

    /* точка на ближайшей свече */
    ctx.fillStyle = '#e7ecf3';
    ctx.beginPath();
    ctx.arc(dotX, dotY, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0b0f17';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    showTooltip(p, dotX, dotY);
  } else {
    hideTooltip();
  }
}

function showTooltip(p, x, y) {
  const tip = $('#chartTooltip');
  const r = state.lastChart;
  const cur = r.currency !== undefined ? r.currency : null;
  /* цена + процент к закрытию предыдущей свечи + время + макс/мин */
  let pctHtml = '';
  const off = state.view ? state.view[0] : 0;
  const gi = hover.idx;
  if (gi != null && gi + off > 0 && r.points[gi + off - 1]) {
    const prev = r.points[gi + off - 1][1];
    if (prev > 0) {
      const pctv = ((p[1] - prev) / prev) * 100;
      const cls = pctv >= 0 ? 'tip-up' : 'tip-down';
      pctHtml = `<span class="${cls}">${(pctv >= 0 ? '+' : '') + pctv.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %</span>`;
    }
  }
  let html = `<span class="tip-price"><b>${escapeHtml(priceFmt(p[1], cur))}</b>${pctHtml}</span><span class="tip-time">${escapeHtml(fmtFullTick(p[0]))}</span>`;
  if (p.length > 5 && p[4] != null && p[5] != null) {
    html += `<span class="tip-row tip-up">Макс ${escapeHtml(numFull(p[4]))}</span>`;
    html += `<span class="tip-row tip-down">Мин ${escapeHtml(numFull(p[5]))}</span>`;
  }
  tip.innerHTML = html;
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

/* ================= Алерты по цене (в сессии браузера) ================= */

let audioCtx = null;

function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = audioCtx.currentTime;
    [[880, 0], [1174.7, 0.18]].forEach(([freq, off]) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + off);
      gain.gain.exponentialRampToValueAtTime(0.25, t0 + off + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + off + 0.3);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t0 + off);
      osc.stop(t0 + off + 0.35);
    });
  } catch { /* звук недоступен без взаимодействия пользователя */ }
}

function saveAlerts() {
  saveLS(LS_ALERTS, state.alerts);
}

/* ---------- Уведомления: браузер (Notification API) + SSE от сервера ---------- */

/** Состояние разрешения браузерных уведомлений: granted/denied/default/unsupported. */
function notificationPermissionState() {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

/** Показать системное уведомление средствами браузера (на Windows оно попадает
 *  и в панель уведомлений ОС). Если разрешения нет — молча false. */
function showSystemNotification(title, body, tag) {
  if (notificationPermissionState() !== 'granted') return false;
  try {
    const n = new Notification(title, { body: body || '', tag: tag || undefined });
    n.onclick = () => {
      try { window.focus(); n.close(); } catch { /* ignore */ }
    };
    return true;
  } catch {
    return false;
  }
}

async function requestNotificationPermission() {
  if (typeof Notification === 'undefined') return 'unsupported';
  try { return await Notification.requestPermission(); } catch { return Notification.permission; }
}

/** Попросить сервер показать уведомление в нативных каналах (Windows toast).
 *  channels по умолчанию — ['windows']; браузерную часть показывает сама вкладка. */
function emitServerNotification(payload) {
  try {
    fetch('/api/notifications/emit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    }).catch(() => { /* сервер недоступен — локальное уведомление уже показано */ });
  } catch { /* ignore */ }
}

let notifyStream = null;

function connectNotifyStream() {
  if (typeof EventSource === 'undefined') return;
  try {
    if (notifyStream) notifyStream.close();
    notifyStream = new EventSource('/api/notifications/stream');
    notifyStream.addEventListener('notification', (e) => {
      let ev;
      try { ev = JSON.parse(e.data); } catch { return; }
      onServerNotification(ev);
    });
  } catch {
    notifyStream = null;
  }
}

/** Уведомление от серверных сценариев (правила из data/notifications.json). */
function onServerNotification(ev) {
  if (!ev) return;
  const line = `${ev.title}${ev.body ? ' — ' + ev.body : ''}`;
  toast(line);
  showSystemNotification(ev.title, ev.body, ev.tag);
  if (ev.source === 'rule-test') loadServerRules();
  if (ev.urgency === 'high' || ev.kind === 'test' || ev.source === 'rule-test') beep();
  if (typeof state.notifications !== 'undefined') {
    state.notifications.push(ev);
    if (state.notifications.length > 20) state.notifications.shift();
  }
}

function initNotifications() {
  connectNotifyStream();
  /* EventSource сам переподключается, но при 404/старом сервере молча умирает —
     раз в минуту проверяем и пересоздаём поток */
  setInterval(() => {
    if (!notifyStream || notifyStream.readyState === 2) connectNotifyStream();
  }, 60000);
  /* пока панель уведомлений открыта — обновляем состояние сценариев */
  setInterval(() => {
    if (!$('#alertsPanel').hidden) loadServerRules();
  }, 10000);
  loadServerRules();
}

/* ---------- Сценарии уведомлений: редактор (серверный CRUD) ---------- */

const RULE_TYPE_LABELS = {
  price_above: 'цена выше уровня',
  price_below: 'цена ниже уровня',
  price_cross: 'пересечение уровня',
  spike_pct: 'резкий скачок',
  rsi_zone: 'RSI в зоне',
  price_cross_ma: 'цена пересекла среднюю',
  ma_cross: 'крест средних',
};

let editingRuleId = null;

async function notifApi(path, method, body) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(path, {
      method: method || 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    let data = {};
    try { data = await r.json(); } catch { /* ignore */ }
    if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
    return data;
  } finally { clearTimeout(t); }
}

async function loadServerRules() {
  try {
    const data = await notifApi('/api/notifications/rules');
    const rules = Array.isArray(data.rules) ? data.rules : [];
    const runtime = data.runtime && typeof data.runtime === 'object' ? data.runtime : {};
    const sig = JSON.stringify(rules) + JSON.stringify(runtime);
    state.serverRulesError = null;
    if (sig === state.serverRulesSig) return;
    state.serverRules = rules;
    state.serverRulesRuntime = runtime;
    state.serverRulesSig = sig;
  } catch (err) {
    state.serverRulesError = err.message || 'сервер не отвечает';
    state.serverRulesSig = '';
  }
  if (!$('#alertsPanel').hidden) renderAlertsPanel();
}

/** Свежие правила с сервера перед изменением — чтобы не затереть чужую правку
 *  и не сохранить устаревший список, если панель ещё не успела загрузиться. */
async function fetchRulesFresh() {
  const data = await notifApi('/api/notifications/rules');
  state.serverRules = Array.isArray(data.rules) ? data.rules : [];
  state.serverRulesRuntime = data.runtime && typeof data.runtime === 'object' ? data.runtime : {};
  state.serverRulesError = null;
  state.serverRulesSig = '';
  return state.serverRules;
}

async function saveServerRules(rules) {
  try {
    const data = await notifApi('/api/notifications/rules', 'PUT', { rules });
    state.serverRules = Array.isArray(data.rules) ? data.rules : [];
    state.serverRulesRuntime = {};
    state.serverRulesError = null;
    state.serverRulesSig = '';
    if (!$('#alertsPanel').hidden) renderAlertsPanel();
    return true;
  } catch (err) {
    toast('Не удалось сохранить сценарии: ' + err.message);
    return false;
  }
}

async function testRule(rule) {
  try {
    const data = await notifApi('/api/notifications/rules/test', 'POST', { rule });
    if (!data.ok) {
      toast(data.error || 'Не удалось проверить сценарий');
      return null;
    }
    return data;
  } catch (err) {
    toast('Проверка не удалась: ' + err.message);
    return null;
  }
}

function ruleDesc(rule) {
  switch (rule.type) {
    case 'price_above': return `выше ${numFull(rule.level)}`;
    case 'price_below': return `ниже ${numFull(rule.level)}`;
    case 'price_cross': return `пересечение ${numFull(rule.level)}`;
    case 'spike_pct': return `±${numFull(rule.thresholdPct)}% за ${numFull(rule.windowMin)} мин`;
    case 'rsi_zone': {
      const os = rule.zone === 'oversold';
      const lvl = rule.level != null ? Number(rule.level) : (os ? 30 : 70);
      return `RSI(${rule.period || 14}) ${String(rule.range || '1y').toUpperCase()} ${os ? '≤' : '≥'} ${numFull(lvl)}`;
    }
    case 'price_cross_ma': return `пересечение ${String(rule.ma || 'ema').toUpperCase()} ${rule.period || 200}`;
    case 'ma_cross': return `крест EMA ${rule.fast || 50}/${rule.slow || 200}`;
    default: return RULE_TYPE_LABELS[rule.type] || rule.type;
  }
}

function ruleRuntimeText(rule) {
  if (rule.enabled === false) return 'выключен';
  const rt = state.serverRulesRuntime[rule.id];
  if (rt && rt.error) return 'нет данных — проверьте тикер и диапазон';
  if (!rt || !rt.view) return 'ожидание данных…';
  const v = rt.view;
  let cur = '';
  if (rule.type === 'price_above' || rule.type === 'price_below' || rule.type === 'price_cross' || rule.type === 'spike_pct') {
    cur = `сейчас ${numFull(v.price)}`;
  } else if (rule.type === 'rsi_zone') {
    cur = `сейчас RSI ${numFull(v.rsi)}`;
  } else if (rule.type === 'price_cross_ma') {
    cur = `цена ${numFull(v.price)} · ${String(rule.ma || 'ema').toUpperCase()} ${numFull(v.ma)}`;
  } else if (rule.type === 'ma_cross') {
    cur = `EMA ${numFull(v.fast)} / ${numFull(v.slow)}`;
  }
  const metTxt = rt.met === true ? '✓ условие выполнено'
    : rt.met === false ? '✗ пока не выполнено' : 'ждём перехода';
  return cur ? `${cur} · ${metTxt}` : metTxt;
}

function renderServerRulesSection(panel) {
  panel.appendChild(el('div', 'alerts-section-sep'));
  const head = el('div', 'rules-head');
  head.appendChild(el('div', 'rules-head-title', `Сценарии уведомлений${state.serverRules.length ? ' (' + state.serverRules.length + ')' : ''}`));
  const add = el('button', 'btn small', '＋ Сценарий');
  add.title = 'Добавить сценарий уведомления для тикера';
  add.addEventListener('click', () => openRuleDialog(null));
  head.appendChild(add);
  const refresh = el('button', 'alert-x', '↻');
  refresh.title = 'Обновить правила и текущее состояние';
  refresh.addEventListener('click', () => loadServerRules());
  head.appendChild(refresh);
  panel.appendChild(head);

  if (state.serverRulesError) {
    panel.appendChild(el('div', 'rules-empty', 'Сценарии с сервера недоступны: ' + state.serverRulesError));
    return;
  }
  if (!state.serverRules.length) {
    panel.appendChild(el('div', 'rules-empty',
      'Серверных сценариев пока нет. Нажмите «＋ Сценарий»: выберите тикер, условие и нажмите ▶, чтобы увидеть, как приходит уведомление.'));
    return;
  }
  for (const rule of state.serverRules) {
    const item = el('div', 'rule-item');
    const top = el('div', 'rule-item-top');
    const cb = el('input', 'rule-toggle');
    cb.type = 'checkbox';
    cb.checked = rule.enabled !== false;
    cb.title = 'Включить/выключить сценарий';
    cb.addEventListener('change', async () => {
      try {
        const base = await fetchRulesFresh();
        const next = base.map((r) => (r.id === rule.id ? Object.assign({}, r, { enabled: cb.checked }) : r));
        if (!(await saveServerRules(next))) cb.checked = !cb.checked;
      } catch (err) {
        cb.checked = !cb.checked;
        toast('Не удалось обновить сценарий: ' + err.message);
      }
    });
    top.appendChild(cb);
    const name = el('span', 'rule-item-name', rule.name || splitSymbol(rule.symbol).display);
    name.title = 'Редактировать сценарий';
    name.addEventListener('click', () => openRuleDialog(rule));
    top.appendChild(name);
    const play = el('button', 'alert-x', '▶');
    play.title = 'Проверить: отправить пробное уведомление на текущих данных (Windows + браузер)';
    play.addEventListener('click', async (e) => {
      e.stopPropagation();
      play.disabled = true;
      const res = await testRule(rule);
      play.disabled = false;
      if (res && res.ok) {
        const metTxt = res.met === true ? 'условие сейчас выполнено'
          : res.met === false ? 'условие сейчас не выполнено'
            : 'срабатывает на переходе';
        toast(`Пробное уведомление: ${rule.name || splitSymbol(rule.symbol).display} (${metTxt})`);
      }
    });
    top.appendChild(play);
    const del = el('button', 'alert-x', '✕');
    del.title = 'Удалить сценарий';
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const base = await fetchRulesFresh();
        const next = base.filter((r) => r.id !== rule.id);
        if (await saveServerRules(next)) {
          if (editingRuleId === rule.id) closeRuleDialog();
          toast('Сценарий удалён');
        }
      } catch (err) {
        toast('Не удалось удалить сценарий: ' + err.message);
      }
    });
    top.appendChild(del);
    item.appendChild(top);
    item.appendChild(el('div', 'rule-item-desc', `${splitSymbol(rule.symbol).display} · ${ruleDesc(rule)}`));
    const live = el('div', 'rule-item-live', ruleRuntimeText(rule));
    const rt = state.serverRulesRuntime[rule.id];
    if (rule.enabled !== false && rt && rt.met === true) live.classList.add('ok');
    else if (rule.enabled === false) live.classList.add('off');
    item.appendChild(live);
    panel.appendChild(item);
  }
}

function updateRuleFormVisibility() {
  const type = $('#ruleType').value;
  for (const f of document.querySelectorAll('#ruleDialog [data-for]')) {
    const types = f.getAttribute('data-for').split(/\s+/);
    f.hidden = !types.includes(type);
  }
}

function showRuleError(msg) {
  const box = $('#ruleError');
  box.textContent = msg || '';
  box.hidden = !msg;
}

function openRuleDialog(rule) {
  editingRuleId = rule ? rule.id : null;
  $('#ruleDialogTitle').textContent = rule ? 'Редактировать сценарий уведомления' : 'Новый сценарий уведомления';
  const list = $('#ruleSymbolList');
  list.textContent = '';
  const syms = new Set();
  if (state.selected) syms.add(state.selected);
  if (Array.isArray(state.symbols)) for (const s of state.symbols) syms.add(s);
  for (const s of syms) {
    const opt = document.createElement('option');
    opt.value = s;
    list.appendChild(opt);
  }
  $('#ruleSymbol').value = rule ? rule.symbol : (state.selected || (state.symbols && state.symbols[0]) || '');
  $('#ruleName').value = rule && rule.name ? rule.name : '';
  $('#ruleType').value = rule ? rule.type : 'price_above';
  $('#ruleLevel').value = rule && rule.level != null ? rule.level : '';
  $('#ruleWindowMin').value = rule && rule.windowMin != null ? rule.windowMin : 15;
  $('#ruleThresholdPct').value = rule && rule.thresholdPct != null ? rule.thresholdPct : 2;
  $('#ruleZone').value = rule && rule.zone === 'overbought' ? 'overbought' : 'oversold';
  $('#ruleRsiLevel').value = rule && rule.type === 'rsi_zone' && rule.level != null
    ? rule.level : ($('#ruleZone').value === 'oversold' ? 30 : 70);
  $('#ruleRsiPeriod').value = rule && rule.period != null && rule.type === 'rsi_zone' ? rule.period : 14;
  const rangeSel = $('#ruleRange');
  const rangeVal = rule && rule.range ? String(rule.range).toLowerCase() : '1y';
  rangeSel.value = [...rangeSel.options].some((o) => o.value === rangeVal) ? rangeVal : '1y';
  $('#ruleMa').value = rule && String(rule.ma || '').toLowerCase() === 'sma' ? 'sma' : 'ema';
  $('#ruleMaPeriod').value = rule && rule.type === 'price_cross_ma' && rule.period != null ? rule.period : 200;
  $('#ruleFast').value = rule && rule.fast != null ? rule.fast : 50;
  $('#ruleSlow').value = rule && rule.slow != null ? rule.slow : 200;
  $('#ruleCooldown').value = rule && rule.cooldownMin != null ? rule.cooldownMin : 30;
  $('#ruleEnabled').checked = rule ? rule.enabled !== false : true;
  $('#ruleDeleteBtn').hidden = !rule;
  showRuleError('');
  updateRuleFormVisibility();
  $('#ruleDialog').hidden = false;
  setTimeout(() => { try { $('#ruleSymbol').focus(); } catch { /* ignore */ } }, 0);
}

function closeRuleDialog() {
  $('#ruleDialog').hidden = true;
  editingRuleId = null;
}

function readRuleForm() {
  const sym = $('#ruleSymbol').value.trim().toUpperCase();
  if (!sym) throw new Error('Укажите тикер (например, MOEX:SBER или AAPL)');
  const type = $('#ruleType').value;
  const numOf = (sel, label) => {
    const raw = String($(sel).value).trim().replace(',', '.');
    const v = raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(v)) throw new Error(`Поле «${label}» должно быть числом`);
    return v;
  };
  const rule = {
    id: editingRuleId || `${type}-${sym}-${Date.now().toString(36)}`,
    type,
    symbol: sym,
    enabled: $('#ruleEnabled').checked,
    cooldownMin: Math.max(0, numOf('#ruleCooldown', 'Пауза между срабатываниями')),
  };
  const nm = $('#ruleName').value.trim();
  if (nm) rule.name = nm;

  if (type === 'price_above' || type === 'price_below' || type === 'price_cross') {
    rule.level = numOf('#ruleLevel', 'Уровень цены');
  } else if (type === 'spike_pct') {
    rule.windowMin = numOf('#ruleWindowMin', 'Окно, минут');
    rule.thresholdPct = Math.abs(numOf('#ruleThresholdPct', 'Порог скачка, %'));
    if (rule.windowMin <= 0) throw new Error('Окно должно быть больше 0 минут');
    if (rule.thresholdPct <= 0) throw new Error('Порог скачка должен быть больше 0%');
  } else if (type === 'rsi_zone') {
    rule.zone = $('#ruleZone').value === 'overbought' ? 'overbought' : 'oversold';
    rule.level = numOf('#ruleRsiLevel', 'Уровень зоны');
    rule.period = numOf('#ruleRsiPeriod', 'Период RSI');
    rule.range = $('#ruleRange').value;
    if (rule.period < 2) throw new Error('Период RSI должен быть ≥ 2');
  } else if (type === 'price_cross_ma') {
    rule.ma = $('#ruleMa').value === 'sma' ? 'sma' : 'ema';
    rule.period = numOf('#ruleMaPeriod', 'Период средней');
    rule.range = $('#ruleRange').value;
    if (rule.period < 2) throw new Error('Период средней должен быть ≥ 2');
  } else if (type === 'ma_cross') {
    rule.fast = numOf('#ruleFast', 'Быстрая EMA');
    rule.slow = numOf('#ruleSlow', 'Медленная EMA');
    rule.range = $('#ruleRange').value;
    if (rule.fast < 2 || rule.slow < 2) throw new Error('Периоды EMA должны быть ≥ 2');
    if (rule.fast === rule.slow) throw new Error('Периоды быстрой и медленной EMA должны различаться');
  } else {
    throw new Error('Неизвестный тип сценария');
  }
  return rule;
}

async function submitRuleDialog(andTest) {
  let rule;
  try { rule = readRuleForm(); } catch (err) { showRuleError(err.message); return; }
  showRuleError('');
  const btns = ['#ruleSaveBtn', '#ruleSaveTestBtn'].map((s) => $(s));
  for (const b of btns) b.disabled = true;
  try {
    let base;
    try {
      base = await fetchRulesFresh();
    } catch (err) {
      showRuleError('Сервер правил недоступен: ' + err.message);
      return;
    }
    const exists = editingRuleId && base.some((r) => r.id === editingRuleId);
    const next = exists
      ? base.map((r) => (r.id === editingRuleId ? rule : r))
      : base.concat([rule]);
    const ok = await saveServerRules(next);
    if (!ok) return;
    const saved = state.serverRules.find((r) => r.id === rule.id) || rule;
    closeRuleDialog();
    toast('Сценарий сохранён');
    if (andTest) {
      const res = await testRule(saved);
      if (res && res.ok) {
        const metTxt = res.met === true ? 'условие сейчас выполнено'
          : res.met === false ? 'условие сейчас не выполнено'
            : 'срабатывает на переходе';
        toast(`Пробное уведомление: ${saved.name || splitSymbol(saved.symbol).display} (${metTxt})`);
      }
    }
  } finally {
    for (const b of btns) b.disabled = false;
  }
}

/* проверка порогов на каждом обновлении котировок */
function checkAlerts() {
  let firedAny = false;
  for (const a of state.alerts) {
    if (a.state !== 'active') continue;
    const q = state.quotes.get(a.symbol);
    if (!q || q.price == null) continue;
    const res = evaluateAlert(a, q.price);
    if (!res.hit) continue;
    a.state = 'fired';
    a.firedAt = Date.now();
    a.priceAtFire = q.price;
    firedAny = true;
    state.alertsUnread += 1;
    const nTitle = `🔔 ${splitSymbol(a.symbol).display} ${res.how} ${numFull(a.level)}`;
    const nBody = `Сейчас ${priceFmt(q.price, q.currency)}`;
    toast(`${nTitle} — ${nBody}`);
    /* браузерное уведомление (на Windows попадает в панель уведомлений ОС) +
       нативный тост Windows через сервер */
    showSystemNotification(nTitle, nBody, `alert-${a.id}`);
    emitServerNotification({
      title: nTitle, body: nBody, tag: `alert-${a.id}`,
      symbol: a.symbol, kind: 'price_alert', urgency: 'high',
      channels: ['windows'],
    });
  }
  if (firedAny) {
    saveAlerts();
    beep();
    renderAlertsBadge();
    renderAlertsPanel();
  }
}

function renderAlertsBadge() {
  const b = $('#alertsBadge');
  b.hidden = state.alertsUnread <= 0;
  b.textContent = state.alertsUnread > 99 ? '99+' : String(state.alertsUnread);
}

/** Блок «Уведомления на рабочий стол» в панели колокольчика:
 *  статус разрешения браузера, кнопки «Разрешить» и «Проверить». */
function renderNotificationBox(panel) {
  const box = el('div', 'notif-box');
  box.appendChild(el('div', 'notif-title', 'Уведомления на рабочий стол'));
  const perm = notificationPermissionState();
  const permText = perm === 'granted' ? 'браузер: разрешены'
    : perm === 'denied' ? 'браузер: запрещены (настройки сайта)'
      : perm === 'unsupported' ? 'браузер: API не поддерживается'
        : 'браузер: не запрашивались';
  box.appendChild(el('div', 'notif-status muted', `${permText} · Windows: через сервер`));
  const row = el('div', 'notif-actions');
  if (perm === 'default' || perm === 'denied') {
    const allow = el('button', 'btn small', 'Разрешить в браузере');
    allow.addEventListener('click', async () => {
      await requestNotificationPermission();
      renderAlertsPanel();
    });
    row.appendChild(allow);
  }
  const test = el('button', 'btn small', 'Проверить');
  test.title = 'Тестовое уведомление: нативная плашка Windows + уведомление браузера';
  test.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/notifications/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
    } catch (err) {
      toast('Не удалось отправить тест: ' + err.message);
    }
  });
  row.appendChild(test);
  box.appendChild(row);
  panel.appendChild(box);
}

function renderAlertsPanel() {
  const panel = $('#alertsPanel');
  if (panel.hidden) return;
  panel.textContent = '';
  renderNotificationBox(panel);
  renderServerRulesSection(panel);
  if (!state.alerts.length) {
    panel.appendChild(el('div', 'alerts-empty',
      'Алертов нет. ПКМ по графику — быстрый алерт по цене, или кнопка 🔔 на карточке тикера.'));
    return;
  }
  /* активные сверху, свежие сработавшие — выше старых */
  const sorted = state.alerts.slice().sort((a, b) =>
    ((a.state === 'fired' ? 1 : 0) - (b.state === 'fired' ? 1 : 0)) || (b.id - a.id));
  for (const a of sorted) {
    const row = el('div', 'alert-row' + (a.state === 'fired' ? ' fired' : ''));
    const sym = el('span', 'alert-sym', splitSymbol(a.symbol).display);
    sym.title = 'Открыть график';
    sym.addEventListener('click', () => openDetail(a.symbol));
    row.appendChild(sym);
    row.appendChild(el('span', 'alert-cond',
      (a.dir === 'above' ? '↑ ' : a.dir === 'below' ? '↓ ' : '⇄ ') + numFull(a.level)));
    row.appendChild(el('span', 'alert-status',
      a.state === 'fired'
        ? `сработал ${new Date(a.firedAt).toLocaleTimeString('ru-RU')} (${numFull(a.priceAtFire)})`
        : 'активен'));
    if (a.state === 'fired') {
      const re = el('button', 'alert-x', '↻');
      re.title = 'Перевзвести алерт';
      re.addEventListener('click', () => {
        a.state = 'active';
        a.firedAt = null;
        a.priceAtFire = null;
        if (a.dir === 'cross') a.startSide = null; /* сторона зафиксируется заново */
        saveAlerts();
        renderAlertsPanel();
        renderChart();
      });
      row.appendChild(re);
    }
    const x = el('button', 'alert-x', '✕');
    x.title = 'Удалить алерт';
    x.addEventListener('click', () => {
      state.alerts = state.alerts.filter((t) => t !== a);
      saveAlerts();
      renderAlertsPanel();
      renderChart();
    });
    row.appendChild(x);
    panel.appendChild(row);
  }
  const clr = el('button', 'btn small alerts-clear', 'Очистить сработавшие');
  clr.addEventListener('click', () => {
    state.alerts = state.alerts.filter((a) => a.state === 'active');
    saveAlerts();
    renderAlertsPanel();
  });
  panel.appendChild(clr);
}

function toggleAlertsPanel(show) {
  const panel = $('#alertsPanel');
  if (show == null) show = panel.hidden;
  if (show) {
    state.alertsUnread = 0;
    renderAlertsBadge();
  }
  panel.hidden = !show;
  renderAlertsPanel();
  if (show) loadServerRules();
}

/* форма создания алерта (ПКМ по графику подставляет цену под курсором) */
function openAlertForm(symbol, level, x, y) {
  if (!symbol) return;
  const form = $('#alertForm');
  $('#alertFormSymbol').textContent = splitSymbol(symbol).display;
  const q = state.quotes.get(symbol);
  const cur = (q && q.price != null) ? q.price : (state.lastChart ? state.lastChart.price : null);
  const priceEl = $('#alertFormPrice');
  priceEl.value = level != null ? level : (cur != null ? cur : '');
  $('#alertFormDir').value = (level != null && cur != null && level >= cur) ? 'above' : 'below';
  form.hidden = false;
  const fw = form.offsetWidth || 280;
  const fh = form.offsetHeight || 170;
  let left = (x != null ? x : window.innerWidth / 2 - fw / 2);
  let top = (y != null ? y : window.innerHeight / 2 - fh / 2);
  left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - fw - 8));
  top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - fh - 8));
  form.style.left = left + 'px';
  form.style.top = top + 'px';
  priceEl.focus();
  priceEl.select();
}

function closeAlertForm() {
  $('#alertForm').hidden = true;
}

function submitAlertForm() {
  if (!state.selected) return;
  const v = parseFloat(String($('#alertFormPrice').value).replace(',', '.'));
  if (!Number.isFinite(v)) { toast('Укажите цену уровня'); return; }
  const dir = $('#alertFormDir').value === 'above' ? 'above' : $('#alertFormDir').value === 'cross' ? 'cross' : 'below';
  state.alerts.push({
    id: Date.now() + Math.floor(Math.random() * 1000),
    symbol: state.selected,
    level: v,
    dir,
    state: 'active',
    startSide: null, /* для «пересечения» — зафиксируется при первом обновлении */
    firedAt: null,
    priceAtFire: null,
  });
  saveAlerts();
  closeAlertForm();
  toast(`🔔 Алерт создан: ${splitSymbol(state.selected).display} ${dir === 'above' ? 'выше' : dir === 'cross' ? 'пересечение' : 'ниже'} ${numFull(v)}`);
  renderChart();
}

/* ---------- Ширина колонок: перетаскивание разделителя ---------- */

const LEFT_MIN = 340;    /* минимум левой колонки */
const RIGHT_MIN = 420;   /* минимум правой (графику нужно место) */

function applyLeftWidth(w) {
  document.documentElement.style.setProperty('--left-col', Math.round(w) + 'px');
}

function clampLeftWidth(w) {
  const maxW = Math.min(1200, window.innerWidth - RIGHT_MIN - 40);
  return Math.max(LEFT_MIN, Math.min(Math.max(LEFT_MIN, maxW), w));
}

function currentLeftWidth() {
  const card = document.getElementById('watchCard');
  return card ? card.getBoundingClientRect().width : 680;
}

function initColumnResize() {
  const saved = Number(loadLS(LS_LEFT_W, 0));
  if (saved > 0) applyLeftWidth(clampLeftWidth(saved));

  const rz = document.getElementById('colResizer');
  if (!rz) return;
  let drag = null;

  rz.addEventListener('mousedown', (e) => {
    e.preventDefault();
    drag = { startX: e.clientX, startW: currentLeftWidth() };
    rz.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
  });
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const w = clampLeftWidth(drag.startW + (e.clientX - drag.startX));
    applyLeftWidth(w);
    saveLS(LS_LEFT_W, Math.round(w));
    if (state.selected && state.lastChart) renderChart(); /* график подстроился */
  });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    drag = null;
    rz.classList.remove('dragging');
    document.body.style.cursor = '';
    if (state.selected && state.lastChart) renderChart();
  });
  /* двойной клик — сброс к ширине по умолчанию */
  rz.addEventListener('dblclick', () => {
    document.documentElement.style.removeProperty('--left-col');
    saveLS(LS_LEFT_W, 0);
    if (state.selected && state.lastChart) renderChart();
  });

  /* при сужении окна не даём графику сжаться меньше минимума */
  window.addEventListener('resize', () => {
    if (window.innerWidth < 1080) return;
    const cur = currentLeftWidth();
    const clamped = clampLeftWidth(cur);
    if (Math.abs(clamped - cur) > 1) applyLeftWidth(clamped);
  });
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

/* ---------- Стакан ---------- */

let obTimer = null;

function ensureObPanel() {
  let panel = $('#obPanel');
  if (panel) return panel;
  panel = el('div', 'ob-panel');
  panel.id = 'obPanel';
  panel.hidden = true;
  panel.innerHTML = '<div class="ob-head"><span class="ob-title">Стакан</span>'
    + '<button class="ob-close" title="Закрыть">×</button></div>'
    + '<div class="ob-body"></div><div class="ob-note"></div>';
  const wrap = $('.chart-wrap');
  if (wrap) wrap.appendChild(panel);
  const close = panel.querySelector('.ob-close');
  if (close) close.addEventListener('click', (e) => { e.stopPropagation(); closeOrderBook(); });
  return panel;
}

function toggleOrderBook() {
  const panel = ensureObPanel();
  if (panel.hidden) openOrderBook();
  else closeOrderBook();
}

function openOrderBook() {
  const panel = ensureObPanel();
  if (!state.selected) return;
  panel.hidden = false;
  const btn = $('#obBtn');
  if (btn) btn.classList.add('active');
  loadOrderBook();
  clearInterval(obTimer);
  obTimer = setInterval(loadOrderBook, 4000); /* обновляем, пока панель открыта */
}

function closeOrderBook() {
  const panel = $('#obPanel');
  if (panel) panel.hidden = true;
  const btn = $('#obBtn');
  if (btn) btn.classList.remove('active');
  clearInterval(obTimer);
  obTimer = null;
}

async function loadOrderBook() {
  const panel = ensureObPanel();
  if (panel.hidden || !state.selected) return;
  const symbol = state.selected;
  try {
    const r = await fetchJSON(`/api/orderbook/${encodeURIComponent(symbol)}`);
    if (state.selected !== symbol) return; /* ответ устарел */
    renderOrderBook(r);
  } catch (err) {
    if (state.selected !== symbol) return;
    const body = panel.querySelector('.ob-body');
    body.textContent = '';
    body.appendChild(el('div', 'ob-empty', 'Стакан недоступен: ' + (err.message || 'нет данных')));
    panel.querySelector('.ob-note').textContent = '';
  }
}

function renderOrderBook(r) {
  const panel = ensureObPanel();
  const body = panel.querySelector('.ob-body');
  const note = panel.querySelector('.ob-note');
  panel.querySelector('.ob-title').textContent = `Стакан · ${splitSymbol(r.symbol).display}`;
  body.textContent = '';

  /* объём: у крипты доли монеты (0.00012) — округление до двух знаков съедало их */
  const fmtQty = (v) => {
    if (v == null) return '—';
    if (v >= 1000) return numShort(v);
    const digits = v >= 1 ? 2 : (v >= 0.01 ? 4 : 6);
    return v.toLocaleString('ru-RU', { maximumFractionDigits: digits });
  };

  const all = [...(r.bids || []), ...(r.asks || [])];
  const maxQty = Math.max(1, ...all.map((x) => x.qty || 0));

  const row = (x, cls) => {
    const d = el('div', 'ob-row ' + cls);
    const bar = el('span', 'ob-bar');
    bar.style.width = `${Math.min(100, ((x.qty || 0) / maxQty) * 100)}%`;
    d.appendChild(bar);
    d.appendChild(el('span', 'ob-price', numFull(x.price)));
    d.appendChild(el('span', 'ob-qty', fmtQty(x.qty)));
    return d;
  };

  /* аски показываем от худшего к лучшему, биды — от лучшего вниз */
  for (const a of (r.asks || []).slice().reverse()) body.appendChild(row(a, 'ask'));
  const bestAsk = r.asks && r.asks.length ? r.asks[0].price : null;
  const bestBid = r.bids && r.bids.length ? r.bids[0].price : null;
  const mid = el('div', 'ob-mid');
  mid.textContent = (bestBid != null && bestAsk != null)
    ? `спред ${numFull(bestAsk - bestBid)}`
    : (bestBid != null || bestAsk != null ? 'односторонний' : 'нет заявок');
  body.appendChild(mid);
  for (const b of (r.bids || [])) body.appendChild(row(b, 'bid'));

  if (r.trades && r.trades.length) {
    const tape = el('div', 'ob-tape');
    tape.appendChild(el('div', 'ob-tape-head', 'последние сделки'));
    for (const t of r.trades.slice(0, 12)) {
      const line = el('div', 'ob-trade ' + (t.side === 'buy' ? 'buy' : 'sell'));
      line.appendChild(el('span', 'ob-t-time', t.time || ''));
      line.appendChild(el('span', 'ob-t-price', numFull(t.price)));
      line.appendChild(el('span', 'ob-t-qty', fmtQty(t.qty)));
      tape.appendChild(line);
    }
    body.appendChild(tape);
  }
  note.textContent = r.note || '';
}

function buildRangeBar() {
  const bar = $('#rangeBar');
  bar.textContent = '';
  for (const r of RANGES) {
    const b = el('button', 'range-btn', r.label);
    b.dataset.range = r.key;
    if (r.title) b.title = r.title;
    b.addEventListener('click', () => {
      if (state.range === r.key) return;
      state.range = r.key;
      saveLS(LS_RANGE, r.key);
      hover.idx = null;
      updateRangeBar();
      loadChart();
    });
    bar.appendChild(b);
  }
  const cut = el('button', 'range-btn cut-btn', '⚡ Разрез');
  cut.id = 'cutBtn';
  cut.title = 'Технический авторазрез: тренд по EMA 20/50/100/200 и SMA 20/200, золотой крест, RSI, MACD, волатильность';
  cut.addEventListener('click', () => {
    if (state.cutOpen) hideCut();
    else showCut();
  });
  bar.appendChild(cut);

  const ob = el('button', 'range-btn', 'Стакан');
  ob.id = 'obBtn';
  ob.title = 'Стакан: для крипты — реальная глубина Binance, для МосБиржи — бид/аск и лента сделок (полный стакан ISS отдаёт по подписке)';
  ob.addEventListener('click', () => toggleOrderBook());
  bar.appendChild(ob);

  updateRangeBar();
}

function updateRangeBar() {
  $$('.range-btn').forEach((b) => {
    if (b.id === 'cutBtn' || b.id === 'obBtn') return;
    b.classList.toggle('active', b.dataset.range === state.range);
  });
}

function buildIndicatorBar() {
  const bar = $('#indBar');
  bar.textContent = '';
  bar.appendChild(el('span', 'ind-label', 'индикаторы:'));
  for (const def of INDICATOR_DEFS) {
    const b = el('button', 'ind-btn', def.label);
    b.title = def.title;
    b.dataset.ind = def.key;
    b.addEventListener('click', () => {
      state.indicators[def.key] = !state.indicators[def.key];
      saveLS(LS_INDICATORS, state.indicators);
      updateIndicatorBar();
      if (state.lastChart) renderChart();
    });
    bar.appendChild(b);
  }

  /* переключатель линии/свечей */
  bar.appendChild(el('span', 'ind-sep'));
  bar.appendChild(el('span', 'ind-label', 'график:'));
  for (const st of CHART_STYLES) {
    const b = el('button', 'ind-btn', st.label);
    b.title = st.v === 'candles' ? 'Японские свечи (OHLC)' : 'Линия по ценам закрытия';
    b.dataset.style = st.v;
    b.addEventListener('click', () => {
      if (state.chartStyle === st.v) return;
      state.chartStyle = st.v;
      saveLS(LS_CHART_STYLE, st.v);
      updateIndicatorBar();
      if (state.lastChart) renderChart();
    });
    bar.appendChild(b);
  }
  /* инструменты рисования */
  bar.appendChild(el('span', 'ind-sep'));
  bar.appendChild(el('span', 'ind-label', 'инструменты:'));
  const lineBtn = el('button', 'ind-btn tool-btn', '✏ Линия');
  lineBtn.dataset.tool = 'line';
  lineBtn.title = 'Трендовая линия: два клика по графику; линия и концы перетаскиваются, Ctrl+перетаскивание — копия. Esc — выйти';
  lineBtn.addEventListener('click', () => setDrawTool(state.drawTool === 'line' ? null : 'line'));
  bar.appendChild(lineBtn);

  const levelBtn = el('button', 'ind-btn tool-btn', '─ Уровень');
  levelBtn.dataset.tool = 'level';
  levelBtn.title = 'Горизонтальный уровень: один клик по графику; перетаскивается мышью, Ctrl+перетаскивание — копия';
  levelBtn.addEventListener('click', () => setDrawTool(state.drawTool === 'level' ? null : 'level'));
  bar.appendChild(levelBtn);

  const clrBtn = el('button', 'ind-btn', '🗑');
  clrBtn.title = 'Удалить все линии, уровни и линейку этого тикера';
  clrBtn.addEventListener('click', () => {
    if (!state.drawings) return;
    state.drawings = { lines: [], levels: [] };
    state.measures = [];
    state.measureAnchor = null;
    saveDrawings();
    renderChart();
  });
  bar.appendChild(clrBtn);

  const hideBtn = el('button', 'ind-btn', '👁 Скрыть рисунки');
  hideBtn.id = 'drawingsHideBtn';
  hideBtn.addEventListener('click', toggleDrawingsHidden);
  bar.appendChild(hideBtn);

  const measureBtn = el('button', 'ind-btn tool-btn', '📏');
  measureBtn.dataset.tool = 'measure';
  measureBtn.title = 'Измерить: два клика — рамка с процентами, дельтой и числом свечей; рамка и углы перетаскиваются, Ctrl+перетаскивание — копия, ПКМ или Delete — убрать';
  measureBtn.addEventListener('click', () => setDrawTool(state.drawTool === 'measure' ? null : 'measure'));
  bar.appendChild(measureBtn);

  const alertBtn = el('button', 'ind-btn', '🔔');
  alertBtn.title = 'Алерты по цене этого тикера';
  alertBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const q = state.quotes.get(state.selected);
    const price = (q && q.price != null) ? q.price : (state.lastChart ? state.lastChart.price : null);
    const r = alertBtn.getBoundingClientRect();
    openAlertForm(state.selected, price, r.left - 130, r.bottom + 6);
  });
  bar.appendChild(alertBtn);

  updateIndicatorBar();
}

function updateIndicatorBar() {
  const fbmaOn = !!state.indicators.fbma;
  $$('.ind-btn').forEach((b) => {
    if (b.dataset.ind) {
      b.classList.toggle('active', !!state.indicators[b.dataset.ind]);
      /* FBMA рисует собственный набор средних и заменяет обычные EMA/SMA */
      b.classList.toggle('superseded', fbmaOn && (b.dataset.ind === 'ema' || b.dataset.ind === 'sma'));
    } else if (b.dataset.style) b.classList.toggle('active', state.chartStyle === b.dataset.style);
  });
  const hideBtn = $('#drawingsHideBtn');
  if (hideBtn) {
    hideBtn.classList.toggle('active', !!state.drawingsHidden);
    hideBtn.textContent = state.drawingsHidden ? '👁 Показать рисунки' : '👁 Скрыть рисунки';
    hideBtn.title = state.drawingsHidden
      ? 'Показать линии, уровни, линейки, EMA/SMA/FBMA, дивергенции и уровни алертов'
      : 'Скрыть всё нарисованное на графике: линии, уровни, линейки, EMA/SMA/FBMA, дивергенции и уровни алертов (не удаляет их)';
  }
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

/* ---------- Управление группами ---------- */

function addGroup(name) {
  const value = String(name || '').trim();
  if (!value) { toast('Введите название группы'); return false; }
  state.userGroups.push({
    id: 'g' + Date.now() + Math.floor(Math.random() * 1000),
    name: value,
    auto: true,
    seed: null,
  });
  saveUserGroups();
  renderWatchlist();
  buildGroupsPanel();
  toast(`Группа «${value}» создана — перетащите в неё тикеры`);
  return true;
}

function autoGroupKey(symbol) {
  const cat = categoryOf(symbol);
  return AUTO_GROUPS.some((g) => g.key === cat) ? cat : 'other';
}

function buildGroupsPanel() {
  const panel = $('#groupsPanel');
  if (!panel) return;
  panel.textContent = '';

  if (state.groupMode === 'auto') {
    panel.appendChild(el('div', 'groups-panel-title', 'Разделы по классу'));
    panel.appendChild(el('div', 'groups-note', 'Разделы создаются автоматически. Можно поставить любой на паузу автообновления.'));
    const ul = el('ul', 'groups-list');
    for (const def of AUTO_GROUPS) {
      const count = state.symbols.filter((s) => autoGroupKey(s) === def.key).length;
      if (!count) continue;
      const li = el('li', 'group-row');
      li.appendChild(el('span', 'gname', def.name));
      li.appendChild(el('span', 'gcount', String(count)));
      const paused = !!(state.autoPaused && state.autoPaused.has(def.key));
      const auto = el('button', 'gact' + (paused ? '' : ' on'), paused ? '▶' : '⏸');
      auto.title = paused
        ? `Раздел «${def.name}» на паузе — включить автообновление`
        : `Автообновление раздела «${def.name}» включено — поставить на паузу`;
      auto.addEventListener('click', () => {
        if (!state.autoPaused) state.autoPaused = new Set();
        if (paused) state.autoPaused.delete(def.key);
        else state.autoPaused.add(def.key);
        saveLS(LS_AUTO_PAUSED, [...state.autoPaused]);
        renderWatchlist();
        buildGroupsPanel();
      });
      li.appendChild(auto);
      ul.appendChild(li);
    }
    if (!ul.children.length) ul.appendChild(el('li', 'groups-note', 'В списке пока нет тикеров.'));
    panel.appendChild(ul);
    return;
  }

  if (state.groupMode === 'none') {
    panel.appendChild(el('div', 'groups-panel-title', 'Группы'));
    panel.appendChild(el('div', 'groups-note', 'Группировка выключена. Включите «по классу» или «свои» в селекторе рядом.'));
    return;
  }

  panel.appendChild(el('div', 'groups-panel-title', 'Свои группы'));
  const ul = el('ul', 'groups-list');
  for (const g of state.userGroups) {
    const li = el('li', 'group-row');
    li.appendChild(el('span', 'gname', g.name));
    li.appendChild(el('span', 'gcount', String(symbolsOfGroup(g.id).length)));

    const auto = el('button', 'gact' + (g.auto !== false ? ' on' : ''), g.auto !== false ? '⏸' : '▶');
    auto.title = g.auto !== false
      ? 'Автообновление группы включено — поставить на паузу'
      : 'Группа на паузе — включить автообновление';
    auto.addEventListener('click', () => {
      g.auto = g.auto === false;
      saveUserGroups();
      renderWatchlist();
      buildGroupsPanel();
    });
    li.appendChild(auto);

    const ren = el('button', 'gact', '✎');
    ren.title = 'Переименовать группу';
    ren.addEventListener('click', () => {
      const name = window.prompt('Название группы', g.name);
      if (!name || !name.trim() || name.trim() === g.name) return;
      g.name = name.trim();
      saveUserGroups();
      renderWatchlist();
      buildGroupsPanel();
    });
    li.appendChild(ren);

    const del = el('button', 'gact', '✕');
    del.title = 'Удалить группу (тикеры останутся «Без группы»)';
    del.addEventListener('click', () => {
      let moved = 0;
      for (const s of state.symbols) {
        if (state.assign[s] === g.id) { delete state.assign[s]; moved += 1; }
      }
      state.userGroups = state.userGroups.filter((t) => t !== g);
      saveUserGroups();
      saveAssign();
      renderWatchlist();
      buildGroupsPanel();
      toast(moved
        ? `Группа «${g.name}» удалена — ${moved} тикер(ов) без группы`
        : `Группа «${g.name}» удалена`);
    });
    li.appendChild(del);
    ul.appendChild(li);
  }
  if (!state.userGroups.length) ul.appendChild(el('li', 'groups-note', 'Групп пока нет — создайте ниже.'));
  panel.appendChild(ul);

  const addRow = el('div', 'groups-add');
  const inp = el('input');
  inp.placeholder = 'Новая группа';
  const ok = el('button', 'btn small', 'Добавить');
  const submit = () => {
    if (addGroup(inp.value)) inp.value = '';
  };
  ok.addEventListener('click', submit);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
  addRow.appendChild(inp);
  addRow.appendChild(ok);
  panel.appendChild(addRow);
}

function toggleGroupsPanel(show) {
  const panel = $('#groupsPanel');
  if (!panel) return;
  if (show == null) show = panel.hidden;
  if (show) buildGroupsPanel();
  panel.hidden = !show;
}

/* ---------- Режим группировки ---------- */

function initGroupMode() {
  const saved = loadLS(LS_GROUP_MODE, 'auto');
  state.groupMode = ['auto', 'manual', 'none'].includes(saved) ? saved : 'auto';
  const collapsed = loadLS(LS_COLLAPSED, []);
  state.collapsed = new Set(Array.isArray(collapsed) ? collapsed.map(String) : []);
  const paused = loadLS(LS_AUTO_PAUSED, []);
  state.autoPaused = new Set(Array.isArray(paused) ? paused.map(String) : []);
}

function updateGroupModeUi() {
  const sel = $('#groupModeSelect');
  if (sel) sel.value = state.groupMode;
}

function setGroupMode(mode) {
  if (!['auto', 'manual', 'none'].includes(mode) || state.groupMode === mode) return;
  state.groupMode = mode;
  saveLS(LS_GROUP_MODE, mode);
  updateGroupModeUi();
  renderWatchlist();
  if (!$('#groupsPanel').hidden) buildGroupsPanel();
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

  $('#refreshBtn').addEventListener('click', () => refreshNow(true)); /* вручную — все группы */

  $('#autoColsBtn').addEventListener('click', autoFitColumns);

  $('#groupModeSelect').addEventListener('change', (e) => setGroupMode(e.target.value));

  $('#groupsBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleGroupsPanel();
  });

  $('#colsBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleColsPanel();
  });
  $('#alertsBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAlertsPanel();
  });
  $('#alertFormOk').addEventListener('click', submitAlertForm);
  $('#alertFormCancel').addEventListener('click', closeAlertForm);
  $('#alertFormPrice').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitAlertForm();
  });
  $('#ruleType').addEventListener('change', updateRuleFormVisibility);
  $('#ruleZone').addEventListener('change', () => {
    $('#ruleRsiLevel').value = $('#ruleZone').value === 'oversold' ? 30 : 70;
  });
  $('#ruleSaveBtn').addEventListener('click', () => submitRuleDialog(false));
  $('#ruleSaveTestBtn').addEventListener('click', () => submitRuleDialog(true));
  $('#ruleCancelBtn').addEventListener('click', closeRuleDialog);
  $('#ruleDeleteBtn').addEventListener('click', async () => {
    if (!editingRuleId) return;
    try {
      const base = await fetchRulesFresh();
      const next = base.filter((r) => r.id !== editingRuleId);
      if (await saveServerRules(next)) {
        closeRuleDialog();
        toast('Сценарий удалён');
      }
    } catch (err) {
      showRuleError('Не удалось удалить: ' + err.message);
    }
  });
  $('#ruleDialog').addEventListener('mousedown', (e) => {
    if (e.target === $('#ruleDialog')) closeRuleDialog();
  });
  document.addEventListener('click', (e) => {
    if (e.target && e.target.closest) {
      if (!e.target.closest('.cols-wrap')) toggleColsPanel(false);
      if (!e.target.closest('.alerts-wrap') && !e.target.closest('#ruleDialog')) toggleAlertsPanel(false);
      if (!e.target.closest('.groups-wrap')) toggleGroupsPanel(false);
      if (!e.target.closest('#alertForm')) closeAlertForm();
      if (!e.target.closest('.logo-palette') && !e.target.closest('.logo')) closeLogoPalette();
    }
  });

  $('#intervalSelect').addEventListener('change', (e) => {
    state.intervalSec = Number(e.target.value);
    saveLS(LS_INTERVAL, state.intervalSec);
    scheduleNext();
  });

  $('#closeDetail').addEventListener('click', closeDetail);

  /* подсказка «линий вне окна»: появляется, когда на тикере есть линии
     старше видимого окна; клик расширяет окно до них */
  {
    const wrap = $('#chartWrap');
    if (wrap) {
      const hint = el('button', 'chart-hint');
      hint.id = 'offViewHint';
      hint.hidden = true;
      hint.title = 'Есть нарисованные линии вне видимого окна — нажмите, чтобы показать их';
      hint.addEventListener('click', (e) => { e.stopPropagation(); expandViewToDrawings(); });
      wrap.appendChild(hint);
    }
  }

  const canvas = $('#detailChart');
  canvas.addEventListener('mousemove', (e) => {
    const g = state.chartGeom;
    if (!g) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    /* перетаскивание оси: вертикальная — масштаб цены, горизонтальная — время */
    if (state.axisDrag) {
      const ad = state.axisDrag;
      if (ad.kind === 'price') {
        const dy = ad.startY - e.clientY;
        state.priceZoom = Math.max(0.15, Math.min(8, ad.startZoom * Math.exp(dy * 0.007)));
      } else {
        const dx = e.clientX - ad.startX;
        let count = Math.round(ad.startCount * Math.exp(-dx * 0.006));
        count = Math.max(15, Math.min(ad.fullLen, count));
        state.view = count >= ad.fullLen ? null : [ad.fullLen - count, ad.fullLen];
      }
      hover.idx = null;
      renderChart();
      return;
    }

    /* перетаскивание якоря линии, всей линии или уровня */
    if (state.drawDrag) {
      applyDrawDrag(state.drawDrag, geomToData(g, mx, my));
      renderChart();
      return;
    }

    /* сдвиг графика при зажатой кнопке (когда не рисуем) */
    if (state.panning && state.lastChart) {
      const full = state.lastChart.points;
      const count = state.panning.count;
      const shift = Math.round(-(e.clientX - state.panning.startX) * (count / g.iw));
      let ni0 = state.panning.base0 + shift;
      ni0 = Math.max(0, Math.min(ni0, Math.max(0, full.length - count)));
      state.view = [ni0, ni0 + count];
      /* вертикальное перетаскивание: тянем график за мышью вверх/вниз */
      const dy = e.clientY - state.panning.startY;
      state.pricePan = state.panning.basePan + dy / g.priceH;
      renderChart();
      return;
    }

    /* подсказка курсора на осях: цена тянется вверх/вниз, время — влево/вправо */
    const ax = axisHit(g, mx, my);
    if (ax) {
      canvas.style.cursor = ax === 'price' ? 'ns-resize' : 'ew-resize';
      if (hover.idx != null || state.drawCursor) {
        hover.idx = null;
        hover.x = null;
        hover.y = null;
        state.drawCursor = null;
        renderChart();
      }
      return;
    }

    /* подсказка курсора: за что можно потянуть (линейка, линия, якорь, уровень) */
    const mTarget = state.drawingsHidden ? null : hitAnyMeasure(g, state.measures, mx, my);
    const target = state.drawingsHidden ? null : (mTarget || hitDrawing(g, state.drawings, mx, my));
    canvas.style.cursor = target
      ? ((target.kind === 'anchor' || target.kind === 'measure-anchor') ? 'grab' : 'move')
      : 'crosshair';

    let best = 0, bestD = Infinity;
    for (let i = 0; i < g.pts.length; i++) {
      const d = Math.abs(g.X(g.pts[i][0]) - mx);
      if (d < bestD) { bestD = d; best = i; }
    }
    hover.idx = best;
    hover.x = mx;
    hover.y = my;
    if (state.drawTool) state.drawCursor = geomToData(g, mx, my);
    renderChart();
  });
  canvas.addEventListener('mouseleave', () => {
    hover.idx = null;
    hover.x = null;
    hover.y = null;
    state.drawCursor = null;
    canvas.style.cursor = 'crosshair';
    if (state.chartGeom) renderChart();
  });

  /* зум колесом: окно прижато вправо — к последней свече; если отдаление
     выходит за загруженный массив, догружаем старшую историю того же ТФ */
  canvas.addEventListener('wheel', (e) => {
    if (!state.lastChart) return;
    e.preventDefault();
    const full = state.lastChart.points;
    if (full.length < 2) return;
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    const base = state.view || [0, full.length];
    const currentCount = Math.max(1, base[1] - base[0]);
    let newCount;
    if (factor > 1) {
      /* пока история грузится, серия отдалений накапливает желаемый размер */
      const fromCount = Math.max(currentCount, state.historyDesired || 0);
      newCount = Math.round(fromCount * factor);
      if (newCount > full.length && !state.historyExhausted) {
        state.historyDesired = newCount;
        if (!state.historyLoading) loadOlderHistory(newCount);
        state.view = null; /* пока показываем всё загруженное */
        hover.idx = null;
        renderChart();
        return;
      }
    } else {
      newCount = Math.round(currentCount * factor);
    }
    newCount = Math.max(15, Math.min(full.length, newCount));
    state.historyDesired = null;
    state.view = newCount >= full.length ? null : [full.length - newCount, full.length];
    hover.idx = null;
    renderChart();
  }, { passive: false });

  /* двойной клик — сброс масштаба (по оси — только этой оси) */
  canvas.addEventListener('dblclick', (e) => {
    const g = state.chartGeom;
    if (!g) return;
    const rect = canvas.getBoundingClientRect();
    const ax = axisHit(g, e.clientX - rect.left, e.clientY - rect.top);
    if (ax === 'price') {
      state.priceZoom = 1;
      state.pricePan = 0;
      renderChart();
      return;
    }
    if (ax === 'time') {
      if (state.view) {
        state.view = null;
        hover.idx = null;
        renderChart();
      }
      return;
    }
    if (state.view || (state.priceZoom || 1) !== 1 || state.pricePan) {
      state.view = null;
      state.priceZoom = 1;
      state.pricePan = 0;
      hover.idx = null;
      renderChart();
    }
  });

  /* начало сдвига или перетаскивания линии/уровня/линейки */
  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !state.chartGeom || !state.lastChart) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const g = state.chartGeom;
    state.suppressDrawClick = false;
    /* Ctrl (Cmd) + перетаскивание — копия объекта, оригинал остаётся */
    const copy = e.ctrlKey || e.metaKey;

    /* оси: цена (справа) и время (снизу) */
    const ax = axisHit(g, mx, my);
    if (ax) {
      e.preventDefault();
      const full = state.lastChart.points;
      if (ax === 'price') {
        state.axisDrag = { kind: 'price', startY: e.clientY, startZoom: state.priceZoom || 1 };
        canvas.style.cursor = 'ns-resize';
      } else {
        const base = state.view || [0, full.length];
        state.axisDrag = {
          kind: 'time',
          startX: e.clientX,
          startCount: base[1] - base[0],
          fullLen: full.length,
        };
        canvas.style.cursor = 'ew-resize';
      }
      state.suppressDrawClick = true;
      return;
    }

    /* линейка: якоря и рамка перетаскиваются даже в режиме рисования */
    const mHit = state.drawingsHidden ? null : hitAnyMeasure(g, state.measures, mx, my);
    if (mHit) {
      e.preventDefault();
      const d = geomToData(g, mx, my);
      let m = mHit.measure;
      if (copy) {
        m = { t1: m.t1, p1: m.p1, t2: m.t2, p2: m.p2 };
        state.measures.push(m);
        state.drawDrag = { kind: 'measure', measure: m, start: d, orig: { ...m } };
      } else if (mHit.kind === 'measure-anchor') {
        state.drawDrag = { kind: 'measure-anchor', measure: m, side: mHit.side };
      } else {
        state.drawDrag = {
          kind: 'measure',
          measure: m,
          start: d,
          orig: { t1: m.t1, p1: m.p1, t2: m.t2, p2: m.p2 },
        };
      }
      state.suppressDrawClick = true;
      canvas.style.cursor = 'grabbing';
      return;
    }

    const target = state.drawingsHidden ? null : hitDrawing(g, state.drawings, mx, my);
    if (target) {
      e.preventDefault();
      const d = geomToData(g, mx, my);
      if (copy) {
        if (target.kind === 'level') {
          const lv = { p: target.level.p };
          state.drawings.levels.push(lv);
          state.drawDrag = { kind: 'level', level: lv };
        } else {
          const L = { t1: target.line.t1, p1: target.line.p1, t2: target.line.t2, p2: target.line.p2 };
          state.drawings.lines.push(L);
          state.drawDrag = { kind: 'line', line: L, start: d, orig: { ...L } };
        }
      } else if (target.kind === 'anchor') {
        state.drawDrag = { kind: 'anchor', line: target.line, side: target.side };
      } else if (target.kind === 'line') {
        state.drawDrag = {
          kind: 'line',
          line: target.line,
          start: d,
          orig: { t1: target.line.t1, p1: target.line.p1, t2: target.line.t2, p2: target.line.p2 },
        };
      } else {
        state.drawDrag = { kind: 'level', level: target.level };
      }
      state.suppressDrawClick = true;
      canvas.style.cursor = 'grabbing';
      return;
    }

    /* при активном инструменте рисования пустое место — это новый объект */
    if (state.drawTool) return;

    const full = state.lastChart.points;
    const base = state.view || [0, full.length];
    state.panning = {
      startX: e.clientX,
      startY: e.clientY,
      base0: base[0],
      basePan: state.pricePan || 0,
      count: Math.min(base[1] - base[0], full.length),
    };
    canvas.classList.add('panning');
  });
  window.addEventListener('mouseup', () => {
    if (state.axisDrag) {
      state.axisDrag = null;
      canvas.style.cursor = 'crosshair';
    }
    if (state.drawDrag) {
      /* новое положение сохраняем в localStorage */
      state.drawDrag = null;
      saveDrawings();
      canvas.style.cursor = 'crosshair';
    }
    if (state.panning) {
      state.panning = null;
      canvas.classList.remove('panning');
    }
  });

  /* клик в режиме рисования — якорь линии / уровень */
  canvas.addEventListener('click', (e) => {
    if (state.suppressDrawClick) {
      state.suppressDrawClick = false;
      return;
    }
    if (!state.drawTool || !state.chartGeom) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (axisHit(state.chartGeom, mx, my)) return;
    const d = geomToData(state.chartGeom, mx, my);
    if (state.drawTool === 'measure') {
      if (state.measureAnchor) {
        state.measures.push({
          t1: state.measureAnchor.t, p1: state.measureAnchor.p,
          t2: d.t, p2: d.p,
        });
        state.measureAnchor = null;
        toast('Линейка создана · Ctrl+перетаскивание — копия, ПКМ или Delete — убрать');
      } else {
        state.measureAnchor = { t: d.t, p: d.p };
      }
      renderChart();
      return;
    }
    if (state.drawTool === 'level') {
      state.drawings.levels.push({ p: d.p });
      saveDrawings();
      state.drawCursor = null;
      renderChart();
      toast('Уровень добавлен · Ctrl+перетаскивание — копия · ПКМ или Delete — удалить');
      return;
    }
    state.drawPts.push({ t: d.t, p: d.p });
    if (state.drawPts.length >= 2) {
      state.drawings.lines.push({
        t1: state.drawPts[0].t, p1: state.drawPts[0].p,
        t2: state.drawPts[1].t, p2: state.drawPts[1].p,
      });
      state.drawPts = [];
      saveDrawings();
      toast('Линия построена · Ctrl+перетаскивание — копия · ПКМ или Delete — удалить');
    }
    renderChart();
  });

  /* правый клик рядом с линией/уровнем — удалить */
  canvas.addEventListener('contextmenu', (e) => {
    const g = state.chartGeom;
    if (!g || !state.drawings) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    /* ПКМ по линейке — убрать её */
    const mHit = state.drawingsHidden ? null : hitAnyMeasure(g, state.measures, px, py);
    if (mHit) {
      state.measures = state.measures.filter((m) => m !== mHit.measure);
      state.measureAnchor = null;
      state.suppressDrawClick = false;
      renderChart();
      return;
    }
    let best = null, bestD = 9;
    if (!state.drawingsHidden) {
      state.drawings.levels.forEach((lv, i) => {
        const d = Math.abs(g.Yp(lv.p) - py);
        if (py >= g.priceTop && py <= g.priceTop + g.priceH && d < bestD) {
          bestD = d;
          best = { kind: 'levels', i };
        }
      });
      state.drawings.lines.forEach((L, i) => {
        const d = distToLine(g, L, px, py);
        if (d < bestD) { bestD = d; best = { kind: 'lines', i }; }
      });
      state.alerts.forEach((a) => {
        if (a.symbol !== state.selected) return;
        const d = Math.abs(g.Yp(a.level) - py);
        if (py >= g.priceTop && py <= g.priceTop + g.priceH && d < bestD) {
          bestD = d;
          best = { kind: 'alert', alert: a };
        }
      });
    }
    if (best && best.kind === 'alert') {
      /* ПКМ рядом с уровнем алерта — удалить его */
      state.alerts = state.alerts.filter((t) => t !== best.alert);
      saveAlerts();
      renderChart();
      return;
    }
    if (!best) {
      /* ПКМ по пустому месту графика — быстрый алерт по этой цене */
      const d = geomToData(g, px, py);
      openAlertForm(state.selected, d.p, e.clientX, e.clientY);
      return;
    }
    state.drawings[best.kind].splice(best.i, 1);
    saveDrawings();
    renderChart();
  });

  window.addEventListener('resize', () => {
    if (state.selected && state.lastChart) renderChart();
  });

  /* правая колонка тянется за высотой окна: если контейнер графика поменял
     размер (догрузились шрифты, открыли/закрыли «Разрез», потянули окно) —
     канвас должен подстроиться под новую высоту */
  if (typeof ResizeObserver === 'function') {
    const wrap = $('#chartWrap');
    if (wrap) {
      let raf = 0;
      new ResizeObserver(() => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          if (!state.selected || !state.lastChart) return;
          const g = state.chartGeom;
          if (!g || Math.abs(g.H - wrap.clientHeight) > 1) renderChart();
        });
      }).observe(wrap);
    }
  }

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const editable = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
      || t.tagName === 'SELECT' || t.isContentEditable);
    if (e.key === 'Delete') {
      if (editable) return;
      if (!$('#alertForm').hidden || !$('#ruleDialog').hidden) return;
      if (hover.x != null && hover.y != null && state.drawings && !state.drawingsHidden) {
        if (deleteDrawingAt(hover.x, hover.y)) e.preventDefault();
      }
      return;
    }
    if (e.key === 'Escape') {
      if (!$('#alertForm').hidden) closeAlertForm();
      if (!$('#ruleDialog').hidden) closeRuleDialog();
      else if (state.drawTool) setDrawTool(null);
      else if (!$('#suggestList').hidden) hideSuggest();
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
  /* одноразовое пополнение списка новыми подходящими тикерами (не перетирает
     ручные правки: добавляем только отсутствующие, флаг в localStorage) */
  if (Number(loadLS(LS_WATCHLIST_REV, 0)) < 4) {
    for (const s of SUGGESTED_SYMBOLS) {
      if (!symbols.includes(s)) symbols.push(s);
    }
    saveLS(LS_WATCHLIST_REV, 4);
    saveLS(LS_SYMBOLS, symbols);
  }
  state.symbols = symbols;

  let iv = Number(loadLS(LS_INTERVAL, 15));
  if (!INTERVALS.some((i) => i.v === iv)) iv = 15;
  state.intervalSec = iv;

  let rng = loadLS(LS_RANGE, DEFAULT_RANGE);
  if (!RANGES.some((x) => x.key === rng)) rng = DEFAULT_RANGE;
  state.range = rng;

  const savedInd = loadLS(LS_INDICATORS, null);
  if (savedInd && typeof savedInd === 'object') {
    for (const k of Object.keys(state.indicators)) {
      if (typeof savedInd[k] === 'boolean') state.indicators[k] = savedInd[k];
    }
  }

  const savedStyle = loadLS(LS_CHART_STYLE, 'candles');
  state.chartStyle = savedStyle === 'line' || savedStyle === 'candles' ? savedStyle : 'candles';
  state.drawingsHidden = !!loadLS(LS_DRAWINGS_HIDDEN, false);

  const savedAlerts = loadLS(LS_ALERTS, []);
  state.alerts = Array.isArray(savedAlerts)
    ? savedAlerts.filter((a) => a && a.symbol && typeof a.level === 'number')
    : [];
  state.alertsUnread = state.alerts.filter((a) => a.state === 'fired').length;
  renderAlertsBadge();

  const savedLogoColors = loadLS(LS_LOGO_COLORS, {});
  state.logoColors = (savedLogoColors && typeof savedLogoColors === 'object' && !Array.isArray(savedLogoColors))
    ? savedLogoColors
    : {};

  initUserGroups();
  initGroupMode();

  buildIntervalSelect();
  buildRangeBar();
  buildIndicatorBar();
  buildChips();
  initColumns();
  initColumnWidths();
  initColumnResize();
  updateGroupModeUi();
  renderTableHead();
  bindEvents();
  initNotifications();
  renderWatchlist();
  refreshNow(true); /* старт — обновляем всё, дальше таймер только активные группы */
  setInterval(tick, 1000);
}

document.addEventListener('DOMContentLoaded', init);

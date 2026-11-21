#!/usr/bin/env node
/**
 * Stocks App — сервер без зависимостей.
 *
 * Источники данных:
 *   • Yahoo Finance — акции/индексы/крипто всего мира (query1.finance.yahoo.com);
 *   • МосБиржа — официальный публичный MOEX ISS (iss.moex.com, без ключа);
 *   • СПБ Биржа — публичный API сайта spbexchange.ru
 *     (/api/reader/marketdata/default/eqf|rus — все инструменты с котировками,
 *      /api/listing/v1/instruments/{eng|ru}/list — поиск).
 *
 * Формат тикеров:  AAPL  |  MOEX:SBER  |  SPB:AAPL
 *   Без префикса — Yahoo; если тикер там не найден, автоматически
 *   пробуется МосБиржа и СПБ Биржа (в ответе поле resolved).
 *
 * Точки графиков: [ts, close, volume, open, high, low].
 *
 * Если источник недоступен — API отвечает ошибкой (503), график не строится,
 * в списке наблюдения тикер помечается как недоступный. Фейковых цен нет.
 *
 * TLS: у spbexchange.ru сертификаты российского НУЦ, которых нет в
 * стандартных хранилищах Node, поэтому для этого домена проверка
 * сертификата отключена (передаются только публичные котировки).
 *
 * Запуск: node server.js   (порт/хост: PORT / HOST)
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const REQUEST_TIMEOUT_MS = 9_000;
const MAX_SYMBOLS = 30;

/* кэши */
const yahooQuoteCache = new Map(); // ticker -> { at, data }
const moexListCache = new Map();   // board -> { at, bySecid }
const moexSparkCache = new Map();   // ticker -> { at, points }
const spbListCache = new Map();     // 'eqf' | 'rus' -> { at, byTicker }

const YF_QUOTE_TTL = 10_000;
const MOEX_LIST_TTL = 10_000;
const MOEX_SPARK_TTL = 60_000;
const SPB_LIST_TTL = 15_000;

/* диапазоны графиков; 4h собирается агрегацией часовых свечей */
const RANGES = ['1d', '1h', '4h', '1mo', '6mo', '1y', '1w', '5y'];
const YF_RANGE = {
  '1d': { range: '1d', interval: '5m' },
  '1h': { range: '1mo', interval: '1h' },
  '4h': { range: '3mo', interval: '1h' },
  '1w': { range: '2y', interval: '1wk' },
  '1mo': { range: '1mo', interval: '1d' },
  '6mo': { range: '6mo', interval: '1d' },
  '1y': { range: '1y', interval: '1d' },
  '5y': { range: '5y', interval: '1wk' },
};
const MOEX_RANGE = {
  '1d': { interval: '10', label: '10m', days: null },
  '1h': { interval: '60', label: '1h', days: 20 },
  '4h': { interval: '60', label: '4h', days: 45 },
  '1w': { interval: '7', label: '1wk', days: 760 },
  '1mo': { interval: '24', label: '1d', days: 35 },
  '6mo': { interval: '24', label: '1d', days: 195 },
  '1y': { interval: '24', label: '1d', days: 380 },
  '5y': { interval: '31', label: '1mo', days: 1900 },
};

function log(...args) {
  console.log(`[${new Date().toLocaleTimeString('ru-RU')}]`, ...args);
}

function round2(v) { return Math.round(v * 100) / 100; }

function numOrNull(v) {
  if (v == null || v === '' || v === '-') return null;
  const n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function notFoundErr(msg) {
  const e = new Error(msg);
  e.code = 'NOT_FOUND';
  return e;
}

function httpErr(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/* ================================================================
 *  Символы:  AAPL | MOEX:SBER | SPB:AAPL
 * ================================================================ */

function parseSymbol(raw) {
  const s = String(raw || '').trim().toUpperCase();
  const m = /^(MOEX|SPB):(.+)$/.exec(s);
  if (m) return { source: m[1], ticker: m[2].trim() };
  return { source: 'YF', ticker: s };
}

/* ================================================================
 *  HTTP-клиент
 * ================================================================ */

function getJSON(target, opts = {}) {
  const timeoutMs = opts.timeoutMs || REQUEST_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const req = https.request(
      target,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (stocks-app)', Accept: 'application/json' },
        timeout: timeoutMs,
        rejectUnauthorized: !opts.insecure, // spbexchange.ru — сертификаты НУЦ
      },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          const err = new Error(`HTTP ${res.statusCode} от ${target.hostname}`);
          if (res.statusCode === 404) err.code = 'NOT_FOUND';
          reject(err);
          return;
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try { resolve(JSON.parse(raw)); }
          catch { reject(new Error('Некорректный JSON от ' + target.hostname)); }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Таймаут запроса к ' + target.hostname)));
    req.on('error', reject);
    req.end();
  });
}

function downsample(points, max) {
  if (points.length <= max) return points;
  const stride = Math.ceil(points.length / max);
  return points.filter((_, i) => i % stride === 0 || i === points.length - 1);
}

/** Агрегация свечей в 4-часовые бакеты с границами по МСК: [ts, close, volume, open, high, low]. */
function aggregate4h(points) {
  const B = 4 * 3600 * 1000;
  const MSK = 3 * 3600 * 1000;
  const out = [];
  let cur = null;
  let key = null;
  for (const p of points) {
    const k = Math.floor((p[0] + MSK) / B);
    if (cur && k === key) {
      cur[1] = p[1]; /* close последней свечи бакета */
      cur[2] = (cur[2] != null ? cur[2] : 0) + (p[2] != null ? p[2] : 0);
      if (p[3] != null) cur[3] = cur[3] != null ? cur[3] : p[3];
      if (p[4] != null) cur[4] = Math.max(cur[4] != null ? cur[4] : p[4], p[4]);
      if (p[5] != null) cur[5] = Math.min(cur[5] != null ? cur[5] : p[5], p[5]);
    } else {
      if (cur) out.push(cur);
      key = k;
      cur = [
        p[0],
        p[1],
        p[2] != null ? p[2] : null,
        p[3] != null ? p[3] : null,
        p[4] != null ? p[4] : null,
        p[5] != null ? p[5] : null,
      ];
    }
  }
  if (cur) out.push(cur);
  return out;
}

/* ================================================================
 *  Yahoo Finance
 * ================================================================ */

function yfChartUrl(symbol, range, interval) {
  const params = new URLSearchParams({
    range, interval, includePrePost: 'false', events: 'div,splits',
  });
  return new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${params}`);
}

function parseYfChart(json) {
  const chart = json && json.chart;
  if (!chart || !Array.isArray(chart.result) || chart.result.length === 0) {
    throw notFoundErr((chart && chart.error && chart.error.description) || 'Yahoo вернул пустой ответ');
  }
  const result = chart.result[0];
  const meta = result.meta || {};
  const stamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = ((result.indicators || {}).quote || [])[0] || {};
  const closes = quote.close || [];
  const vols = quote.volume || [];
  const opens = quote.open || [];
  const highs = quote.high || [];
  const lows = quote.low || [];
  const points = [];
  for (let i = 0; i < stamps.length; i++) {
    if (closes[i] == null) continue;
    points.push([
      stamps[i] * 1000,
      closes[i],
      vols[i] != null ? vols[i] : null,
      opens[i] != null ? opens[i] : null,
      highs[i] != null ? highs[i] : null,
      lows[i] != null ? lows[i] : null,
    ]);
  }
  return { meta, points };
}

/** Китайские тикеры: суффиксы бирж + ADR на США + бумаги СПБ (HKD). */
const CHINA_TICKERS = new Set([
  'BABA', 'BIDU', 'JD', 'PDD', 'NTES', 'NIO', 'XPEV', 'LI', 'BILI', 'TCOM',
  'TME', 'QFIN', 'FUTU', 'VIPS', 'ZTO', 'DQ', 'HTHT', 'EDU', 'TAL', 'YUMC',
  'BEKE', 'IQ', 'HSAI', 'BZ', 'GDS',
]);

function isChinaTicker(ticker, meta) {
  const t = String(ticker).toUpperCase();
  if (/\.(SS|SZ|HK)$/.test(t)) return true;
  if (CHINA_TICKERS.has(t)) return true;
  const ex = String((meta && (meta.fullExchangeName || meta.exchangeName)) || '').toLowerCase();
  return ex.includes('shanghai') || ex.includes('shenzhen') || ex.includes('hkse') || ex.includes('hong kong');
}

/** Категория инструмента Yahoo для группировки списка наблюдения. */
function yfCategory(instrumentType) {
  const t = String(instrumentType || '').toUpperCase();
  if (t.includes('CRYPTO')) return 'crypto';
  if (t === 'INDEX') return 'index';
  if (t === 'FUTURE') return 'commodity';
  if (t === 'CURRENCY') return 'other';
  return 'america';
}

async function yahooQuote(ticker) {
  const cached = yahooQuoteCache.get(ticker);
  if (cached && Date.now() - cached.at < YF_QUOTE_TTL) return cached.data;

  const { meta, points } = parseYfChart(await getJSON(yfChartUrl(ticker, '1d', '5m')));
  const price = meta.regularMarketPrice != null
    ? meta.regularMarketPrice
    : (points.length ? points[points.length - 1][1] : null);
  const previousClose = meta.chartPreviousClose != null
    ? meta.chartPreviousClose
    : (meta.previousClose != null ? meta.previousClose : null);
  if (price == null) throw notFoundErr('Yahoo не вернул цену');

  let category = yfCategory(meta.instrumentType);
  if (category === 'america' && isChinaTicker(ticker, meta)) category = 'china';

  const data = {
    source: 'YF',
    notFound: false,
    symbol: ticker,
    category,
    name: meta.longName || meta.shortName || ticker,
    fullName: meta.longName || meta.shortName || ticker,
    exchange: meta.fullExchangeName || meta.exchangeName || '',
    currency: meta.currency || 'USD',
    price,
    previousClose,
    change: previousClose != null ? round2(price - previousClose) : null,
    changePercent: previousClose ? round2(((price - previousClose) / previousClose) * 100) : null,
    dayHigh: meta.regularMarketDayHigh != null ? meta.regularMarketDayHigh : null,
    dayLow: meta.regularMarketDayLow != null ? meta.regularMarketDayLow : null,
    volume: meta.regularMarketVolume != null ? meta.regularMarketVolume : null,
    marketTime: meta.regularMarketTime ? meta.regularMarketTime * 1000 : Date.now(),
    spark: downsample(points, 60),
  };
  yahooQuoteCache.set(ticker, { at: Date.now(), data });
  return data;
}

async function yahooHistory(ticker, range) {
  const cfg = YF_RANGE[range] || YF_RANGE['1mo'];
  const { meta, points } = parseYfChart(await getJSON(yfChartUrl(ticker, cfg.range, cfg.interval)));
  return {
    points,
    currency: meta.currency || 'USD',
    name: meta.longName || meta.shortName || ticker,
    exchange: meta.fullExchangeName || meta.exchangeName || '',
    price: meta.regularMarketPrice != null ? meta.regularMarketPrice : null,
    previousClose: meta.previousClose != null ? meta.previousClose
      : (meta.chartPreviousClose != null ? meta.chartPreviousClose : null),
    dayHigh: meta.regularMarketDayHigh != null ? meta.regularMarketDayHigh : null,
    dayLow: meta.regularMarketDayLow != null ? meta.regularMarketDayLow : null,
    volume: meta.regularMarketVolume != null ? meta.regularMarketVolume : null,
  };
}

async function yahooSearch(q) {
  const url = new URL(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&listsCount=0`);
  const json = await getJSON(url);
  return ((json && json.quotes) || [])
    .filter((it) => it && it.symbol)
    .map((it) => ({
      symbol: it.symbol,
      name: it.shortname || it.shortName || it.longname || it.longName || it.symbol,
      exchange: it.exchDisp || it.exchange || '',
      type: it.quoteType || it.typeDisp || '',
    }));
}

/* ================================================================
 *  МосБиржа — MOEX ISS
 * ================================================================ */

const MOEX_BOARDS = [
  { kind: 'shares', board: 'TQBR', market: 'shares' },
  { kind: 'shares', board: 'TQTF', market: 'shares' },
  { kind: 'index', board: 'SNDX', market: 'index' },
];

function issUrl(p) { return new URL('https://iss.moex.com' + p); }

/** ISS отдаёт данные «колонками» — превращаем в объекты. */
function zipIss(block) {
  if (!block || !Array.isArray(block.columns)) return [];
  const cols = block.columns;
  return (block.data || []).map((row) => {
    const o = {};
    for (let i = 0; i < cols.length; i++) o[cols[i]] = row[i];
    return o;
  });
}

async function moexBoardList(b) {
  const cached = moexListCache.get(b.board);
  if (cached && Date.now() - cached.at < MOEX_LIST_TTL) return cached.bySecid;
  const url = issUrl(`/iss/engines/stock/markets/${b.kind}/boards/${b.board}/securities.json?iss.meta=off&iss.only=securities,marketdata`);
  const json = await getJSON(url);
  const secs = zipIss(json.securities);
  const mdBy = new Map(zipIss(json.marketdata).map((m) => [m.SECID, m]));
  const bySecid = new Map();
  for (const s of secs) bySecid.set(s.SECID, { s, md: mdBy.get(s.SECID) || {}, board: b });
  moexListCache.set(b.board, { at: Date.now(), bySecid });
  return bySecid;
}

async function moexFind(ticker) {
  for (const b of MOEX_BOARDS) {
    const list = await moexBoardList(b).catch(() => null);
    if (!list) continue;
    const item = list.get(ticker);
    if (item) return item;
  }
  return null;
}

function parseMoexTime(s) {
  if (!s) return Date.now();
  const t = Date.parse(String(s).replace(' ', 'T') + '+03:00');
  return Number.isFinite(t) ? t : Date.now();
}

/** Последний торговый день (сб/вс откатываем к пятнице). */
function lastTradingDay() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const dow = d.getDay();
  if (dow === 6) d.setDate(d.getDate() - 1);
  else if (dow === 0) d.setDate(d.getDate() - 2);
  return d;
}

function fmtYmd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Кандидаты дат для «1Д»: сегодня, последний полный день, подальше (праздники). */
function moexDayCandidates() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const out = [new Date(today)];
  const ltd = lastTradingDay();
  if (ltd.getTime() !== today.getTime()) out.push(ltd);
  for (const off of [4, 8]) {
    const d = new Date(today);
    d.setDate(d.getDate() - off);
    out.push(d);
  }
  const seen = new Set();
  return out.filter((d) => {
    const k = fmtYmd(d);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const MOEX_CANDLE_MAP = (r) => [
  parseMoexTime(r.begin),
  Number(r.close),
  numOrNull(r.volume),
  Number(r.open),
  Number(r.high),
  Number(r.low),
];

/** Оценка числа свечей МосБиржи в торговый день — для разбиения на окна. */
const MOEX_PER_DAY = { '1': 595, '10': 100, '60': 17, '24': 1, '7': 5 / 7, '31': 5 / 30 };

function daysAgo(n) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return d;
}

/**
 * Окна запросов [start, end] (в днях назад от сегодня), отсортированные от старых
 * к новым, такие чтобы каждый запрос вмещался в лимит ISS ~500 свечей.
 */
function moexCandleWindows(days, interval) {
  const perDay = MOEX_PER_DAY[interval] || 1;
  const windowDays = Math.max(1, Math.floor(450 / perDay));
  const out = [];
  let start = days;
  while (start > 0) {
    const end = Math.max(0, start - windowDays);
    out.push({ start, end });
    start = end;
  }
  return out;
}

/** Свечи МосБиржи: точки [ts, close, volume, open, high, low]. */
async function moexCandles(ticker, range) {
  const cfg = MOEX_RANGE[range] || MOEX_RANGE['1mo'];

  /* --- внутридневной «1Д»: один торговый день --- */
  if (cfg.days == null) {
    const cand = moexDayCandidates();
    for (const from of cand) {
      const url = issUrl(`/iss/engines/stock/markets/shares/securities/${encodeURIComponent(ticker)}/candles.json?iss.meta=off&interval=${cfg.interval}&from=${fmtYmd(from)}`);
      const json = await getJSON(url);
      const rows = zipIss(json.candles);
      if (rows.length) return rows.map(MOEX_CANDLE_MAP);
    }
    for (const from of cand.slice(0, 2)) {
      const url = issUrl(`/iss/engines/stock/markets/index/boards/SNDX/securities/${encodeURIComponent(ticker)}/candles.json?iss.meta=off&interval=${cfg.interval}&from=${fmtYmd(from)}`);
      const json = await getJSON(url);
      const rows = zipIss(json.candles);
      if (rows.length) return rows.map(MOEX_CANDLE_MAP);
    }
    return [];
  }

  /* --- диапазонные: окнами, т.к. ISS отдаёт не больше 500 свечей за запрос --- */
  const windows = moexCandleWindows(cfg.days, cfg.interval);
  const paths = [
    `/iss/engines/stock/markets/shares/securities/${encodeURIComponent(ticker)}/candles.json`,
    `/iss/engines/stock/markets/index/boards/SNDX/securities/${encodeURIComponent(ticker)}/candles.json`,
  ];
  for (const base of paths) {
    const all = [];
    const seen = new Set();
    for (const w of windows) {
      const url = issUrl(`${base}?iss.meta=off&interval=${cfg.interval}&from=${fmtYmd(daysAgo(w.start))}&till=${fmtYmd(daysAgo(w.end))}`);
      const json = await getJSON(url);
      for (const r of zipIss(json.candles)) {
        const p = MOEX_CANDLE_MAP(r);
        if (!seen.has(p[0])) { seen.add(p[0]); all.push(p); }
      }
    }
    /* окна идут от старых к новым — порядок уже хронологический */
    if (all.length) return all;
  }
  return [];
}

async function moexSpark(ticker) {
  const cached = moexSparkCache.get(ticker);
  if (cached && Date.now() - cached.at < MOEX_SPARK_TTL) return cached.points;
  let points = downsample(await moexCandles(ticker, '1d'), 60);
  /* сессия только началась (мало свечей) — показываем последний полный день */
  if (points.length < 5) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const from = lastTradingDay();
    if (fmtYmd(from) !== fmtYmd(today)) {
      const url = issUrl(`/iss/engines/stock/markets/shares/securities/${encodeURIComponent(ticker)}/candles.json?iss.meta=off&interval=10&from=${fmtYmd(from)}`);
      const json = await getJSON(url).catch(() => null);
      const rows = json ? zipIss(json.candles) : [];
      if (rows.length > points.length) {
        points = downsample(rows.map((r) => [parseMoexTime(r.begin), Number(r.close), numOrNull(r.volume)]), 60);
      }
    }
  }
  moexSparkCache.set(ticker, { at: Date.now(), points });
  return points;
}

async function moexQuote(ticker) {
  ticker = String(ticker).toUpperCase();
  const item = await moexFind(ticker);
  if (!item) throw notFoundErr('Тикер не найден на МосБирже');
  const { s, md, board } = item;
  const isIndex = board.kind === 'index';

  let price, previousClose, change, changePercent, dayHigh, dayLow, volume;
  if (isIndex) {
    price = numOrNull(md.CURRENTVALUE) != null ? numOrNull(md.CURRENTVALUE) : numOrNull(md.LASTVALUE);
    change = numOrNull(md.LASTCHANGE);
    changePercent = numOrNull(md.LASTCHANGEPRC);
    previousClose = price != null && change != null ? round2(price - change) : null;
    dayHigh = numOrNull(md.HIGH);
    dayLow = numOrNull(md.LOW);
    volume = null;
  } else {
    previousClose = numOrNull(s.PREVPRICE);
    price = numOrNull(md.LAST) != null ? numOrNull(md.LAST)
      : (numOrNull(md.CLOSEPRICE) != null ? numOrNull(md.CLOSEPRICE) : previousClose);
    const hasTrades = numOrNull(md.LAST) != null;
    change = price != null && previousClose != null ? round2(price - previousClose) : null;
    changePercent = change != null && previousClose ? round2((change / previousClose) * 100) : null;
    dayHigh = hasTrades ? numOrNull(md.HIGH) : null;
    dayLow = hasTrades ? numOrNull(md.LOW) : null;
    volume = hasTrades ? numOrNull(md.VOLTODAY) : null;
  }
  if (price == null) throw notFoundErr('МосБиржа не вернула цену');

  const spark = await moexSpark(ticker).catch(() => []);
  return {
    source: 'MOEX',
    notFound: false,
    symbol: 'MOEX:' + ticker,
    category: isIndex ? 'index' : 'russia',
    name: s.SHORTNAME || s.SECNAME || ticker,
    fullName: s.SECNAME || s.SHORTNAME || ticker,
    exchange: 'МосБиржа',
    currency: isIndex ? null : 'RUB',
    price,
    previousClose,
    change,
    changePercent,
    dayHigh,
    dayLow,
    volume,
    marketTime: md.SYSTIME ? parseMoexTime(md.SYSTIME) : Date.now(),
    spark,
  };
}

async function moexHistory(ticker, range) {
  const points = await moexCandles(ticker, range);
  let meta = {};
  try { meta = await moexQuote(ticker); }
  catch (err) { if (err.code === 'NOT_FOUND') throw err; }
  return {
    points,
    currency: meta.currency != null ? meta.currency : 'RUB',
    name: meta.fullName || meta.name || ticker,
    exchange: 'МосБиржа',
    price: meta.price != null ? meta.price : null,
    previousClose: meta.previousClose != null ? meta.previousClose : null,
    dayHigh: meta.dayHigh != null ? meta.dayHigh : null,
    dayLow: meta.dayLow != null ? meta.dayLow : null,
    volume: meta.volume != null ? meta.volume : null,
  };
}

/**
 * Поиск МосБиржи: запрос ISS по коду + локальный поиск по коду
 * и названию в кэше бордов (ловит индексы вида IMOEX2 с типом
 * stock_index_eq, которые не проходит фильтр типов ISS).
 */
async function moexSearch(q) {
  const out = [];
  const seen = new Set();
  const nq = String(q).trim().toLowerCase();

  const push = (secid, name, type) => {
    const symbol = 'MOEX:' + secid;
    if (seen.has(symbol)) return;
    seen.add(symbol);
    out.push({ symbol, name, exchange: 'МосБиржа', type });
  };

  /* 1) поиск ISS */
  try {
    const json = await getJSON(issUrl(`/iss/securities.json?q=${encodeURIComponent(q)}&iss.meta=off`));
    for (const r of zipIss(json.securities)) {
      const t = String(r.type || '');
      const okType = MOEX_SEARCH_TYPES.has(t)
        || t.startsWith('exchange_traded_fund')
        || (t.startsWith('stock_index') && !t.endsWith('_pf'));
      if (!okType || r.is_traded === 0) continue;
      push(r.secid, r.shortname || r.name || r.secid, t);
      if (out.length >= 6) return out;
    }
  } catch { /* сеть — попробуем локально */ }

  /* 2) локальный поиск по коду и названию */
  if (nq) {
    const uq = nq.toUpperCase();
    for (const b of MOEX_BOARDS) {
      const list = await moexBoardList(b).catch(() => null);
      if (!list) continue;
      for (const [secid, { s }] of list) {
        const nm = String(s.SHORTNAME || '').toLowerCase();
        const fn = String(s.SECNAME || '').toLowerCase();
        if (secid.toUpperCase().includes(uq) || nm.includes(nq) || fn.includes(nq)) {
          push(secid, s.SHORTNAME || s.SECNAME || secid, b.kind === 'index' ? 'stock_index' : 'common_share');
          if (out.length >= 6) return out;
        }
      }
    }
  }
  return out;
}

const MOEX_SEARCH_TYPES = new Set(['common_share', 'preferred_share', 'depositary_receipt', 'stock_index']);

/* ================================================================
 *  СПБ Биржа — публичный API сайта
 * ================================================================ */

const SPB_API = 'https://spbexchange.ru/api';

function spbNum(v) {
  if (v == null) return null;
  const s = String(v).replace(/\u00a0/g, '').replace(/\s/g, '').replace(',', '.').trim();
  if (!s || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function spbPct(v) {
  const n = spbNum(v);
  return n != null ? round2(n) : null;
}

async function spbList(kind) { // 'eqf' | 'rus'
  const cached = spbListCache.get(kind);
  if (cached && Date.now() - cached.at < SPB_LIST_TTL) return cached.byTicker;
  const json = await getJSON(new URL(`${SPB_API}/reader/marketdata/default/${kind}`), { insecure: true, timeoutMs: 15_000 });
  const byTicker = new Map();
  for (const r of Array.isArray(json) ? json : []) {
    if (r && r.srtsCode) byTicker.set(String(r.srtsCode).trim().toUpperCase(), r);
  }
  spbListCache.set(kind, { at: Date.now(), byTicker });
  return byTicker;
}

async function spbFind(ticker) {
  for (const kind of ['eqf', 'rus']) {
    const list = await spbList(kind).catch(() => null);
    if (!list) continue;
    const row = list.get(ticker);
    if (row) return { row, kind };
  }
  return null;
}

async function spbQuote(ticker) {
  ticker = String(ticker).toUpperCase();
  const found = await spbFind(ticker);
  if (!found) throw notFoundErr('Тикер не найден на СПБ Бирже');
  const { row, kind } = found;
  const price = spbNum(row.currentPrice);
  const changePercent = spbPct(row.diffCurClose);
  let previousClose = null;
  let change = null;
  if (price != null && changePercent != null) {
    previousClose = round2(price / (1 + changePercent / 100));
    change = round2(price - previousClose);
  }
  return {
    source: 'SPB',
    priceSource: 'SPB',
    notFound: false,
    symbol: 'SPB:' + ticker,
    kind,
    category: kind === 'rus'
      ? 'russia'
      : ((row.currPrice === 'HKD' || CHINA_TICKERS.has(ticker)) ? 'china' : 'america'),
    name: row.fullnameRu || ticker,
    fullName: row.fullnameRu || ticker,
    exchange: 'СПБ Биржа',
    currency: row.currPrice || null,
    price,
    previousClose,
    change,
    changePercent,
    dayHigh: price != null ? spbNum(row.maxPriceAggr) : null,
    dayLow: price != null ? spbNum(row.minPriceAggr) : null,
    volume: price != null ? spbNum(row.volumeTotalAggr) : null,
    marketTime: Date.now(),
    spark: [],
  };
}

/**
 * Полная котировка СПБ: если сделок на СПБ нет (выходной/начало дня),
 * цена берётся с МосБиржи (рос. бумаги) или Yahoo (иностранные) —
 * та же бумага, помечается priceSource.
 */
async function spbQuoteFull(ticker) {
  const base = await spbQuote(ticker);
  if (base.price != null) {
    base.spark = await spbFallbackSpark(ticker, base.kind).catch(() => base.spark);
    return base;
  }
  try {
    if (base.kind === 'rus') {
      const mq = await moexQuote(ticker);
      return {
        ...mq,
        symbol: 'SPB:' + ticker,
        source: 'SPB',
        priceSource: 'MOEX',
        exchange: 'СПБ Биржа',
        name: base.name,
        fullName: base.fullName,
        note: 'На СПБ сделок ещё нет — показаны данные МосБиржи',
      };
    }
    const yq = await yahooQuote(ticker);
    return {
      ...yq,
      symbol: 'SPB:' + ticker,
      source: 'SPB',
      priceSource: 'YF',
      exchange: 'СПБ Биржа',
      note: 'На СПБ сделок ещё нет — показаны данные Yahoo',
    };
  } catch {
    return base;
  }
}

async function spbFallbackSpark(ticker, kind) {
  if (kind === 'rus') return moexSpark(ticker);
  const q = await yahooQuote(ticker);
  return q.spark;
}

/** История для СПБ-тикера: рос. бумаги — свечи МосБиржи, иностранные — Yahoo. */
async function spbHistory(ticker, range) {
  ticker = String(ticker).toUpperCase();
  let rus = null;
  try { rus = await spbList('rus'); } catch { /* СПБ недоступен — пробуем МосБиржу */ }
  if ((rus && rus.has(ticker)) || rus == null) {
    try {
      const data = await moexHistory(ticker, range);
      if (data.points.length) return { ...data, chartSource: 'МосБиржа (та же бумага)' };
    } catch { /* нет на МосБирже — дальше */ }
  }
  const data = await yahooHistory(ticker, range);
  return { ...data, chartSource: 'Yahoo Finance (та же бумага, USD)' };
}

async function spbSearch(q) {
  const out = [];
  for (const which of ['eng', 'ru']) {
    const url = new URL(`${SPB_API}/listing/v1/instruments/${which}/list?searchText=${encodeURIComponent(q)}&page=0&size=6`);
    try {
      const json = await getJSON(url, { insecure: true, timeoutMs: 12_000 });
      for (const c of json.content || []) {
        if (!c.srtsCode) continue;
        out.push({
          symbol: 'SPB:' + c.srtsCode,
          name: c.efullName || c.finvcFullName || c.sfullLegalName || c.srtsCode,
          exchange: 'СПБ Биржа',
          type: c.instrumentCategory || '',
        });
        if (out.length >= 6) break;
      }
    } catch { /* источник недоступен */ }
    if (out.length >= 6) break;
  }
  return out;
}

/* ---------- мини-график «часовик» для списка наблюдения ---------- */

const SPARK_1H_TTL = 300_000; /* 5 минут — часовые свечи меняются медленно */
const spark1hCache = new Map();

async function moexSpark1h(ticker) {
  const t = String(ticker).toUpperCase();
  const cached = spark1hCache.get('MOEX:' + t);
  if (cached && Date.now() - cached.at < SPARK_1H_TTL) return cached.points;
  const points = downsample(await moexCandles(t, '1h'), 50);
  spark1hCache.set('MOEX:' + t, { at: Date.now(), points });
  return points;
}

async function yahooSpark1h(ticker) {
  const t = String(ticker).toUpperCase();
  const cached = spark1hCache.get('YF:' + t);
  if (cached && Date.now() - cached.at < SPARK_1H_TTL) return cached.points;
  const { points } = parseYfChart(await getJSON(yfChartUrl(t, '1mo', '1h')));
  const out = downsample(points, 50);
  spark1hCache.set('YF:' + t, { at: Date.now(), points: out });
  return out;
}

/** Часовые точки для мини-графика — по источнику тикера. */
async function spark1hFor(q) {
  const ticker = parseSymbol(q.symbol).ticker;
  if (q.source === 'MOEX') return moexSpark1h(ticker);
  if (q.source === 'SPB') {
    if (q.priceSource === 'MOEX') return moexSpark1h(ticker);
    if (q.priceSource === 'YF') return yahooSpark1h(ticker);
    return q.kind === 'rus' ? moexSpark1h(ticker) : yahooSpark1h(ticker);
  }
  return yahooSpark1h(ticker);
}

/* ================================================================
 *  Единая выдача котировок и историй
 * ================================================================ */

async function getQuoteBase(raw) {
  const rawUp = String(raw).toUpperCase();
  const parsed = parseSymbol(rawUp);

  if (parsed.source === 'MOEX') {
    try {
      const q = await moexQuote(parsed.ticker);
      q.symbol = rawUp;
      return q;
    } catch (err) {
      if (err.code === 'NOT_FOUND') return { symbol: rawUp, notFound: true };
      log(`МосБиржа недоступна для ${rawUp}: ${err.message}`);
      return { symbol: rawUp, unavailable: true, source: 'MOEX', exchange: 'МосБиржа' };
    }
  }

  if (parsed.source === 'SPB') {
    try {
      const q = await spbQuoteFull(parsed.ticker);
      q.symbol = rawUp;
      return q;
    } catch (err) {
      if (err.code === 'NOT_FOUND') return { symbol: rawUp, notFound: true };
      log(`СПБ Биржа недоступна для ${rawUp}: ${err.message}`);
      return { symbol: rawUp, unavailable: true, source: 'SPB', exchange: 'СПБ Биржа' };
    }
  }

  /* Yahoo с авто-резолвом: SBER -> МосБиржа, и т.п. */
  let sawNetworkIssue = false;
  try {
    const q = await yahooQuote(parsed.ticker);
    q.symbol = rawUp;
    return q;
  } catch (err) {
    if (err.code !== 'NOT_FOUND') {
      sawNetworkIssue = true;
      log(`Yahoo недоступен для ${rawUp}: ${err.message}`);
    }
    try {
      const q = await moexQuote(parsed.ticker);
      q.symbol = rawUp;
      q.resolved = 'MOEX:' + parsed.ticker;
      return q;
    } catch (e2) {
      if (e2.code !== 'NOT_FOUND') {
        sawNetworkIssue = true;
        log(`МосБиржа недоступна для ${rawUp}: ${e2.message}`);
      }
    }
    try {
      const q = await spbQuoteFull(parsed.ticker);
      q.symbol = rawUp;
      q.resolved = 'SPB:' + parsed.ticker;
      return q;
    } catch (e3) {
      if (e3.code !== 'NOT_FOUND') {
        sawNetworkIssue = true;
        log(`СПБ Биржа недоступна для ${rawUp}: ${e3.message}`);
      }
    }
    if (sawNetworkIssue) {
      return { symbol: rawUp, unavailable: true, source: 'YF', exchange: 'Yahoo Finance' };
    }
    return { symbol: rawUp, notFound: true };
  }
}

/** Котировка + мини-график часовых свечей для колонки «1Ч» списка. */
async function getQuote(raw) {
  const q = await getQuoteBase(raw);
  if (q && !q.notFound && !q.unavailable) {
    q.spark1h = await spark1hFor(q).catch(() => []);
  }
  return q;
}

async function getHistory(raw, range) {
  const rawUp = String(raw).toUpperCase();
  const parsed = parseSymbol(rawUp);
  const rng = RANGES.includes(range) ? range : '4h';

  const canonical = rng === '4h' ? '4h' : null;

  /* ---- МосБиржа ---- */
  if (parsed.source === 'MOEX') {
    try {
      const data = await moexHistory(parsed.ticker, rng);
      if (rng === '4h') data.points = aggregate4h(data.points);
      return {
        symbol: rawUp, range: rng,
        interval: canonical || (MOEX_RANGE[rng] || MOEX_RANGE['1mo']).label,
        chartSource: 'MOEX ISS',
        ...data,
      };
    } catch (err) {
      if (err.code === 'NOT_FOUND') {
        const nf = notFoundErr(`Тикер ${rawUp} не найден`);
        nf.status = 404;
        throw nf;
      }
      log(`Свечи МосБиржи недоступны для ${rawUp}: ${err.message}`);
      throw httpErr(503, `МосБиржа (ISS) недоступна: ${err.message}`);
    }
  }

  /* ---- СПБ Биржа ---- */
  if (parsed.source === 'SPB') {
    try {
      const data = await spbHistory(parsed.ticker, rng);
      if (rng === '4h') data.points = aggregate4h(data.points);
      const isRus = String(data.chartSource || '').indexOf('МосБиржа') >= 0;
      return {
        symbol: rawUp, range: rng,
        interval: canonical
          || (isRus ? (MOEX_RANGE[rng] || MOEX_RANGE['1mo']).label : (YF_RANGE[rng] || YF_RANGE['1mo']).interval),
        ...data,
      };
    } catch (err) {
      if (err.code === 'NOT_FOUND') {
        const nf = notFoundErr(`Тикер ${rawUp} не найден`);
        nf.status = 404;
        throw nf;
      }
      log(`История для ${rawUp} недоступна: ${err.message}`);
      throw httpErr(503, `Источники для ${rawUp} недоступны: ${err.message}`);
    }
  }

  /* ---- Yahoo (с запасными источниками) ---- */
  let origNotFound = false;
  let origMsg = '';
  try {
    const data = await yahooHistory(parsed.ticker, rng);
    if (rng === '4h') data.points = aggregate4h(data.points);
    return {
      symbol: rawUp, range: rng,
      interval: canonical || (YF_RANGE[rng] || YF_RANGE['1mo']).interval,
      chartSource: 'Yahoo Finance',
      ...data,
    };
  } catch (err) {
    origNotFound = err.code === 'NOT_FOUND';
    origMsg = err.message;
    log(`Yahoo недоступен для ${rawUp}: ${err.message}`);
    /* та же бумага может торговаться на МосБирже или СПБ */
    try {
      const data = await moexHistory(parsed.ticker, rng);
      if (data.points.length) {
        if (rng === '4h') data.points = aggregate4h(data.points);
        return {
          symbol: rawUp, range: rng,
          interval: canonical || (MOEX_RANGE[rng] || MOEX_RANGE['1mo']).label,
          chartSource: 'MOEX ISS',
          resolved: 'MOEX:' + parsed.ticker,
          ...data,
        };
      }
    } catch { /* дальше */ }
    try {
      const data = await spbHistory(parsed.ticker, rng);
      if (rng === '4h') data.points = aggregate4h(data.points);
      return {
        symbol: rawUp, range: rng,
        interval: canonical || (YF_RANGE[rng] || YF_RANGE['1mo']).interval,
        chartSource: data.chartSource,
        resolved: 'SPB:' + parsed.ticker,
        ...data,
      };
    } catch { /* дальше */ }
  }
  if (origNotFound) {
    const nf = notFoundErr(`Тикер ${rawUp} не найден`);
    nf.status = 404;
    throw nf;
  }
  throw httpErr(503, `Yahoo Finance недоступен: ${origMsg}`);
}

async function searchAll(q) {
  const [yf, mx, sp] = await Promise.all([
    yahooSearch(q).catch(() => []),
    moexSearch(q).catch(() => []),
    spbSearch(q).catch(() => []),
  ]);
  const cyr = /[а-яё]/i.test(q);
  const primary = cyr ? [...mx, ...sp, ...yf] : [...yf, ...mx, ...sp];
  const seen = new Set();
  const items = [];
  for (const it of primary) {
    if (!it || !it.symbol || seen.has(it.symbol.toUpperCase())) continue;
    seen.add(it.symbol.toUpperCase());
    items.push(it);
    if (items.length >= 10) break;
  }
  return items;
}

/* ================================================================
 *  HTTP-сервер
 * ================================================================ */

function sendJSON(res, code, data) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function sendText(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function handleApi(u, res) {
  if (u.pathname === '/api/quotes') {
    const symbols = [...new Set(
      (u.searchParams.get('symbols') || '')
        .split(/[,\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    )].slice(0, MAX_SYMBOLS);
    if (!symbols.length) return sendJSON(res, 400, { error: 'Не указаны тикеры (параметр symbols)' });
    const quotes = await Promise.all(symbols.map((s) => getQuote(s)));
    return sendJSON(res, 200, { quotes });
  }

  const chartMatch = u.pathname.match(/^\/api\/chart\/([^/]+)$/);
  if (chartMatch) {
    const raw = decodeURIComponent(chartMatch[1]);
    try {
      const data = await getHistory(raw, u.searchParams.get('range') || '4h');
      return sendJSON(res, 200, data);
    } catch (err) {
      return sendJSON(res, err.status || 404, { error: err.message || 'Не найдено' });
    }
  }

  if (u.pathname === '/api/search') {
    const q = (u.searchParams.get('q') || '').trim();
    if (!q) return sendJSON(res, 400, { error: 'Пустой поисковый запрос' });
    const items = await searchAll(q);
    return sendJSON(res, 200, { items });
  }

  return sendJSON(res, 404, { error: 'Неизвестный API-метод' });
}

function serveStatic(pathname, res) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendText(res, 403, 'Forbidden');
  }
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      // SPA-фолбэк: неизвестные пути отдают index.html
      return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, indexBuf) => {
        if (err2) return sendText(res, 404, 'Not found');
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        res.end(indexBuf);
      });
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (u.pathname.startsWith('/api/')) return await handleApi(u, res);
    return serveStatic(u.pathname, res);
  }
  catch (err) {
    log('Ошибка запроса:', err.message);
    sendJSON(res, 500, { error: err.message || String(err) });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    log(`Порт ${PORT} занят. Запустите на другом порту: $env:PORT=3001; node server.js`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  log(`Stocks App запущен: http://${HOST}:${PORT}`);
  log('Источники: Yahoo Finance · МосБиржа (ISS) · СПБ Биржа.');
});

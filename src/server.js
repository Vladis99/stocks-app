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
 * TLS: у iss.moex.com и spbexchange.ru сертификаты российского НУЦ
 * (Russian Trusted Root/Sub CA), которых нет в стандартных хранилищах Node,
 * поэтому для этих доменов проверка сертификата отключена
 * (передаются только публичные котировки).
 *
 * Запуск: node server.js   (порт/хост: PORT / HOST)
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const notify = require('./notify');
const { normalizeQuote } = require('./quotes');
const { calcEMA, calcSMA, calcRSI } = require('../public/lib/indicators.js');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SERVER_STARTED_AT = Date.now();

/** Исходник сервера изменён ПОСЛЕ запуска процесса? Тогда процесс крутит
 *  старый код — /api/health сообщит stale:true, интерфейс покажет предупреждение. */
function serverCodeStale() {
  try {
    const m = fs.statSync(__filename).mtimeMs;
    return m > SERVER_STARTED_AT + 1000;
  } catch {
    return false;
  }
}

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
const chartCache = new Map();       // 'SYMBOL|range' -> { at, data }

const YF_QUOTE_TTL = 10_000;
const MOEX_LIST_TTL = 10_000;
const MOEX_SPARK_TTL = 60_000;
const SPB_LIST_TTL = 15_000;
const CHART_TTL = 15_000;

/* диапазоны графиков; 4h собирается агрегацией часовых свечей */
const RANGES = ['1d', '1h', '4h', '1mo', '6mo', '1y', '1w', '5y'];
/* 1ч и 4ч держат тот же горизонт в год, что и 1Д: иначе линия, нарисованная
   на дневке, при переключении на часовик уезжала за край данных и пропадала */
const YF_RANGE = {
  '1d': { range: '1d', interval: '5m' },
  '1h': { range: '1y', interval: '1h' },
  '4h': { range: '1y', interval: '1h' },
  '1w': { range: '4y', interval: '1wk' },
  '1mo': { range: '1mo', interval: '1d' },
  '6mo': { range: '6mo', interval: '1d' },
  '1y': { range: '1y', interval: '1d' },
  '5y': { range: '5y', interval: '1mo' },
};
const MOEX_RANGE = {
  '1d': { interval: '10', label: '10m', days: null },
  '1h': { interval: '60', label: '1h', days: 380 },
  '4h': { interval: '60', label: '4h', days: 380 },
  '1w': { interval: '7', label: '1wk', days: 1460 },
  '1mo': { interval: '24', label: '1d', days: 35 },
  '6mo': { interval: '24', label: '1d', days: 195 },
  '1y': { interval: '24', label: '1d', days: 380 },
  '5y': { interval: '31', label: '1mo', days: 1900 },
};
/* сколько истории догружаем за один шаг отдаления на графике (дни) */
const OLDER_SPAN_DAYS = {
  '1d': 14,
  '1h': 365,
  '4h': 365,
  '1y': 1826,
  '1w': 3653,
  '5y': 7305,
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
 *  Псевдонимы тикеров: TradingView и «народные» названия
 *  IRUS2, HSI1!, USDRUBF, BRENT … -> тикеры поддерживаемых источников.
 * ================================================================ */

/* Тикеры МосБиржи, сменившие код без разрыва истории: старые свечи нужно
   брать у предшественника (до даты первого торгов нового кода).
   untilTs — первый торговый день нового тикера (граница «старое/новое»). */
const MOEX_PREDECESSORS = {
  YDEX: { ticker: 'YNDX', untilTs: Date.UTC(2024, 6, 24), label: 'Яндекс: старый тикер YNDX → YDEX (история YNDX подтягивается)' },
  X5: { ticker: 'FIVE', untilTs: Date.UTC(2025, 0, 9), label: 'X5: старый тикер FIVE → X5 (история FIVE подтягивается)' },
  HEAD: { ticker: 'HHRU', untilTs: Date.UTC(2024, 8, 26), label: 'HeadHunter: старый тикер HHRU → HEAD (история HHRU подтягивается)' },
  SOFL: { ticker: 'SFTL', untilTs: Date.UTC(2023, 8, 25), label: 'Softline: старый тикер SFTL → SOFL (история SFTL подтягивается)' },
  FIXR: { ticker: 'FIXP', untilTs: Date.UTC(2025, 7, 20), label: 'Fix Price: старый тикер FIXP → FIXR (история FIXP подтягивается)' },
  RAGR: { ticker: 'AGRO', untilTs: Date.UTC(2025, 1, 17), label: 'Русагро: старый тикер AGRO → RAGR (история AGRO подтягивается)' },
  VKCO: { ticker: 'MAIL', untilTs: Date.UTC(2021, 11, 14), label: 'VK: старый тикер MAIL → VKCO (история MAIL подтягивается)' },
};

const SYMBOL_ALIASES = new Map(Object.entries({
  IRUS2: { to: 'MOEX:MCFTR', label: 'Индекс МосБиржи полной доходности (MCFTR)' },
  'MOEX:IRUS2': { to: 'MOEX:MCFTR', label: 'Индекс МосБиржи полной доходности (MCFTR)' },

  BRENT: { to: 'BZ=F', label: 'Brent Crude Oil' },
  BRENTOIL: { to: 'BZ=F', label: 'Brent Crude Oil' },
  НЕФТЬ: { to: 'BZ=F', label: 'Brent Crude Oil' },
  UKOIL: { to: 'BZ=F', label: 'Brent Crude Oil' },
  WTI: { to: 'CL=F', label: 'WTI Crude Oil' },
  USOIL: { to: 'CL=F', label: 'WTI Crude Oil' },
  /* OIL в TradingView — это WTI (NYMEX CL), Brent там UKOIL */
  OIL: { to: 'CL=F', label: 'WTI Crude Oil' },
  CRUDE: { to: 'CL=F', label: 'WTI Crude Oil' },
  CRUDEOIL: { to: 'CL=F', label: 'WTI Crude Oil' },
  GOLD: { to: 'GC=F', label: 'Gold futures' },
  XAUUSD: { to: 'GC=F', label: 'Золото: спот-пара → фьючерс GC=F (Yahoo спот-золото не отдаёт)' },
  XAGUSD: { to: 'SI=F', label: 'Серебро: спот-пара → фьючерс SI=F' },
  DXY: { to: 'DX-Y.NYB', label: 'Индекс доллара (DXY)' },
  SILVER: { to: 'SI=F', label: 'Silver futures' },
  COPPER: { to: 'HG=F', label: 'Copper futures' },
  NATGAS: { to: 'NG=F', label: 'Natural Gas futures' },
  SPX: { to: '^GSPC', label: 'S&P 500' },
  US500: { to: '^GSPC', label: 'S&P 500' },
  NDX: { to: '^NDX', label: 'Nasdaq 100' },
  US100: { to: '^NDX', label: 'Nasdaq 100' },
  DJI: { to: '^DJI', label: 'Dow Jones Industrial Average' },
  US30: { to: '^DJI', label: 'Dow Jones Industrial Average' },
  NIKKEI: { to: '^N225', label: 'Nikkei 225' },
  JP225: { to: '^N225', label: 'Nikkei 225' },
  DAX: { to: '^GDAXI', label: 'DAX' },
  DE40: { to: '^GDAXI', label: 'DAX' },
  FTSE: { to: '^FTSE', label: 'FTSE 100' },
  UK100: { to: '^FTSE', label: 'FTSE 100' },
  HSI: { to: '^HSI', label: 'Hang Seng' },
  VIX: { to: '^VIX', label: 'CBOE Volatility Index' },
  TCS: { to: 'MOEX:T', label: 'Т-Технологии (бывший TCS) → T' },
}));

/* старые тикеры из таблицы предшественников — рабочие псевдонимы новых */
for (const [to, pred] of Object.entries(MOEX_PREDECESSORS)) {
  const full = 'MOEX:' + to;
  SYMBOL_ALIASES.set(pred.ticker, { to: full, label: pred.label });
  SYMBOL_ALIASES.set('MOEX:' + pred.ticker, { to: full, label: pred.label });
}

function normalizeSymbolInput(raw) {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}

/** Псевдоним -> поддерживаемый символ; null, если псевдонима нет. */
function resolveSymbolAlias(raw) {
  const s = normalizeSymbolInput(raw);
  /* непрерывные фьючерсы MX1!, BR1! обрабатываются отдельным реестром */
  if (!s || CONTINUOUS_FUTURES[s]) return null;
  const hit = SYMBOL_ALIASES.get(s);
  if (hit) return { from: s, to: hit.to, label: hit.label };
  if (/^(MOEX|SPB):/.test(s)) return null;

  /* USDRUBF, EURUSDF … — непрерывные валютные фьючерсы TradingView */
  const cur = /^([A-Z]{6})F$/.exec(s);
  if (cur) return { from: s, to: cur[1] + '=X', label: cur[1] + ' — валютная пара' };

  /* ES1!, CL1!, GC1! … — непрерывные фьючерсы TradingView */
  const fut = /^([A-Z0-9]{1,8})1!$/.exec(s);
  if (fut) return { from: s, to: fut[1] + '=F', label: fut[1] + ' — непрерывный фьючерс' };
  return null;
}

/* ================================================================
 *  Символы TradingView: EXCHANGE:TICKER и EXCHANGE-TICKER (из ссылок)
 *  NYMEX:CL1! · RUS-BR1! · NASDAQ:AAPL · FX:EURUSD · BINANCE:BTCUSDT
 *  Набор префиксов — те, что реально встречаются в ссылках и на графике.
 * ================================================================ */

/* тип источника, к которому относится биржа TradingView */
const TV_EXCHANGES = {
  MOEX: 'moex', SPB: 'spb',
  SPBFUT: 'forts', RUS: 'forts', FORTS: 'forts',
  NYMEX: 'fut', COMEX: 'fut', CBOT: 'fut', CME: 'fut', CME_MINI: 'fut', HKFE: 'fut', ICEUS: 'fut', NYBOT: 'fut', EUREX: 'fut',
  FX: 'fx', FX_IDC: 'fx', OANDA: 'fx', FOREXCOM: 'fx',
  TVC: 'tvc',
  NASDAQ: 'us', NYSE: 'us', AMEX: 'us', ARCA: 'us', CBOE: 'us', OTC: 'us', BATS: 'us',
  HKEX: 'hk', SSE: 'ss', SZSE: 'sz', TSE: 'jp', LSE: 'lse', TSX: 'tsx', ASX: 'asx',
  XETR: 'de', FWB: 'de', GETTEX: 'de',
  BINANCE: 'crypto', BYBIT: 'crypto', OKX: 'crypto', COINBASE: 'crypto',
  BITSTAMP: 'crypto', KRAKEN: 'crypto', KUCOIN: 'crypto', MEXC: 'crypto', GATEIO: 'crypto',
};

/* суффиксы Yahoo для локальных рынков */
const TV_SUFFIX = {
  hk: '.HK', ss: '.SS', sz: '.SZ', jp: '.T', lse: '.L', tsx: '.TO', asx: '.AX', de: '.DE',
};

/**
 * Символ TradingView -> наш тикер (null, если это не символ с биржевым префиксом).
 * Понимает и форму из ссылки: ru.tradingview.com/symbols/RUS-BR1!/
 */
function fromTvSymbol(raw) {
  const s = normalizeSymbolInput(raw);
  let prefix = null;
  let ticker = null;

  const byColon = /^([A-Z_]+):(.+)$/.exec(s);
  if (byColon) {
    prefix = byColon[1];
    ticker = byColon[2];
  } else {
    /* дефис — разделитель в URL; «BTC-USD» не трогаем: префикса нет в таблице */
    const byDash = /^([A-Z_]+)-(.+)$/.exec(s);
    if (byDash && TV_EXCHANGES[byDash[1]]) {
      prefix = byDash[1];
      ticker = byDash[2];
    }
  }
  if (!prefix || !ticker || !TV_EXCHANGES[prefix]) return null;

  const kind = TV_EXCHANGES[prefix];
  if (kind === 'moex') return `MOEX:${ticker}`;
  if (kind === 'spb') return `SPB:${ticker}`;
  if (kind === 'forts') return ticker; /* RUS:BR1!, SPBFUT:MX1! */

  if (kind === 'fut') {
    /* NYMEX:CL1! -> CL=F, COMEX:GC1! -> GC=F, NYMEX:CLZ6 -> CL=F */
    const cont = /^([A-Z0-9]{1,6})1!$/.exec(ticker);
    if (cont) {
      if (ticker === 'NQ1!') return 'NQ1!'; /* наш непрерывный NQ1! (Yahoo NQ=F) */
      if (ticker === 'HSI1!') return 'HSI1!'; /* наш непрерывный HSI1! (данные ^HSI) */
      return `${cont[1]}=F`;
    }
    if (ticker.endsWith('=F')) return ticker;
    const contract = /^([A-Z]{1,3})[FGHJKMNQUVXZ]\d{1,2}$/.exec(ticker);
    if (contract) return `${contract[1]}=F`;
    return ticker;
  }

  if (kind === 'fx') {
    const alias = SYMBOL_ALIASES.get(ticker);
    if (alias) return alias.to; /* OANDA:XAUUSD -> GC=F */
    return /^[A-Z]{6}$/.test(ticker) ? `${ticker}=X` : ticker;
  }

  if (kind === 'tvc') {
    const alias = SYMBOL_ALIASES.get(ticker);
    if (alias) return alias.to;
    if (/^[A-Z]{6}$/.test(ticker)) return `${ticker}=X`; /* TVC:USDRUB -> USDRUB=X */
    return ticker;
  }

  if (kind === 'crypto') {
    const pair = /^([A-Z0-9]{2,10})(USDT|USD|USDC|BUSD)$/.exec(ticker);
    return pair ? `${pair[1]}-USD` : ticker; /* BINANCE:BTCUSDT -> BTC-USD */
  }

  if (kind === 'us') return ticker;

  const suffix = TV_SUFFIX[kind];
  if (!suffix) return ticker;
  /* HKEX:700 -> 0700.HK, SSE:600519 -> 600519.SS */
  const code = kind === 'hk' && /^\d{1,4}$/.test(ticker) ? ticker.padStart(4, '0') : ticker;
  return `${code}${suffix}`;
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

/** Текстовая версия запроса (JSONP/HTML): нужна для виджета HKEX. */
function getText(target, opts = {}) {
  const timeoutMs = opts.timeoutMs || REQUEST_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const req = https.get(target, {
      headers: Object.assign({
        'User-Agent': 'Mozilla/5.0 (stocks-app)',
        Accept: '*/*',
      }, opts.headers || {}),
      timeout: timeoutMs,
      rejectUnauthorized: !opts.insecure,
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} от ${target.hostname}`));
        return;
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => resolve(raw));
    });
    req.on('timeout', () => req.destroy(new Error('Таймаут запроса к ' + target.hostname)));
    req.on('error', reject);
  });
}

function downsample(points, max) {
  if (points.length <= max) return points;
  const stride = Math.ceil(points.length / max);
  return points.filter((_, i) => i % stride === 0 || i === points.length - 1);
}

/**
 * Агрегация часовых свечей в 4-часовые. Границы считаются от ОТКРЫТИЯ СЕССИИ,
 * а не от полуночи: у МосБиржи первая свеча дня — 10:00–14:00, у американских
 * бумаг — 16:30–20:30 МСК, у фьючерсов сессия почти непрерывная. Начало новой
 * сессии определяется по разрыву больше 4 часов между соседними барами.
 * Формат свечи: [ts, close, volume, open, high, low].
 */
function aggregate4h(points) {
  const B = 4 * 3600 * 1000;
  const out = [];
  let cur = null;
  let key = null;
  let anchor = null;
  let prevTs = null;
  for (const p of points) {
    /* разрыв в данные (ночь, выходные) — начинается новая сессия;
       её первый бар всегда открывает новую свечу, даже если номер бакета
       снова 0 (иначе короткая прошлая сессия склеивалась бы со следующей) */
    let newSession = false;
    if (anchor == null || p[0] - prevTs > B) { anchor = p[0]; newSession = true; }
    const k = Math.floor((p[0] - anchor) / B);
    prevTs = p[0];
    if (!newSession && cur && k === key) {
      cur[1] = p[1]; /* close последней свечи бакета */
      cur[2] = (cur[2] != null ? cur[2] : 0) + (p[2] != null ? p[2] : 0);
      if (p[3] != null) cur[3] = cur[3] != null ? cur[3] : p[3];
      if (p[4] != null) cur[4] = cur[4] != null ? Math.max(cur[4], p[4]) : p[4];
      if (p[5] != null) cur[5] = cur[5] != null ? Math.min(cur[5], p[5]) : p[5];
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

function yfChartUrlPeriod(symbol, period1Ms, period2Ms, interval) {
  const params = new URLSearchParams({
    period1: String(Math.floor(period1Ms / 1000)),
    period2: String(Math.floor(period2Ms / 1000)),
    interval, includePrePost: 'false', events: 'div,splits',
  });
  return new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${params}`);
}

/** Старший (более старый) кусок истории Yahoo до beforeTs — для зума колесом. */
async function yahooHistoryBefore(ticker, range, beforeTs) {
  const cfg = YF_RANGE[range] || YF_RANGE['1mo'];
  const spanDays = OLDER_SPAN_DAYS[range] || 365;
  const interval = range === '4h' ? '1h' : cfg.interval;
  const leadDays = range === '4h' ? 10 : 0; /* запас, чтобы бакеты 4Ч не рвались на стыке */
  const p2 = Math.max(1, beforeTs);
  const p1 = Math.max(0, beforeTs - (spanDays + leadDays) * 86400000);
  const { points } = parseYfChart(await getJSON(yfChartUrlPeriod(ticker, p1, p2, interval)));
  let pts = points.filter((p) => p[0] < beforeTs);
  if (range === '4h') pts = aggregate4h(pts).filter((p) => p[0] < beforeTs);
  return { points: pts };
}

/* ================================================================
 *  HKEX — фьючерс Hang Seng Index (HSI1!)
 *  Публичный виджет биржи: котировка фронт-контракта и дневные
 *  свечи контрактов (помесячная склейка непрерывного фьючерса).
 *  Старше доступных контрактов (до сен 2024) — спот ^HSI со сдвигом
 *  к первому фьючерсу, чтобы график не обрывался.
 * ================================================================ */

const HKEX_WIDGET_DATA = 'https://www1.hkex.com.hk/hkexwidget/data/';
const HKEX_TOKEN_FALLBACK = 'evLtsLsBNAUVTPxtGqVeG0B49Pc0RjXsbK0ucsiXS4LDzscYXVh7IHGw8i07OwcK';
const HKEX_PAGE_URL = 'https://www.hkex.com.hk/market-data/futures-and-options-prices/equity-index/hang-seng-index-futures-and-options?sc_lang=en';
const HKEX_MONTH_CODES = ['F', 'G', 'H', 'J', 'K', 'M', 'N', 'Q', 'U', 'V', 'X', 'Z'];
const HKEX_HSI_FUT_START = Date.UTC(2024, 8, 1); /* плотные дневные свечи HKEX доступны с сен 2024 */
const HKEX_CONTRACT_TTL = 4 * 3600_000;
const HKEX_QUOTE_TTL = 15_000;
const HKEX_INTRADAY_TTL = 60_000;
let hkexToken = HKEX_TOKEN_FALLBACK;
let hkexSpotShiftCache = null; /* { at, shift } */
let hkexHsiQuoteCache = { at: 0, data: null };
let hkexIntradayCache = { at: 0, ric: '', points: [] };
let hkexBasisCache = { at: 0, shift: 0 };
const hkexContractCache = new Map(); /* ric -> { at, points } */

async function hkexFetchTokenFromPage() {
  const html = await getText(HKEX_PAGE_URL, {
    timeoutMs: 12000,
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  const m = /LabCI\.getToken\s*=\s*function\s*\(\)\s*\{[\s\S]*?return\s*"([^"]+)"/.exec(html);
  return m ? m[1] : null;
}

async function hkexApi(name, params) {
  const call = async () => {
    const qs = new URLSearchParams(Object.assign({}, params, {
      token: hkexToken, qid: String(Date.now()), callback: 'cb',
    }));
    const raw = await getText(new URL(HKEX_WIDGET_DATA + name + '?' + qs.toString()), {
      timeoutMs: 15000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Referer: 'https://www.hkex.com.hk/' },
    });
    const txt = raw.trim();
    const m = /^[A-Za-z_$][\w$]*\(([\s\S]*)\)\s*;?\s*$/.exec(txt);
    return JSON.parse(m ? m[1] : txt);
  };
  let json = null;
  let firstErr = null;
  try { json = await call(); } catch (err) { firstErr = err; }
  const bad = !json || !json.data || (json.data.responsecode && json.data.responsecode !== '000');
  if (bad) {
    const fresh = await hkexFetchTokenFromPage().catch(() => null);
    if (fresh && fresh !== hkexToken) hkexToken = fresh;
    else if (firstErr) throw firstErr;
    json = await call();
  }
  if (!json || !json.data) throw new Error('HKEX вернул пустой ответ');
  if (json.data.responsecode && json.data.responsecode !== '000') {
    throw new Error('HKEX: ' + (json.data.responsemsg || json.data.responsecode));
  }
  return json.data;
}

/** Дневные свечи одного контракта HKEX (кэш на 4 часа). */
async function hkexContractDaily(ric) {
  const hit = hkexContractCache.get(ric);
  if (hit && Date.now() - hit.at < HKEX_CONTRACT_TTL) return hit.points;
  const data = await hkexApi('getchartdata2', { hchart: '1', span: '6', int: '8', ric });
  const rows = Array.isArray(data.datalist) ? data.datalist : [];
  const seen = new Set();
  const points = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const ts = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const vol = row[5] != null && Number.isFinite(Number(row[5])) ? Number(row[5]) : null;
    if (!Number.isFinite(ts) || !Number.isFinite(open) || open <= 0 || open >= 1000000) continue;
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close) || close <= 0) continue;
    if (seen.has(ts)) continue;
    seen.add(ts);
    points.push([ts, close, vol, open, high, low]);
  }
  points.sort((a, b) => a[0] - b[0]);
  hkexContractCache.set(ric, { at: Date.now(), points });
  return points;
}

/** Непрерывный дневной ряд HSI-фьючерса: по месяцу — его контракт. */
async function hkexHsiFuturesDaily(fromTs, toTs) {
  const start = Math.max(fromTs, HKEX_HSI_FUT_START);
  if (start > toTs) return [];
  const months = [];
  const d0 = new Date(start);
  const d1 = new Date(toTs);
  let y = d0.getUTCFullYear();
  let m = d0.getUTCMonth();
  while (y < d1.getUTCFullYear() || (y === d1.getUTCFullYear() && m <= d1.getUTCMonth())) {
    months.push([y, m]);
    m++;
    if (m > 11) { m = 0; y++; }
  }
  const chunks = await mapPool(months, 5, async ([yy, mm]) => {
    const ric = `2HSI${HKEX_MONTH_CODES[mm]}${yy % 10}`;
    try {
      const pts = await hkexContractDaily(ric);
      return pts.filter((p) => {
        if (p[0] < start || p[0] > toTs) return false;
        const d = new Date(p[0]);
        return d.getUTCFullYear() === yy && d.getUTCMonth() === mm;
      });
    } catch { return []; }
  });
  const out = [];
  const seen = new Set();
  for (const chunk of chunks) {
    for (const p of chunk) {
      if (seen.has(p[0])) continue;
      seen.add(p[0]);
      out.push(p);
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

/** Дневки Yahoo за произвольный период (для ^HSI / старых участков). */
async function yahooDailyRange(ticker, fromTs, toTs) {
  if (toTs < fromTs) return [];
  const { points } = parseYfChart(await getJSON(yfChartUrlPeriod(ticker, fromTs, toTs + 86400000, '1d')));
  return points.filter((p) => p[0] >= fromTs && p[0] <= toTs);
}

/** Сдвиг спот-индекса ^HSI к первому доступному фьючерсу (на стыке сен 2024). */
async function hkexHsiSpotShift() {
  if (hkexSpotShiftCache && Date.now() - hkexSpotShiftCache.at < 12 * 3600_000) {
    return hkexSpotShiftCache.shift;
  }
  let shift = 0;
  try {
    const fut = await hkexHsiFuturesDaily(HKEX_HSI_FUT_START, HKEX_HSI_FUT_START + 45 * 86400000);
    const spot = await yahooDailyRange('^HSI', HKEX_HSI_FUT_START - 60 * 86400000, HKEX_HSI_FUT_START - 1);
    if (fut.length && spot.length) shift = fut[0][3] - spot[spot.length - 1][1];
  } catch { /* без сдвига */ }
  hkexSpotShiftCache = { at: Date.now(), shift };
  return shift;
}

function shiftCandle(p, shift) {
  if (!shift) return p;
  return [
    p[0],
    round2(p[1] + shift),
    p[2],
    p[3] != null ? round2(p[3] + shift) : null,
    p[4] != null ? round2(p[4] + shift) : null,
    p[5] != null ? round2(p[5] + shift) : null,
  ];
}

/** Непрерывный дневной ряд HSI: фьючерсы HKEX + старый спот ^HSI со сдвигом. */
async function hkexHsiDailyRange(fromTs, toTs) {
  const futFrom = Math.max(fromTs, HKEX_HSI_FUT_START);
  const futPts = futFrom <= toTs ? await hkexHsiFuturesDaily(futFrom, toTs) : [];
  const spotTo = Math.min(toTs, HKEX_HSI_FUT_START - 1);
  let spotPts = [];
  if (fromTs <= spotTo) {
    const shift = await hkexHsiSpotShift();
    const raw = await yahooDailyRange('^HSI', fromTs, spotTo);
    spotPts = raw.map((p) => shiftCandle(p, shift));
  }
  return spotPts.concat(futPts).sort((a, b) => a[0] - b[0]);
}

function aggregateDailyToWeekly(points) {
  const out = [];
  let cur = null;
  let key = null;
  for (const p of points) {
    const d = new Date(p[0]);
    const monIdx = (d.getUTCDay() + 6) % 7;
    const wk = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - monIdx);
    if (!cur || key !== wk) {
      if (cur) out.push(cur);
      key = wk;
      cur = [wk, p[1], p[2], p[3], p[4], p[5]];
    } else {
      cur[1] = p[1];
      if (p[2] != null) cur[2] = (cur[2] != null ? cur[2] : 0) + p[2];
      if (p[3] != null) cur[3] = cur[3] != null ? cur[3] : p[3];
      if (p[4] != null) cur[4] = cur[4] != null ? Math.max(cur[4], p[4]) : p[4];
      if (p[5] != null) cur[5] = cur[5] != null ? Math.min(cur[5], p[5]) : p[5];
    }
  }
  if (cur) out.push(cur);
  return out;
}

function aggregateDailyToMonthly(points) {
  const out = [];
  let cur = null;
  let key = null;
  for (const p of points) {
    const d = new Date(p[0]);
    const mkey = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    if (!cur || key !== mkey) {
      if (cur) out.push(cur);
      key = mkey;
      cur = [mkey, p[1], p[2], p[3], p[4], p[5]];
    } else {
      cur[1] = p[1];
      if (p[2] != null) cur[2] = (cur[2] != null ? cur[2] : 0) + p[2];
      if (p[3] != null) cur[3] = cur[3] != null ? cur[3] : p[3];
      if (p[4] != null) cur[4] = cur[4] != null ? Math.max(cur[4], p[4]) : p[4];
      if (p[5] != null) cur[5] = cur[5] != null ? Math.min(cur[5], p[5]) : p[5];
    }
  }
  if (cur) out.push(cur);
  return out;
}

function parseHkexDateTime(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/.exec(String(s || ''));
  if (!m) return Date.now();
  const t = Date.parse(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00+08:00`);
  return Number.isFinite(t) ? t : Date.now();
}

/** Число из ответа HKEX: запятая — разделитель тысяч («22,737» → 22737). */
function hkexNum(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(/,/g, '');
  if (!s || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Внутридневные 5-минутные точки фронт-контракта HKEX (за ~5 дней). */
async function hkexIntradayPoints(ric) {
  if (!ric) return [];
  if (hkexIntradayCache.ric === ric && Date.now() - hkexIntradayCache.at < HKEX_INTRADAY_TTL) {
    return hkexIntradayCache.points;
  }
  const data = await hkexApi('getchartdata2', { hchart: '1', span: '2', int: '1', ric });
  const rows = Array.isArray(data.datalist) ? data.datalist : [];
  const seen = new Set();
  const points = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const ts = Number(row[0]);
    const close = Number(row[4]);
    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;
    if (seen.has(ts)) continue;
    seen.add(ts);
    points.push([ts, close]);
  }
  points.sort((a, b) => a[0] - b[0]);
  hkexIntradayCache = { at: Date.now(), ric, points };
  return points;
}

/** Котировка фронт-месячного фьючерса HSI с HKEX. */
async function hkexHsiQuote() {
  if (hkexHsiQuoteCache.data && Date.now() - hkexHsiQuoteCache.at < HKEX_QUOTE_TTL) {
    return hkexHsiQuoteCache.data;
  }
  const data = await hkexApi('getderivativesfutures', { lang: 'eng', ats: 'HSI', type: '0' });
  const list = Array.isArray(data.futureslist) ? data.futureslist : [];
  const f = list[0];
  if (!f) throw notFoundErr('HKEX не вернул фьючерсы Hang Seng');
  const price = hkexNum(f.ls) != null ? hkexNum(f.ls) : hkexNum(f.se);
  if (price == null) throw httpErr(503, 'HKEX не вернул цену фьючерса Hang Seng');
  const previousClose = hkexNum(f.hc);
  const change = hkexNum(f.nc) != null
    ? hkexNum(f.nc)
    : (previousClose != null ? round2(price - previousClose) : null);
  let changePercent = f.pc != null ? hkexNum(String(f.pc).replace('%', '')) : null;
  if (changePercent == null && previousClose) changePercent = round2((change / previousClose) * 100);
  let spark = [];
  let spark4h = [];
  let sparkHour = [];
  try {
    const intra = await hkexIntradayPoints(f.ric);
    if (intra.length) {
      const lastTs = intra[intra.length - 1][0];
      const dayKey = new Date(lastTs).toISOString().slice(0, 10);
      const dayPts = intra.filter((p) => new Date(p[0]).toISOString().slice(0, 10) === dayKey);
      spark = downsample(dayPts, 60);
      spark4h = sparkTail(intra, 4 * 3600_000, 24);
      sparkHour = hourTail(intra);
    }
  } catch { /* спарклайны опциональны */ }
  const out = {
    source: 'HKEX',
    notFound: false,
    symbol: 'HSI1!',
    category: 'index',
    name: 'Hang Seng Index Futures',
    fullName: 'Hang Seng Index Futures · HSI1!',
    exchange: 'HKEX',
    currency: 'HKD',
    price,
    previousClose,
    change,
    changePercent,
    open: hkexNum(f.op),
    dayHigh: hkexNum(f.hi),
    dayLow: hkexNum(f.lo),
    volume: hkexNum(f.vo),
    marketTime: parseHkexDateTime(data.lastupd),
    spark,
    spark4h,
    sparkHour,
  };
  hkexHsiQuoteCache = { at: Date.now(), data: out };
  return out;
}

/** Сдвиг интрадей ^HSI к фьючерсу (базис фьючерс минус спот), кэш 30 с. */
async function hkexIntradayBasis() {
  if (Date.now() - hkexBasisCache.at < 30_000) return hkexBasisCache.shift;
  let shift = 0;
  try {
    const [fut, spot] = await Promise.all([hkexHsiQuote(), yahooQuote('^HSI')]);
    if (fut && fut.price != null && spot && spot.price != null) shift = fut.price - spot.price;
  } catch { /* без сдвига */ }
  hkexBasisCache = { at: Date.now(), shift };
  return shift;
}

/** Дополнить дневной ряд сегодняшним (формирующимся) баром из котировки. */
function hkexAppendLiveBar(points, quote) {
  if (!quote || quote.price == null || quote.marketTime == null) return points;
  const d = new Date(quote.marketTime);
  const ts = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const open = quote.open != null ? quote.open : quote.price;
  const high = quote.dayHigh != null ? quote.dayHigh : quote.price;
  const low = quote.dayLow != null ? quote.dayLow : quote.price;
  const bar = [ts, quote.price, quote.volume != null ? quote.volume : null, open, high, low];
  const last = points[points.length - 1];
  if (!last) return [bar];
  if (last[0] === ts) return points.slice(0, -1).concat([bar]);
  if (ts > last[0]) return points.concat([bar]);
  return points;
}

/** История HSI1!: дневки/недели/месяцы — HKEX-фьючерс, интрадей — ^HSI со сдвигом к фьючерсу. */
async function hkexHsiHistory(spec, range) {
  const historyName = spec.historyName || 'Hang Seng Index Futures · HSI1!';
  if (range === '1d' || range === '1h' || range === '4h') {
    const data = await yahooHistory('^HSI', range);
    const shift = await hkexIntradayBasis().catch(() => 0);
    data.points = data.points.map((p) => shiftCandle(p, shift));
    if (range === '4h') data.points = aggregate4h(data.points);
    /* последняя точка = текущая цена фьючерса, чтобы шапка и красный пунктир совпадали */
    try {
      const q = await hkexHsiQuote();
      if (q && q.price != null && data.points.length) {
        const last = data.points[data.points.length - 1];
        last[1] = q.price;
        if (last[4] != null && last[4] < q.price) last[4] = q.price;
        if (last[5] != null && last[5] > q.price) last[5] = q.price;
      }
    } catch { /* без живой точки */ }
    return {
      ...data,
      currency: 'HKD',
      name: historyName,
      exchange: 'HKEX',
      chartSource: 'Yahoo Finance (^HSI со сдвигом к фьючерсу)',
    };
  }
  const cfg = MOEX_RANGE[range] || MOEX_RANGE['1y'];
  const days = cfg.days != null ? cfg.days : 380;
  const fromTs = daysAgo(days).getTime();
  let points = await hkexHsiDailyRange(fromTs, Date.now());
  try {
    const q = await hkexHsiQuote();
    points = hkexAppendLiveBar(points, q);
  } catch { /* без живого бара */ }
  if (range === '1w') points = aggregateDailyToWeekly(points);
  else if (range === '5y') points = aggregateDailyToMonthly(points);
  const last = points[points.length - 1] || null;
  const prev = points[points.length - 2] || null;
  return {
    points,
    currency: 'HKD',
    name: historyName,
    exchange: 'HKEX',
    price: last ? last[1] : null,
    previousClose: prev ? prev[1] : null,
    dayHigh: last ? last[4] : null,
    dayLow: last ? last[5] : null,
    volume: last ? last[2] : null,
    chartSource: 'HKEX',
  };
}

async function hkexHsiHistoryBefore(spec, range, beforeTs) {
  if (range === '1d' || range === '1h' || range === '4h') {
    const data = await yahooHistoryBefore('^HSI', range, beforeTs);
    const shift = await hkexIntradayBasis().catch(() => 0);
    data.points = data.points.map((p) => shiftCandle(p, shift));
    return data;
  }
  const spanDays = OLDER_SPAN_DAYS[range] || 365;
  const fromTs = beforeTs - spanDays * 86400000;
  let points = await hkexHsiDailyRange(fromTs, beforeTs - 1);
  if (range === '1w') points = aggregateDailyToWeekly(points);
  else if (range === '5y') points = aggregateDailyToMonthly(points);
  return { points };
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
  if (t === 'CURRENCY') return 'forex';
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
    spark4h: sparkTail(points, 4 * 3600_000, 24),
    sparkHour: hourTail(points),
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
  { kind: 'index', board: 'RTSI', market: 'index' },
  { kind: 'currency', board: 'CETS', market: 'selt', engine: 'currency' },
];

function issUrl(p) { return new URL('https://iss.moex.com' + p); }

/* iss.moex.com использует сертификаты российского НУЦ (Russian Trusted
   Root/Sub CA), которых нет в стандартном хранилище Node — как и у СПБ. */
const ISS_OPTS = { insecure: true };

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
  const engine = b.engine || 'stock';
  const market = b.market || b.kind;
  const url = issUrl(`/iss/engines/${engine}/markets/${market}/boards/${b.board}/securities.json?iss.meta=off&iss.only=securities,marketdata`);
  const json = await getJSON(url, ISS_OPTS);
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

/** Свечи МосБиржи: точки [ts, close, volume, open, high, low].
 *  eng — {engine, market} борда тикера (акции/индексы/валюта CETS). */
async function moexCandles(ticker, range, eng) {
  const cfg = MOEX_RANGE[range] || MOEX_RANGE['1mo'];
  const engine = (eng && eng.engine) || 'stock';
  const market = (eng && eng.market) || 'shares';
  const primary = `/iss/engines/${engine}/markets/${market}/securities/${encodeURIComponent(ticker)}/candles.json`;

  /* --- внутридневной «1Д»: один торговый день --- */
  if (cfg.days == null) {
    const cand = moexDayCandidates();
    for (const from of cand) {
      const url = issUrl(`${primary}?iss.meta=off&interval=${cfg.interval}&from=${fmtYmd(from)}`);
      const json = await getJSON(url, ISS_OPTS);
      const rows = zipIss(json.candles);
      if (rows.length) return rows.map(MOEX_CANDLE_MAP);
    }
    for (const from of cand.slice(0, 2)) {
      const url = issUrl(`/iss/engines/stock/markets/index/boards/SNDX/securities/${encodeURIComponent(ticker)}/candles.json?iss.meta=off&interval=${cfg.interval}&from=${fmtYmd(from)}`);
      const json = await getJSON(url, ISS_OPTS);
      const rows = zipIss(json.candles);
      if (rows.length) return rows.map(MOEX_CANDLE_MAP);
    }
    return [];
  }

  /* --- диапазонные: окнами, т.к. ISS отдаёт не больше 500 свечей за запрос --- */
  const windows = moexCandleWindows(cfg.days, cfg.interval);
  const paths = [
    primary,
    `/iss/engines/stock/markets/index/boards/SNDX/securities/${encodeURIComponent(ticker)}/candles.json`,
  ];
  for (const base of paths) {
    const all = [];
    const seen = new Set();
    /* окна запрашиваются параллельно (по 4) — год часовиков это 15 запросов,
       последовательно они складывались бы в секунды ожидания */
    const chunks = await mapPool(windows, 4, async (w) => {
      const url = issUrl(`${base}?iss.meta=off&interval=${cfg.interval}&from=${fmtYmd(daysAgo(w.start))}&till=${fmtYmd(daysAgo(w.end))}`);
      const json = await getJSON(url, ISS_OPTS);
      return zipIss(json.candles);
    });
    for (const rows of chunks) {
      for (const r of rows) {
        const p = MOEX_CANDLE_MAP(r);
        if (!seen.has(p[0])) { seen.add(p[0]); all.push(p); }
      }
    }
    /* окна идут от старых к новым — порядок уже хронологический */
    if (all.length) return all;
  }
  return [];
}

/** Окна [from, till] (даты) для произвольного интервала ISS, не больше ~500 свечей. */
function moexWindowList(fromDate, tillDate, interval) {
  const perDay = MOEX_PER_DAY[interval] || 1;
  const windowDays = Math.max(1, Math.floor(450 / perDay));
  const out = [];
  const start0 = new Date(fromDate);
  start0.setHours(0, 0, 0, 0);
  const endAll = new Date(tillDate);
  endAll.setHours(0, 0, 0, 0);
  let start = start0;
  while (start.getTime() <= endAll.getTime()) {
    const end = new Date(Math.min(start.getTime() + windowDays * 86400000 - 1, endAll.getTime()));
    out.push({ from: new Date(start), till: end });
    start = new Date(end.getTime() + 86400000);
  }
  return out;
}

/** Свечи МосБиржи за произвольный период [fromDate, tillDate] (для догрузки истории). */
async function moexCandlesBetween(ticker, interval, fromDate, tillDate, eng) {
  const engine = (eng && eng.engine) || 'stock';
  const market = (eng && eng.market) || 'shares';
  const primary = `/iss/engines/${engine}/markets/${market}/securities/${encodeURIComponent(ticker)}/candles.json`;
  const paths = [
    primary,
    `/iss/engines/stock/markets/index/boards/SNDX/securities/${encodeURIComponent(ticker)}/candles.json`,
  ];
  const windows = moexWindowList(fromDate, tillDate, interval);
  if (!windows.length) return [];
  for (const base of paths) {
    const chunks = await mapPool(windows, 4, async (w) => {
      const url = issUrl(`${base}?iss.meta=off&interval=${interval}&from=${fmtYmd(w.from)}&till=${fmtYmd(w.till)}`);
      const json = await getJSON(url, ISS_OPTS);
      return zipIss(json.candles);
    });
    const all = [];
    const seen = new Set();
    for (const rows of chunks) {
      for (const r of rows) {
        const p = MOEX_CANDLE_MAP(r);
        if (!seen.has(p[0])) { seen.add(p[0]); all.push(p); }
      }
    }
    all.sort((a, b) => a[0] - b[0]);
    if (all.length) return all;
  }
  return [];
}

/** Старший кусок истории МосБиржи до beforeTs — для зума колесом на любом ТФ. */
async function moexHistoryBefore(ticker, range, beforeTs) {
  const cfg = MOEX_RANGE[range] || MOEX_RANGE['1mo'];
  let eng = { engine: 'stock', market: 'shares' };
  try { eng = await moexEngineOf(ticker); } catch { /* дефолт */ }
  const spanDays = OLDER_SPAN_DAYS[range] || 365;
  const leadDays = range === '4h' ? 10 : 0;
  const fromDate = new Date(beforeTs - (spanDays + leadDays) * 86400000);
  const tillDate = new Date(beforeTs - 1);
  const pred = moexPredecessor(ticker);
  let pts = [];
  /* текущий тикер существует только с даты смены кода — если ищем строго
     раньше неё, запрос к нему не нужен */
  if (!pred || beforeTs > pred.untilTs) {
    pts = await moexCandlesBetween(ticker, cfg.interval, fromDate, tillDate, eng);
  }
  if (pred) {
    const older = await moexPredecessorCandles(ticker, cfg.interval, fromDate, tillDate, eng);
    if (older.length) pts = mergeCandles(pts, older);
  }
  pts = pts.filter((p) => p[0] < beforeTs);
  if (range === '4h') pts = aggregate4h(pts).filter((p) => p[0] < beforeTs);
  return { points: pts };
}

function moexPredecessor(ticker) {
  return MOEX_PREDECESSORS[String(ticker || '').toUpperCase()] || null;
}

/** Свечи предшественника за период (строго до даты смены тикера). */
async function moexPredecessorCandles(ticker, interval, fromDate, tillDate, eng) {
  const pred = moexPredecessor(ticker);
  if (!pred) return [];
  const endTs = Math.min(tillDate.getTime(), pred.untilTs - 1);
  if (endTs < fromDate.getTime()) return [];
  try {
    const pts = await moexCandlesBetween(pred.ticker, interval, fromDate, new Date(endTs), eng);
    return pts.filter((p) => p[0] < pred.untilTs && p[0] <= endTs);
  } catch { return []; }
}

/** Слить два ряда свечей по времени без дублей. */
function mergeCandles(a, b) {
  const out = [];
  const seen = new Set();
  for (const list of [a || [], b || []]) {
    for (const p of list) {
      if (!p || seen.has(p[0])) continue;
      seen.add(p[0]);
      out.push(p);
    }
  }
  out.sort((x, y) => x[0] - y[0]);
  return out;
}

/** Свечи текущей сессии (сырые, 10-минутки) — кэш 60 с. */
async function moexSpark(ticker, eng) {
  const cached = moexSparkCache.get(ticker);
  if (cached && Date.now() - cached.at < MOEX_SPARK_TTL) return cached.points;
  let points = downsample(await moexCandles(ticker, '1d', eng), 60);
  /* сессия только началась (мало свечей) — показываем последний полный день */
  if (points.length < 5) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const from = lastTradingDay();
    if (fmtYmd(from) !== fmtYmd(today)) {
      const engine = (eng && eng.engine) || 'stock';
      const market = (eng && eng.market) || 'shares';
      const base = `/iss/engines/${engine}/markets/${market}/securities/${encodeURIComponent(ticker)}/candles.json`;
      const url = issUrl(`${base}?iss.meta=off&interval=10&from=${fmtYmd(from)}`);
      const json = await getJSON(url, ISS_OPTS).catch(() => null);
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
  const isCurrency = board.kind === 'currency';
  const eng = { engine: board.engine || 'stock', market: board.market || board.kind };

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

  const dayRaw = await moexSpark(ticker, eng).catch(() => []);

  /* время последней сделки — чтобы отличать «торги идут» от «рынок закрыт» */
  let lastTradeTime = null;
  const upd = String(md.UPDATETIME || '');
  if (/^\d{2}:\d{2}:\d{2}$/.test(upd)) {
    const t = Date.parse(`${fmtYmd(new Date())}T${upd}+03:00`);
    if (Number.isFinite(t)) lastTradeTime = t;
  }

  return {
    source: 'MOEX',
    notFound: false,
    symbol: 'MOEX:' + ticker,
    category: isIndex ? 'index' : (isCurrency ? 'forex' : 'russia'),
    name: s.SHORTNAME || s.SECNAME || ticker,
    fullName: s.SECNAME || s.SHORTNAME || ticker,
    exchange: isCurrency ? 'МосБиржа · Валютный рынок' : 'МосБиржа',
    currency: isIndex ? null : (isCurrency ? (s.CURRENCYID || 'RUB') : 'RUB'),
    price,
    previousClose,
    change,
    changePercent,
    dayHigh,
    dayLow,
    volume,
    lastTradeTime,
    marketTime: md.SYSTIME ? parseMoexTime(md.SYSTIME) : Date.now(),
    spark: downsample(dayRaw, 60),
    spark4h: sparkTail(dayRaw, 4 * 3600_000, 24),
    sparkHour: hourTail(dayRaw),
  };
}

/** Движок/рынок ISS для тикера (акции, индексы, валюта CETS). */
async function moexEngineOf(ticker) {
  try {
    const item = await moexFind(ticker);
    if (item) {
      return { engine: item.board.engine || 'stock', market: item.board.market || item.board.kind };
    }
  } catch { /* дефолт ниже */ }
  return { engine: 'stock', market: 'shares' };
}

/** Дополнение внутридневных свечей «живым» баром из текущей цены.
 *  ISS отдаёт candles с задержкой (~15–30 мин), а marketdata — реальное время,
 *  поэтому последний (формирующийся) бар дорисовываем по LAST. */
function appendLiveBar(points, price, lastTradeTs, stepMs) {
  if (price == null || !lastTradeTs || !stepMs) return points;
  if (Date.now() - lastTradeTs > 30 * 60_000) return points; /* торги не идут */
  if (!points.length) return points;
  const bucket = Math.floor(Date.now() / stepMs) * stepMs;
  const lastTs = points[points.length - 1][0];
  if (bucket === lastTs) {
    /* текущий бар уже есть (ISS отдал его с задержкой) — обновляем его хвост */
    const last = points[points.length - 1];
    last[1] = price;
    if (last[4] == null || price > last[4]) last[4] = price;
    if (last[5] == null || price < last[5]) last[5] = price;
    return points;
  }
  if (bucket <= lastTs) return points;
  const prevClose = points[points.length - 1][1];
  points.push([
    bucket,
    price,
    null,
    prevClose,
    Math.max(prevClose, price),
    Math.min(prevClose, price),
  ]);
  return points;
}

async function moexHistory(ticker, range) {
  const eng = await moexEngineOf(ticker);
  const cfg = MOEX_RANGE[range] || MOEX_RANGE['1mo'];
  let points = await moexCandles(ticker, range, eng);
  /* преемник (например, YDEX после YNDX): подклеиваем историю старого кода
     до даты смены тикера, чтобы график не начинался с 2024 года */
  if (cfg.days != null) {
    const pred = moexPredecessor(ticker);
    if (pred) {
      const fromDate = daysAgo(cfg.days);
      if (fromDate.getTime() < pred.untilTs) {
        const older = await moexPredecessorCandles(ticker, cfg.interval, fromDate, new Date(Date.now()), eng);
        if (older.length) points = mergeCandles(older, points);
      }
    }
  }
  let meta = {};
  try { meta = await moexQuote(ticker); }
  catch (err) { if (err.code === 'NOT_FOUND') throw err; }
  /* внутридневные свечи — дополняем живым баром по текущей цене */
  if (meta.price != null && meta.lastTradeTime) {
    const stepMin = ({ '10': 10, '60': 60 })[cfg.interval];
    if (stepMin) appendLiveBar(points, meta.price, meta.lastTradeTime, stepMin * 60_000);
  }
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
    const json = await getJSON(issUrl(`/iss/securities.json?q=${encodeURIComponent(q)}&iss.meta=off`), ISS_OPTS);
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

const MOEX_SEARCH_TYPES = new Set(['common_share', 'preferred_share', 'depositary_receipt', 'stock_index', 'currency']);

/* ================================================================
 *  Непрерывные фьючерсы FORTS: MX1! (индекс МосБиржи) и BR1! (Brent)
 *
 *  Оба тикера — склейка последовательных контрактов с рынка FORTS.
 *  Разрыв контанго/бэквордации на стыке компенсируется true-backward
 *  adjustment: текущий сегмент остаётся в реальных ценах, более старые
 *  сдвигаются к его уровню через разрывы, серия получается непрерывной.
 *
 *  MX1! — квартальные контракты MX (MXZ6, MXH7, MXM7, MXU7, ...):
 *    ролл за 2 дня до третьей пятницы месяца экспирации (экспирация
 *    у MIX фактически третий четверг, ролл по ТЗ раньше).
 *  BR1! — месячные контракты BR (BRF7, BRG7, ...), торгуются до первого
 *    рабочего дня месяца экспирации: даты берём из ISS, ролл за 2 дня
 *    до последнего дня торгов контракта.
 * ================================================================ */

const FORTS_BASE = '/iss/engines/futures/markets/forts/boards/RFUD';
const CF_ROLL_SHIFT = 2;              // за сколько дней до экспирации ролл
const CF_TTL = 60_000;
const cfCache = new Map();            // 'MX1!:1mo' -> { at, data }

const MX_ROLL_MONTHS = [2, 5, 8, 11]; // март/июнь/сентябрь/декабрь (JS-месяцы)
const MX_MONTH_CODE = { 2: 'H', 5: 'M', 8: 'U', 11: 'Z' };

function thirdFridayDay(y, m0) {
  for (let d = 15; d <= 21; d++) {
    if (new Date(Date.UTC(y, m0, d)).getUTCDay() === 5) return d;
  }
  return 15;
}

/** Полночь МСК дня ролла: третья пятница месяца экспирации минус N дней. */
function mxRollTs(y, m0) {
  return Date.UTC(y, m0, thirdFridayDay(y, m0) - CF_ROLL_SHIFT) - 3 * 3600 * 1000;
}

function mxSecid(y, m0) {
  return 'MX' + MX_MONTH_CODE[m0] + String(y % 10);
}

/** Сегменты непрерывного ряда от fromTs до сейчас (от старых к новым). */
function mxSegments(fromTs) {
  const now = Date.now();
  const out = [];
  const quarters = [];
  const d0 = new Date(fromTs);
  d0.setUTCMonth(d0.getUTCMonth() - 6);
  const endY = Math.max(d0.getUTCFullYear() + 2, new Date(now).getUTCFullYear() + 3);
  for (let y = d0.getUTCFullYear() - 1; y <= endY; y++) {
    for (const m0 of MX_ROLL_MONTHS) quarters.push({ y, m0 });
  }
  quarters.sort((a, b) => mxRollTs(a.y, a.m0) - mxRollTs(b.y, b.m0));
  let prev = fromTs;
  for (const q of quarters) {
    const roll = mxRollTs(q.y, q.m0);
    if (roll <= fromTs) continue;
    const from = Math.max(fromTs, prev);
    const till = Math.min(roll, now);
    if (till > from) out.push({ secid: mxSecid(q.y, q.m0), fromTs: from, tillTs: till });
    prev = roll;
    if (roll > now) break;
  }
  return out;
}

/** Параллельная обработка списка с ограничением одновременных запросов. */
async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Свечи ISS (акции/фьючерсы) окнами по календарным дням (лимит ~500). */
async function issCandlesWindows(basePath, interval, fromDate, tillDate, perDay) {
  const out = [];
  const seen = new Set();
  const windowDays = Math.max(1, Math.floor(450 / perDay));
  let start = new Date(fromDate);
  start.setHours(0, 0, 0, 0);
  while (start.getTime() <= tillDate.getTime()) {
    const end = new Date(Math.min(start.getTime() + windowDays * 86400000 - 1, tillDate.getTime()));
    const url = issUrl(`${basePath}?iss.meta=off&interval=${interval}&from=${fmtYmd(start)}&till=${fmtYmd(end)}`);
    const json = await getJSON(url, ISS_OPTS);
    for (const r of zipIss(json.candles)) {
      const p = MOEX_CANDLE_MAP(r);
      if (!seen.has(p[0])) { seen.add(p[0]); out.push(p); }
    }
    start = new Date(end.getTime() + 86400000);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

/* ================================================================
 *  BR1! — месячные контракты BR (BRF7, BRG7, …)
 *  Экспирация приходится на начало месяца контракта, поэтому сектор
 *  роллов строится по календарю; свечи истёкших контрактов ISS отдаёт.
 * ================================================================ */

const CF_MONTH_CODE = { 0: 'F', 1: 'G', 2: 'H', 3: 'J', 4: 'K', 5: 'M', 6: 'N', 7: 'Q', 8: 'U', 9: 'V', 10: 'X', 11: 'Z' };

/** Начало месяца с поправкой на выходные (праздники РФ не учитываем:
 *  сдвиг на день-два не ломает склейку — стык правится по фактическим close). */
function firstBusinessDayTs(y, m0) {
  for (let d = 1; d <= 8; d++) {
    const wd = new Date(Date.UTC(y, m0, d)).getUTCDay();
    if (wd !== 0 && wd !== 6) return Date.UTC(y, m0, d);
  }
  return Date.UTC(y, m0, 1);
}

function brRollTs(y, m0) {
  return firstBusinessDayTs(y, m0) - CF_ROLL_SHIFT * 86400000 - 3 * 3600 * 1000;
}

function brSecid(y, m0) {
  return 'BR' + CF_MONTH_CODE[m0] + String(y % 10);
}

/** Сегменты непрерывного ряда BR от fromTs до сейчас (от старых к новым).
 *  Контракт с меткой месяца M экспирируется в начале месяца M, поэтому
 *  фронтом он является в интервале [ролл(M-1), ролл(M)) — в отличие от
 *  квартальных MIX, которые живут до конца своего месяца. */
function brSegments(fromTs) {
  const now = Date.now();
  const out = [];
  const months = [];
  const d0 = new Date(fromTs);
  const endY = Math.max(d0.getUTCFullYear() + 2, new Date(now).getUTCFullYear() + 3);
  for (let y = d0.getUTCFullYear() - 1; y <= endY; y++) {
    for (let m0 = 0; m0 < 12; m0++) months.push({ y, m0 });
  }
  months.sort((a, b) => brRollTs(a.y, a.m0) - brRollTs(b.y, b.m0));
  let prev = fromTs;
  for (let i = 1; i < months.length; i++) {
    const m = months[i];
    const roll = brRollTs(m.y, m.m0);
    if (roll <= fromTs) continue;
    const till = Math.min(roll, now);
    if (till > prev) out.push({ secid: brSecid(m.y, m.m0), fromTs: prev, tillTs: till });
    prev = Math.max(prev, roll);
    if (roll >= now) break;
  }
  return out;
}

/* ================================================================
 *  Реестр непрерывных тикеров
 * ================================================================ */

const CONTINUOUS_FUTURES = {
  'MX1!': {
    symbol: 'MX1!',
    category: 'index',
    currency: null, /* пункты индекса */
    exchange: 'МосБиржа · FORTS',
    shortName: (s) => (s.SHORTNAME || 'MIX') + ' · MX1!',
    fullName: 'Фьючерс на Индекс МосБиржи (MIX), непрерывная склейка',
    historyName: 'Фьючерс MIX · MX1! (непрерывный)',
    rollNote: `ролл за ${CF_ROLL_SHIFT} дн. до 3-й пятницы`,
    segments: async (fromTs) => mxSegments(fromTs),
    search: /^mx/i,
    searchName: 'Фьючерс MIX — Индекс МосБиржи (склейка контрактов)',
  },
  'BR1!': {
    symbol: 'BR1!',
    category: 'commodity',
    currency: 'USD',
    exchange: 'МосБиржа · FORTS',
    shortName: (s) => (s.SHORTNAME || 'BR') + ' · BR1!',
    fullName: 'Фьючерс на нефть Brent (BR), непрерывная склейка',
    historyName: 'Фьючерс Brent · BR1! (непрерывный)',
    rollNote: `ролл за ${CF_ROLL_SHIFT} дн. до последнего дня торгов`,
    segments: async (fromTs) => brSegments(fromTs),
    search: /^(br|brent|нефт)/i,
    searchName: 'Фьючерс Brent — нефть (склейка контрактов)',
  },
  /* E-mini Nasdaq-100: Yahoo отдаёт непрерывный NQ=F; держим тикер NQ1! как есть */
  'NQ1!': {
    symbol: 'NQ1!',
    category: 'index',
    currency: 'USD',
    exchange: 'CME',
    shortName: () => 'NASDAQ 100 E-mini Futures',
    fullName: 'NASDAQ 100 E-mini Futures · NQ1! (CME)',
    historyName: 'NASDAQ 100 E-mini Futures · NQ1!',
    rollNote: 'непрерывный фьючерс Yahoo (NQ=F)',
    yahooTicker: 'NQ=F',
    search: /^(nq|nasdaq|наздак|энкью)/i,
    searchName: 'Фьючерс Nasdaq-100 — NQ1! (непрерывный)',
  },
  /* Hang Seng Index Futures: котировки и дневки — с HKEX, интрадей — ^HSI */
  'HSI1!': {
    symbol: 'HSI1!',
    category: 'index',
    currency: 'HKD',
    exchange: 'HKEX',
    shortName: () => 'Hang Seng Index Futures',
    fullName: 'Hang Seng Index Futures · HSI1! (HKEX)',
    historyName: 'Hang Seng Index Futures · HSI1!',
    rollNote: 'фьючерс HKEX (фронт-месяц)',
    hkexHsi: true,
    search: /^(hsi|hang\s*seng|ханг|хенг|хси|хсери)/i,
    searchName: 'Фьючерс Hang Seng — HSI1! (непрерывный)',
  },
};

/** Котировка непрерывного тикера: текущий фронт-контракт с FORTS. */
async function cfQuote(spec) {
  const segs = await spec.segments(Date.now() - 7 * 86400000);
  const front = segs.length ? segs[segs.length - 1] : null;
  if (!front) throw notFoundErr(`Контракты ${spec.symbol} недоступны`);
  const url = issUrl(`${FORTS_BASE}/securities/${front.secid}.json?iss.meta=off&iss.only=securities,marketdata`);
  const json = await getJSON(url, ISS_OPTS);
  const s = zipIss(json.securities)[0] || {};
  const md = zipIss(json.marketdata)[0] || {};
  const price = numOrNull(md.LAST);
  const previousClose = numOrNull(s.PREVPRICE) != null ? numOrNull(s.PREVPRICE) : numOrNull(s.PREVSETTLEPRICE);
  if (price == null) throw notFoundErr(`FORTS не вернул цену ${spec.symbol}`);
  const change = price != null && previousClose != null ? round2(price - previousClose) : null;
  const changePercent = change != null && previousClose ? round2((change / previousClose) * 100) : null;

  let spark = [];
  let spark4h = [];
  let sparkHour = [];
  try {
    const dayPts = await issCandlesWindows(
      `${FORTS_BASE}/securities/${front.secid}/candles.json`, '10', lastTradingDay(), new Date(), 100);
    spark = downsample(dayPts, 60);
    spark4h = sparkTail(dayPts, 4 * 3600_000, 24);
    sparkHour = hourTail(dayPts);
  } catch { /* спарки опциональны */ }

  return {
    source: 'MOEX',
    notFound: false,
    symbol: spec.symbol,
    category: spec.category,
    name: spec.shortName(s),
    fullName: spec.fullName,
    exchange: spec.exchange,
    currency: spec.currency,
    price,
    previousClose,
    change,
    changePercent,
    dayHigh: numOrNull(md.HIGH),
    dayLow: numOrNull(md.LOW),
    volume: numOrNull(md.VOLTODAY),
    marketTime: md.SYSTIME ? parseMoexTime(md.SYSTIME) : Date.now(),
    spark,
    spark4h,
    sparkHour,
  };
}

/** Close старого контракта на баре, ближайшем к первому бару нового
 *  сегмента — тот же день ролла (корректная пара для замера разрыва). */
function mxCloseNear(points, targetTs, notLaterTs) {
  let best = null;
  let bestD = Infinity;
  for (const p of points) {
    if (p[0] > notLaterTs) break;
    const d = Math.abs(p[0] - targetTs);
    if (d < bestD) { bestD = d; best = p[1]; }
  }
  return best;
}

/** История непрерывного тикера: сегменты контрактов + backward adjustment. */
async function cfHistory(spec, range) {
  const cacheKey = `${spec.symbol}:${range}`;
  const cached = cfCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CF_TTL) return cached.data;

  const cfg = MOEX_RANGE[range] || MOEX_RANGE['1mo'];
  const fromTs = (cfg.days == null ? lastTradingDay() : daysAgo(cfg.days)).getTime();
  const segments = await spec.segments(fromTs);
  const perDay = MOEX_PER_DAY[cfg.interval] || 17;

  const segArrays = [];
  const loaded = await mapPool(segments, 4, async (seg) => {
    try {
      const points = await issCandlesWindows(
        `${FORTS_BASE}/securities/${seg.secid}/candles.json`,
        cfg.interval, new Date(seg.fromTs), new Date(seg.tillTs + 86400000), perDay);
      return points.length ? { seg, points } : null;
    } catch {
      return null; /* контракт недоступен — сегмент пропущен */
    }
  });
  for (const item of loaded) if (item) segArrays.push(item);
  if (!segArrays.length) throw httpErr(503, `Свечи контрактов ${spec.symbol} недоступны`);

  /* true-backward adjustment: свежий сегмент — реальные цены (сдвиг 0),
     каждый более старый подтягивается к уровню нового через разрыв ролла.
     Разрыв = close нового минус close старого на ОДНОМ дне ролла
     (обе бумаги торгуются в день перехода). */
  const add = new Array(segArrays.length).fill(0);
  let cum = 0;
  for (let i = segArrays.length - 1; i >= 0; i--) {
    add[i] = cum;
    if (i > 0) {
      const newFirst = segArrays[i].points[0];
      const rollTs = segArrays[i].seg.fromTs;
      const oldClose = mxCloseNear(segArrays[i - 1].points, newFirst[0], rollTs + 86400000 - 1);
      if (oldClose != null) cum += newFirst[1] - oldClose;
    }
  }

  const points = [];
  const seenTs = new Set();
  segArrays.forEach((sa, i) => {
    for (const p of sa.points) {
      if (p[0] >= sa.seg.tillTs && i < segArrays.length - 1) continue; /* день ролла покажет новый контракт */
      const adj = [
        p[0],
        round2(p[1] + add[i]),
        p[2] != null ? p[2] : null,
        p[3] != null ? round2(p[3] + add[i]) : null,
        p[4] != null ? round2(p[4] + add[i]) : null,
        p[5] != null ? round2(p[5] + add[i]) : null,
      ];
      if (!seenTs.has(adj[0])) { seenTs.add(adj[0]); points.push(adj); }
    }
  });
  points.sort((a, b) => a[0] - b[0]);

  const data = {
    points,
    currency: spec.currency,
    name: spec.historyName,
    exchange: spec.exchange,
    price: points.length ? points[points.length - 1][1] : null,
    previousClose: null,
    chartSource: `MOEX ISS · склейка ${segArrays.length} контрактов, ${spec.rollNote}`,
  };
  cfCache.set(cacheKey, { at: Date.now(), data });
  return data;
}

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
  /* Цена СПБ — живая только если по бумаге сегодня были сделки.
     У иностранных бумаг (eqf) торги остановлены, но API всё равно отдаёт
     currentPrice — это замороженная цена 2023 года (AAPL 177, QQQ 361).
     Без сделок price = null, и spbQuoteFull подставит МосБиржу или Yahoo. */
  const trades = spbNum(row.tradesNumTotalAggr);
  const hasTrades = trades != null && trades > 0;
  const price = hasTrades ? spbNum(row.currentPrice) : null;
  const changePercent = hasTrades ? spbPct(row.diffCurClose) : null;
  let previousClose = null;
  let change = null;
  if (price != null && changePercent != null) {
    previousClose = round2(price / (1 + changePercent / 100));
    change = round2(price - previousClose);
  }
  return {
    source: 'SPB',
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
    /* время последней сделки СПБ не отдаёт; без сделок не выдумываем «сейчас» */
    marketTime: hasTrades ? Date.now() : null,
    spark: [],
  };
}

/**
 * Полная котировка СПБ.
 *
 * Иностранные бумаги СПБ (eqf) не торгуются (торги остановлены): СПБ-цены
 * для них — замороженный архив, поэтому СПБ-данные для них не используем
 * вовсе. Отдаём ту же бумагу с Yahoo и помечаем resolved = обычный тикер
 * (SPB:AAPL → AAPL): интерфейс заменит тикер в списке, и не будет ни
 * «СПБ Биржи» с ценами Yahoo, ни двух одинаковых Apple.
 *
 * Российские бумаги СПБ — живая площадка; если сегодня сделок ещё не было
 * (выходной/начало дня), цена берётся с МосБиржи, площадка в ответе — честно
 * МосБиржа, без пояснительных записок.
 */
async function spbQuoteFull(ticker) {
  const base = await spbQuote(ticker);

  if (base.kind !== 'rus') {
    try {
      const yq = await yahooQuote(ticker);
      return {
        ...yq,
        symbol: 'SPB:' + ticker,
        resolved: ticker,
        alias: 'SPB:' + ticker,
      };
    } catch {
      return { ...base, unavailable: true, exchange: 'Yahoo Finance' };
    }
  }

  if (base.price != null) {
    const [mq, spark, sparkHour, spark4h] = await Promise.all([
      moexQuote(ticker).catch(() => null),
      spbFallbackSpark(ticker).catch(() => base.spark),
      spbFallbackSparkHour(ticker).catch(() => []),
      spbFallbackSpark4h(ticker).catch(() => []),
    ]);
    /* СПБ не отдаёт изменение к прошлому закрытию (− в diffCurClose) —
       берём прошлое закрытие с МосБиржи, цену оставляем СПБ */
    if (mq && mq.previousClose != null) {
      base.previousClose = mq.previousClose;
      base.change = round2(base.price - mq.previousClose);
      base.changePercent = round2((base.change / mq.previousClose) * 100);
    }
    base.spark = spark;
    base.sparkHour = sparkHour;
    base.spark4h = spark4h;
    return base;
  }

  try {
    const mq = await moexQuote(ticker);
    return {
      ...mq,
      symbol: 'SPB:' + ticker,
      exchange: mq.exchange || 'МосБиржа',
      name: base.name || mq.name,
      fullName: base.fullName || mq.fullName,
    };
  } catch {
    return base;
  }
}

/* Спарклайны СПБ-бумаги без сделок — по свечам МосБиржи (та же российская бумага). */
async function spbFallbackSpark(ticker) {
  return downsample(await moexSpark(ticker), 60);
}

async function spbFallbackSparkHour(ticker) {
  return hourTail(await moexSpark(ticker));
}

async function spbFallbackSpark4h(ticker) {
  return sparkTail(await moexSpark(ticker), 4 * 3600_000, 24);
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

/** Старший кусок истории для СПБ-тикера (та же логика источника, что spbHistory). */
async function spbHistoryBefore(ticker, range, beforeTs) {
  ticker = String(ticker).toUpperCase();
  let rus = null;
  try { rus = await spbList('rus'); } catch { /* СПБ недоступен — пробуем МосБиржу */ }
  if ((rus && rus.has(ticker)) || rus == null) {
    try {
      const data = await moexHistoryBefore(ticker, range, beforeTs);
      if (data.points.length) return { ...data, chartSource: 'МосБиржа (та же бумага)' };
    } catch { /* нет на МосБирже — дальше */ }
  }
  const data = await yahooHistoryBefore(ticker, range, beforeTs);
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

/** Хвост свечей за окно (для мини-графиков «4Ч»/«Час» в списке):
 *  свечи за последние windowMs; если их меньше двух — последние
 *  fallbackCount свечей сессии. */
function sparkTail(points, windowMs, fallbackCount) {
  if (!points || points.length < 2) return points || [];
  const lastTs = points[points.length - 1][0];
  const tail = points.filter((p) => p[0] >= lastTs - windowMs);
  if (tail.length >= 2) return tail;
  return points.slice(-Math.min(fallbackCount, points.length));
}

/** Последний час движения (для мини-графика «Час» в списке). */
function hourTail(points) {
  return sparkTail(points, 3600_000, 6);
}

/* ================================================================
 *  Единая выдача котировок и историй
 * ================================================================ */

/**
 * Котировка с учётом псевдонимов: IRUS2 -> MOEX:MCFTR, HSI1! -> ^HSI,
 * USDRUBF -> USDRUB=X, BRENT -> BZ=F. В ответе — поля resolved и alias,
 * чтобы интерфейс показал, во что превратился тикер.
 */
async function getQuote(raw) {
  const typed = normalizeSymbolInput(raw);
  const tv = fromTvSymbol(typed);
  const input = tv || typed;
  const alias = resolveSymbolAlias(input);
  const q = await getQuoteCore(alias ? alias.to : input);
  const resolved = alias ? alias.to : input;
  if (q && resolved !== typed) {
    /* symbol — ИСХОДНЫЙ тикер: интерфейс ищет строку списка именно по нему,
       затем заменяет её на resolved и показывает подсказку. */
    q.symbol = typed;
    q.resolved = resolved;
    q.alias = typed;
  }
  return normalizeQuote(q);
}

async function getQuoteCore(raw) {
  const rawUp = String(raw).toUpperCase();
  const parsed = parseSymbol(rawUp);

  /* непрерывные фьючерсы FORTS (MX1!, BR1!), HKEX (HSI1!) и Yahoo (NQ1!) */
  const cf = CONTINUOUS_FUTURES[rawUp];
  if (cf && cf.hkexHsi) {
    try {
      return await hkexHsiQuote();
    } catch (err) {
      if (err.code === 'NOT_FOUND') return { symbol: rawUp, notFound: true };
      log(`HKEX недоступен для ${rawUp}: ${err.message}`);
      return { symbol: rawUp, unavailable: true, source: 'HKEX', exchange: cf.exchange };
    }
  }
  if (cf && cf.yahooTicker) {
    try {
      const q = await yahooQuote(cf.yahooTicker);
      return {
        ...q,
        symbol: rawUp,
        category: cf.category || q.category,
        name: cf.shortName ? cf.shortName({}) : cf.historyName,
        fullName: cf.fullName || q.fullName,
        currency: cf.currency || q.currency,
        exchange: cf.exchange || q.exchange,
      };
    } catch (err) {
      if (err.code === 'NOT_FOUND') return { symbol: rawUp, notFound: true };
      log(`Yahoo недоступен для ${rawUp}: ${err.message}`);
      return { symbol: rawUp, unavailable: true, source: 'YF', exchange: cf.exchange };
    }
  }
  if (cf) {
    try {
      return await cfQuote(cf);
    } catch (err) {
      if (err.code === 'NOT_FOUND') return { symbol: rawUp, notFound: true };
      log(`FORTS недоступен для ${rawUp}: ${err.message}`);
      return { symbol: rawUp, unavailable: true, source: 'MOEX', exchange: cf.exchange };
    }
  }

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

async function getHistory(raw, range) {
  const input = normalizeSymbolInput(raw);
  const alias = resolveSymbolAlias(input);
  const data = await getHistoryCore(alias ? alias.to : input, range);
  if (alias && data) {
    data.resolved = alias.to;
    data.alias = alias.from;
  }
  return data;
}

/**
 * Старший кусок истории того же ТФ до beforeTs (мс) — общий механизм для
 * зума колесом на всех таймфреймах. Возвращает только точки; метаданные
 * (цена, валюта, название) у клиента уже есть из первичной загрузки.
 */
async function getHistoryBefore(raw, range, beforeTs) {
  const input = normalizeSymbolInput(raw);
  const alias = resolveSymbolAlias(input);
  const data = await getHistoryBeforeCore(alias ? alias.to : input, range, beforeTs);
  if (alias && data) {
    data.resolved = alias.to;
    data.alias = alias.from;
  }
  return data;
}

async function getHistoryBeforeCore(raw, range, beforeTs) {
  const rawUp = fromTvSymbol(raw) || String(raw).toUpperCase();
  const parsed = parseSymbol(rawUp);
  const rng = RANGES.includes(range) ? range : '4h';
  /* непрерывные фьючерсы: HSI1! (HKEX) и NQ1! (Yahoo) умеют догрузку, FORTS-склейка — нет */
  const cf = CONTINUOUS_FUTURES[rawUp];
  if (cf && cf.hkexHsi) {
    try {
      const data = await hkexHsiHistoryBefore(cf, rng, beforeTs);
      return { symbol: rawUp, range: rng, chartSource: 'HKEX', points: data.points };
    } catch {
      return { symbol: rawUp, range: rng, points: [] };
    }
  }
  if (cf && cf.yahooTicker) {
    try {
      const data = await yahooHistoryBefore(cf.yahooTicker, rng, beforeTs);
      return { symbol: rawUp, range: rng, chartSource: 'Yahoo Finance', points: data.points };
    } catch {
      return { symbol: rawUp, range: rng, points: [] };
    }
  }
  if (cf) {
    return { symbol: rawUp, range: rng, points: [] };
  }
  if (parsed.source === 'MOEX') {
    const data = await moexHistoryBefore(parsed.ticker, rng, beforeTs);
    return { symbol: rawUp, range: rng, chartSource: 'MOEX ISS', ...data };
  }
  if (parsed.source === 'SPB') {
    const data = await spbHistoryBefore(parsed.ticker, rng, beforeTs);
    return { symbol: rawUp, range: rng, ...data };
  }
  try {
    const data = await yahooHistoryBefore(parsed.ticker, rng, beforeTs);
    return { symbol: rawUp, range: rng, chartSource: 'Yahoo Finance', ...data };
  } catch (err) {
    log(`Старая история Yahoo недоступна для ${rawUp}: ${err.message}`);
    try {
      const data = await moexHistoryBefore(parsed.ticker, rng, beforeTs);
      if (data.points.length) {
        return { symbol: rawUp, range: rng, chartSource: 'MOEX ISS', resolved: 'MOEX:' + parsed.ticker, ...data };
      }
    } catch { /* дальше */ }
    try {
      const data = await spbHistoryBefore(parsed.ticker, rng, beforeTs);
      if (data.points.length) {
        return { symbol: rawUp, range: rng, resolved: 'SPB:' + parsed.ticker, ...data };
      }
    } catch { /* дальше */ }
    return { symbol: rawUp, range: rng, points: [] };
  }
}

async function getHistoryCore(raw, range) {
  const rawUp = fromTvSymbol(raw) || String(raw).toUpperCase();
  const parsed = parseSymbol(rawUp);
  const rng = RANGES.includes(range) ? range : '4h';

  const canonical = rng === '4h' ? '4h' : null;

  /* непрерывные фьючерсы: HKEX (HSI1!), Yahoo (NQ1!) и FORTS (MX1!, BR1!) */
  const cf = CONTINUOUS_FUTURES[rawUp];
  if (cf && cf.hkexHsi) {
    try {
      const data = await hkexHsiHistory(cf, rng);
      return {
        symbol: rawUp, range: rng,
        interval: canonical || ({ '1d': '5m', '1h': '1h', '1y': '1d', '1w': '1wk', '5y': '1mo' }[rng] || '1d'),
        ...data,
      };
    } catch (err) {
      if (err.code === 'NOT_FOUND') {
        const nf = notFoundErr(`Тикер ${rawUp} не найден`);
        nf.status = 404;
        throw nf;
      }
      log(`История ${rawUp} недоступна: ${err.message}`);
      throw httpErr(503, `HKEX недоступен: ${err.message}`);
    }
  }
  if (cf && cf.yahooTicker) {
    try {
      const data = await yahooHistory(cf.yahooTicker, rng);
      if (rng === '4h') data.points = aggregate4h(data.points);
      return {
        symbol: rawUp, range: rng,
        interval: canonical || (YF_RANGE[rng] || YF_RANGE['1mo']).interval,
        chartSource: 'Yahoo Finance',
        ...data,
        name: cf.historyName || data.name,
        fullName: cf.fullName || data.fullName,
        currency: cf.currency || data.currency,
      };
    } catch (err) {
      if (err.code === 'NOT_FOUND') {
        const nf = notFoundErr(`Тикер ${rawUp} не найден`);
        nf.status = 404;
        throw nf;
      }
      log(`История ${rawUp} недоступна: ${err.message}`);
      throw httpErr(503, `Yahoo Finance недоступен: ${err.message}`);
    }
  }
  if (cf) {
    try {
      const data = await cfHistory(cf, rng);
      /* внутридневные свечи FORTS дополняем живым баром из текущей котировки */
      if (rng === '1d' || rng === '1h' || rng === '4h') {
        try {
          const q = await cfQuote(cf);
          const stepMs = rng === '1d' ? 10 * 60_000 : 60 * 60_000;
          appendLiveBar(data.points, q.price, q.marketTime, stepMs);
        } catch { /* без живого бара */ }
      }
      if (rng === '4h') data.points = aggregate4h(data.points);
      if (data.points.length) data.price = data.points[data.points.length - 1][1];
      return {
        symbol: rawUp, range: rng,
        interval: canonical || (MOEX_RANGE[rng] || MOEX_RANGE['1mo']).label,
        ...data,
      };
    } catch (err) {
      if (err.code === 'NOT_FOUND') {
        const nf = notFoundErr(`Тикер ${rawUp} не найден`);
        nf.status = 404;
        throw nf;
      }
      log(`История ${rawUp} недоступна: ${err.message}`);
      throw httpErr(503, `FORTS недоступен: ${err.message}`);
    }
  }

  /* ---- МосБиржа ---- */
  if (parsed.source === 'MOEX') {
    try {
      const data = await moexHistory(parsed.ticker, rng);
      let interval = canonical || (MOEX_RANGE[rng] || MOEX_RANGE['1mo']).label;
      /* у некоторых индексов (например, MCFTR) нет интрадей-свечей —
         показываем дневную историю вместо пустого графика */
      if (!data.points.length && (rng === '1d' || rng === '1h' || rng === '4h')) {
        const daily = await moexHistory(parsed.ticker, '1y');
        if (daily.points.length) {
          data.points = daily.points;
          interval = '1d';
          data.fallbackRange = '1y';
        }
      }
      if (rng === '4h' && !data.fallbackRange) data.points = aggregate4h(data.points);
      return {
        symbol: rawUp, range: rng,
        interval,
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
  /* символ TradingView целиком: NYMEX:CL1!, RUS-BR1!, BINANCE:BTCUSDT … */
  const tv = fromTvSymbol(q);
  if (tv) {
    items.push({
      symbol: tv,
      name: `Символ TradingView · ${q.trim()}`,
      exchange: 'TradingView',
      type: 'tradingview',
    });
    seen.add(tv.toUpperCase());
  }
  /* непрерывные фьючерсы FORTS — по любому запросу про MX, BR, Brent … */
  const qt = q.trim();
  for (const spec of Object.values(CONTINUOUS_FUTURES)) {
    if (!spec.search.test(qt)) continue;
    items.push({
      symbol: spec.symbol,
      name: spec.searchName,
      exchange: spec.exchange,
      type: 'futures',
    });
    seen.add(spec.symbol);
  }
  /* псевдонимы TradingView: IRUS2, BRENT, USDRUBF … */
  const nq = normalizeSymbolInput(q);
  if (nq.length >= 2) {
    for (const [from, a] of SYMBOL_ALIASES) {
      const hay = (from + ' ' + a.label).toLowerCase();
      if (!(from.startsWith(nq) || (nq.length >= 4 && hay.includes(nq.toLowerCase())))) continue;
      if (seen.has(a.to.toUpperCase())) continue;
      seen.add(a.to.toUpperCase());
      items.push({
        symbol: a.to,
        name: `${a.label} · ${from}`,
        exchange: 'TradingView-псевдоним',
        type: 'alias',
      });
      if (items.length >= 10) break;
    }
  }
  const directAlias = resolveSymbolAlias(q);
  if (directAlias && !seen.has(directAlias.to.toUpperCase()) && items.length < 10) {
    seen.add(directAlias.to.toUpperCase());
    items.push({
      symbol: directAlias.to,
      name: `${directAlias.label} · ${directAlias.from}`,
      exchange: 'Псевдоним',
      type: 'alias',
    });
  }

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

/* ================================================================
 *  Логотипы тикеров
 *  Источники (все публичные, без ключа):
 *    • иконки-эмодзи (Iconify/Twemoji) — нефть, золото, валюты;
 *    • CoinGecko — биткоин/эфир;
 *    • Google favicon по домену компании — российские акции, индексы,
 *      гонконгские/китайские бумаги (Сбер, Газпром, IMOEX, Tencent…);
 *    • CompaniesMarketCap и Financial Modeling Prep — акции США.
 *  Если ничего не нашлось — 404, интерфейс рисует монограмму из букв.
 *  Все картинки кэшируются в памяти и отдаются с нашего домена, поэтому
 *  браузер не ходит к третьим лицам и не упирается в CORS.
 * ================================================================ */

const logoCache = new Map(); /* key -> { at, type, buf } | { at, miss } */
const LOGO_TTL = 24 * 3600_000;
const LOGO_MISS_TTL = 3600_000;

/* Домены для favicon (тикер без префикса биржи -> сайт компании/биржи). */
const LOGO_DOMAINS = {
  /* российские акции (MOEX / SPB) */
  SBER: 'sberbank.ru', GAZP: 'gazprom.ru', LKOH: 'lukoil.ru', GMKN: 'nornickel.ru',
  ROSN: 'rosneft.ru', YDEX: 'ya.ru', T: 'tbank.ru', VTBR: 'vtb.ru', MTSS: 'mts.ru',
  MGNT: 'magnit.ru', CHMF: 'severstal.com', PLZL: 'polyus.com', SNGS: 'surgutneftegas.ru',
  SNGSP: 'surgutneftegas.ru', NVTK: 'novatek.ru', AFLT: 'aeroflot.ru', LSRG: 'lsrgroup.ru',
  MOEX: 'moex.com', IMOEX: 'moex.com', RTSI: 'moex.com', MCFTR: 'moex.com', IMOEX2: 'moex.com',
  'MX1!': 'moex.com',
  /* Гонконг / Китай / США и индексы */
  '0700.HK': 'tencent.com', '9988.HK': 'alibaba.com', BABA: 'alibaba.com',
  '^GSPC': 'spglobal.com', SPX: 'spglobal.com', US500: 'spglobal.com',
  '^NDX': 'nasdaq.com', NDX: 'nasdaq.com', US100: 'nasdaq.com', '^IXIC': 'nasdaq.com',
  '^DJI': 'dowjones.com', DJI: 'dowjones.com', US30: 'dowjones.com',
  '^HSI': 'hsi.com.hk', HSI: 'hsi.com.hk', 'HSI1!': 'hsi.com.hk',
  '^GDAXI': 'deutsche-boerse.com', DAX: 'deutsche-boerse.com', DE40: 'deutsche-boerse.com',
  '^FTSE': 'lseg.com', FTSE: 'lseg.com', UK100: 'lseg.com',
  '^VIX': 'cboe.com', VIX: 'cboe.com',
};

/* Иконки Iconify (Twemoji) для инструментов без корпоративного логотипа. */
const LOGO_ICONS = {
  'BR1!': 'oil-drum', 'BZ=F': 'oil-drum', BRENT: 'oil-drum', BRENTOIL: 'oil-drum',
  UKOIL: 'oil-drum', 'CL=F': 'oil-drum', WTI: 'oil-drum', USOIL: 'oil-drum',
  'GC=F': 'coin', GOLD: 'coin', XAUUSD: 'coin',
  USD000UTSTOM: 'dollar-banknote', USDRUB_TOM: 'dollar-banknote', USDRUBF: 'dollar-banknote',
  USDRUB: 'dollar-banknote', 'EURUSD=X': 'euro-banknote', EURUSD: 'euro-banknote',
  CNYRUB_TOM: 'yen-banknote', CNYRUB: 'yen-banknote', 'USDCNY=X': 'dollar-banknote',
};

/* Крипта: прямые ссылки CoinGecko (без API-ключа). */
const LOGO_COINS = {
  'BTC-USD': 'https://assets.coingecko.com/coins/images/1/small/bitcoin.png',
  'ETH-USD': 'https://assets.coingecko.com/coins/images/279/small/ethereum.png',
};

/** Бинарный GET (для картинок): следует за редиректами (Google favicon → gstatic). */
function getBinary(url, timeoutMs, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      new URL(url),
      { headers: { 'User-Agent': 'Mozilla/5.0 (stocks-app)' }, timeout: timeoutMs },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          getBinary(next, timeoutMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode}`)); return; }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ type: res.headers['content-type'], buf: Buffer.concat(chunks) }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** Логотип символа: { type, buf } или null. */
async function logoFor(raw) {
  const key = String(raw || '').trim().toUpperCase();
  if (!key) return null;
  const cached = logoCache.get(key);
  if (cached && Date.now() - cached.at < (cached.buf ? LOGO_TTL : LOGO_MISS_TTL)) {
    return cached.buf ? cached : null;
  }

  const base = key.replace(/^(MOEX|SPB):/, '');
  const attempts = [];
  const icon = LOGO_ICONS[base];
  if (icon) attempts.push(`https://api.iconify.design/twemoji/${icon}.svg`);
  if (LOGO_COINS[key] || LOGO_COINS[base]) attempts.push(LOGO_COINS[key] || LOGO_COINS[base]);
  const domain = LOGO_DOMAINS[base] || LOGO_DOMAINS[key];
  if (domain) attempts.push(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`);
  /* запасные источники для акций: CompaniesMarketCap (быстрее), потом FMP */
  attempts.push(`https://companiesmarketcap.com/img/company-logos/64/${encodeURIComponent(base.replace(/-USD$/, ''))}.png`);
  attempts.push(`https://financialmodelingprep.com/image-stock/${encodeURIComponent(base)}.png`);
  for (const url of attempts) {
    try {
      const img = await getBinary(url, 3000);
      /* только настоящие картинки: HTML-ошибки и крошечные заглушки отсекаем */
      if (img.type && img.type.startsWith('image/') && img.buf.length > 60) {
        const data = { at: Date.now(), type: img.type || 'image/png', buf: img.buf };
        logoCache.set(key, data);
        return data;
      }
    } catch { /* пробуем следующий источник */ }
  }
  logoCache.set(key, { at: Date.now(), miss: true });
  return null;
}

/* ================================================================
 *  Стакан (order book): реальная глубина там, где она бесплатна
 *  • Binance — полный спот-стакан без ключа и подписки;
 *  • МосБиржа — ISS отдаёт сам стакан только подписчикам, поэтому
 *    показываем бесплатную часть: лучший бид/аск и ленту сделок.
 * ================================================================ */

const OB_TTL = 3000;
const obCache = new Map(); /* symbol -> { at, data } */

async function binanceDepth(pair) {
  const url = new URL(`https://api.binance.com/api/v3/depth?symbol=${encodeURIComponent(pair)}&limit=20`);
  const j = await getJSON(url, { timeoutMs: 5000 });
  const norm = (rows) => (rows || []).map(([p, q]) => ({ price: Number(p), qty: Number(q) }));
  return { bids: norm(j.bids), asks: norm(j.asks) };
}

async function moexTape(ticker) {
  const item = await moexFind(ticker);
  if (!item) throw notFoundErr('Тикер не найден на МосБирже');
  const { md, board } = item;
  const eng = board.engine || 'stock';
  const market = board.market || board.kind;
  const bid = numOrNull(md.BID);
  const ask = numOrNull(md.OFFER);
  let trades = [];
  try {
    const url = issUrl(`/iss/engines/${eng}/markets/${market}/boards/${board.board}`
      + `/securities/${encodeURIComponent(ticker)}/trades.json?iss.meta=off&iss.only=trades`);
    const json = await getJSON(url, ISS_OPTS);
    trades = zipIss(json.trades).slice(-20).reverse().map((t) => ({
      time: t.TRADETIME,
      price: numOrNull(t.PRICE),
      qty: numOrNull(t.QUANTITY),
      side: t.BUYSELL === 'B' ? 'buy' : 'sell',
    }));
  } catch { /* лента недоступна — покажем хотя бы бид/аск */ }
  return { bid, ask, trades, board: board.board };
}

/** Стакан по символу: Binance для крипты, ISS-лента для МосБиржи. */
async function orderBookFor(raw) {
  const sym = String(raw || '').trim().toUpperCase();
  const cached = obCache.get(sym);
  if (cached && Date.now() - cached.at < OB_TTL) return cached.data;

  /* крипто-пара: BTC-USD / BTCUSDT / BINANCE:ETHUSDT -> BTCUSDT */
  const pairSrc = sym.replace(/^BINANCE:/, '').replace(/-/g, '');
  const cm = /^([A-Z0-9]{2,10})(USDT|USDC|BUSD|USD)$/.exec(pairSrc);
  if (cm) {
    const pair = cm[1] + (cm[2] === 'USD' ? 'USDT' : cm[2]);
    try {
      const depth = await binanceDepth(pair);
      if (depth.bids.length || depth.asks.length) {
        const data = {
          symbol: sym, source: 'BINANCE', pair,
          bids: depth.bids, asks: depth.asks,
          note: 'Реальный стакан Binance (спот), глубина 20 уровней',
          time: Date.now(),
        };
        obCache.set(sym, { at: Date.now(), data });
        return data;
      }
    } catch { /* пара не на Binance — пробуем МосБиржу */ }
  }

  const parsed = parseSymbol(sym);
  const ticker = parsed.ticker;
  const tape = await moexTape(ticker);
  const data = {
    symbol: sym, source: 'MOEX', board: tape.board,
    bids: tape.bid != null ? [{ price: tape.bid, qty: null }] : [],
    asks: tape.ask != null ? [{ price: tape.ask, qty: null }] : [],
    trades: tape.trades,
    note: 'Полный стакан МосБиржи ISS отдаёт по подписке — здесь бесплатная часть: лучший бид/аск и лента сделок',
    time: Date.now(),
  };
  obCache.set(sym, { at: Date.now(), data });
  return data;
}

/* ================================================================
 *  Уведомления
 *
 *  Архитектура: сценарий (правило из data/notifications.json либо
 *  событие от клиента) → событие notify.makeEvent → каналы доставки:
 *    • windows — нативная тост-плашка Windows (Action Center) через
 *      powershell + WinRT (scripts/win-toast.ps1);
 *    • browser — SSE-поток /api/notifications/stream: вкладки браузера
 *      показывают Notification API + всплывашку в интерфейсе.
 *  Каналы независимы: SSE — это же и прообраз будущего Android-канала
 *  (push-шлюз на сервере просто добавит ещё один транспорт сюда).
 * ================================================================ */

const notificationHistory = [];
const NOTIFY_HISTORY_MAX = 200;
const sseClients = new Set();

/** Отправить нативную тост-плашку Windows (очередь, чтобы не плодить процессы). */
const TOAST_PS1 = path.join(__dirname, '..', 'scripts', 'win-toast.ps1');
let toastChain = Promise.resolve();
function sendWindowsToast(title, body) {
  if (process.platform !== 'win32' || process.env.NOTIFY_WINDOWS === '0') return toastChain;
  toastChain = toastChain.then(() => new Promise((resolve) => {
    const args = [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', TOAST_PS1, '-Title', String(title || ''), '-Message', String(body || ''),
    ];
    let child;
    try {
      child = spawn('powershell.exe', args, { windowsHide: true });
    } catch (err) {
      log('Windows-уведомление: ' + err.message);
      resolve();
      return;
    }
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (err) => { log('Windows-уведомление: ' + err.message); resolve(); });
    child.on('close', (code) => {
      if (code !== 0) log(`Windows-уведомление: ошибка ${code} ${out.trim()}`);
      resolve();
    });
  }));
  return toastChain;
}

/** Разослать событие по указанным каналам (по умолчанию — windows + browser). */
function dispatchNotification(ev, channels) {
  const ch = new Set(Array.isArray(channels) && channels.length ? channels : ['windows', 'browser']);
  notificationHistory.push(ev);
  if (notificationHistory.length > NOTIFY_HISTORY_MAX) {
    notificationHistory.splice(0, notificationHistory.length - NOTIFY_HISTORY_MAX);
  }
  log(`Уведомление: ${ev.title}${ev.body ? ' — ' + ev.body : ''}`);
  if (ch.has('windows')) sendWindowsToast(ev.title, ev.body);
  if (ch.has('browser')) {
    const payload = `event: notification\ndata: ${JSON.stringify(ev)}\n\n`;
    for (const res of sseClients) {
      try { res.write(payload); } catch { /* соединение закрылось */ }
    }
  }
}

function readJsonBody(req, limit) {
  const max = limit || 65536;
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      raw += c;
      if (raw.length > max) { reject(new Error('Слишком большой запрос')); req.destroy(); }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Некорректный JSON')); }
    });
    req.on('error', reject);
  });
}

/* ---- Сценарии из data/notifications.json ---- */

const NOTIFY_DEFAULT_FILE = path.join(__dirname, '..', 'data', 'notifications.json');
let notifyRulesCache = { mtime: 0, rules: [], pollSec: 15 };
const notifyRuleState = new Map(); /* rule.id -> состояние сценария */
const notifyRuleRuntime = new Map(); /* rule.id -> { ts, view, met } последнего опроса */

function notifyRulesFile() {
  return process.env.NOTIFICATIONS_FILE || NOTIFY_DEFAULT_FILE;
}

function loadNotifyRules() {
  const file = notifyRulesFile();
  let st;
  try { st = fs.statSync(file); } catch { return notifyRulesCache.rules; }
  if (st.mtimeMs === notifyRulesCache.mtime) return notifyRulesCache.rules;
  try {
    const cfg = notify.normalizeConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
    notifyRulesCache = { mtime: st.mtimeMs, rules: cfg.rules, pollSec: cfg.pollSec };
    pruneNotifyRuleMaps(cfg.rules);
    log(`Правила уведомлений: ${cfg.rules.length} (${file})`);
  } catch (err) {
    log('Правила уведомлений не прочитаны: ' + err.message);
    notifyRulesCache = { mtime: st.mtimeMs, rules: [], pollSec: 15 };
  }
  return notifyRulesCache.rules;
}

function pruneNotifyRuleMaps(rules) {
  const ids = new Set(rules.map((r) => r.id));
  for (const id of notifyRuleState.keys()) if (!ids.has(id)) notifyRuleState.delete(id);
  for (const id of notifyRuleRuntime.keys()) if (!ids.has(id)) notifyRuleRuntime.delete(id);
}

/** Сохранить правила из интерфейса в data/notifications.json. */
function saveNotifyRules(rawRules) {
  const file = notifyRulesFile();
  const cfg = notify.normalizeConfig({ pollSec: notifyRulesCache.pollSec, rules: rawRules });
  const text = JSON.stringify({ pollSec: cfg.pollSec, rules: cfg.rules }, null, 2) + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
  let mtime = Date.now();
  try { mtime = fs.statSync(file).mtimeMs; } catch { /* ignore */ }
  notifyRulesCache = { mtime, rules: cfg.rules, pollSec: cfg.pollSec };
  pruneNotifyRuleMaps(cfg.rules);
  /* правка правила сбрасывает его edge-состояние — следующее наблюдение снова взведёт сценарий */
  notifyRuleState.clear();
  notifyRuleRuntime.clear();
  log(`Правила уведомлений сохранены: ${cfg.rules.length} (${file})`);
  return cfg.rules;
}

/** Данные для одного шага правила. */
async function ruleView(rule, now) {
  if (rule.type === 'price_above' || rule.type === 'price_below' || rule.type === 'price_cross') {
    const q = await getQuote(rule.symbol);
    if (!q || q.price == null) return null;
    return { price: q.price };
  }
  if (rule.type === 'spike_pct') {
    const q = await getQuote(rule.symbol);
    if (!q || q.price == null) return null;
    return { price: q.price, ts: now };
  }
  /* остальным сценариям нужны свечи */
  const data = await getHistory(rule.symbol, rule.range || '1y');
  const closes = data && Array.isArray(data.points) ? data.points.map((p) => p[1]) : [];
  if (closes.length < 3) return null;
  if (rule.type === 'rsi_zone') {
    const period = Number(rule.period) > 0 ? Number(rule.period) : 14;
    const rsi = calcRSI(closes, period);
    const val = rsi[rsi.length - 1];
    return val == null ? null : { rsi: val };
  }
  if (rule.type === 'price_cross_ma') {
    const period = Number(rule.period) > 0 ? Number(rule.period) : 200;
    const arr = String(rule.ma || 'ema').toLowerCase() === 'sma'
      ? calcSMA(closes, period) : calcEMA(closes, period);
    const ma = arr[arr.length - 1];
    if (ma == null) return null;
    return { price: closes[closes.length - 1], ma };
  }
  if (rule.type === 'ma_cross') {
    const fastP = Number(rule.fast) > 0 ? Number(rule.fast) : 50;
    const slowP = Number(rule.slow) > 0 ? Number(rule.slow) : 200;
    const fast = calcEMA(closes, fastP);
    const slow = calcEMA(closes, slowP);
    const f = fast[fast.length - 1];
    const s = slow[slow.length - 1];
    if (f == null || s == null) return null;
    return { fast: f, slow: s };
  }
  return null;
}

let notifyTickBusy = false;
async function notifyTick() {
  if (notifyTickBusy) return;
  notifyTickBusy = true;
  try {
    const rules = loadNotifyRules().filter((r) => r.enabled !== false);
    const now = Date.now();
    for (const rule of rules) {
      try {
        const view = await ruleView(rule, now);
        if (!view) {
          notifyRuleRuntime.set(rule.id, { ts: now, view: null, met: null, error: 'данные недоступны' });
          continue;
        }
        const pv = notify.previewRule(rule, view);
        notifyRuleRuntime.set(rule.id, { ts: now, view, met: pv ? pv.met : null });
        let st = notifyRuleState.get(rule.id);
        if (!st) { st = {}; notifyRuleState.set(rule.id, st); }
        const raw = notify.evaluateRule(rule, view, st, now);
        if (!raw) continue;
        dispatchNotification(notify.makeEvent(Object.assign({}, raw, {
          source: 'rule',
          data: Object.assign({ ruleId: rule.id }, raw.data || {}),
        })));
      } catch { /* ошибка одного правила не останавливает остальные */ }
    }
  } finally {
    notifyTickBusy = false;
  }
}

function startNotifyWatcher() {
  if (process.env.NOTIFY_WATCHER === '0') return;
  const intervalMs = Number(process.env.NOTIFY_INTERVAL_MS) || 15000;
  const first = setTimeout(() => { notifyTick(); }, 1500);
  if (first.unref) first.unref();
  const timer = setInterval(() => { notifyTick(); }, intervalMs);
  if (timer.unref) timer.unref();
}

async function handleApi(u, req, res) {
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
    const range = u.searchParams.get('range') || '4h';
    const beforeRaw = u.searchParams.get('before');
    const beforeTs = beforeRaw != null && Number.isFinite(Number(beforeRaw)) ? Number(beforeRaw) : null;
    const key = `${raw.toUpperCase()}|${range}${beforeTs ? '|' + beforeTs : ''}`;
    const hit = chartCache.get(key);
    /* HSI1! обновляется вместе с котировкой — не отдаём старый кэш дольше секунды */
    const ttl = raw.toUpperCase() === 'HSI1!' ? 1000 : CHART_TTL;
    try {
      if (hit && Date.now() - hit.at < ttl) return sendJSON(res, 200, hit.data);
      const data = beforeTs
        ? await getHistoryBefore(raw, range, beforeTs)
        : await getHistory(raw, range);
      chartCache.set(key, { at: Date.now(), data });
      if (chartCache.size > 300) chartCache.clear();
      return sendJSON(res, 200, data);
    } catch (err) {
      return sendJSON(res, err.status || 404, { error: err.message || 'Не найдено' });
    }
  }

  const logoMatch = u.pathname.match(/^\/api\/logo\/([^/]+)$/);
  if (logoMatch) {
    const logo = await logoFor(decodeURIComponent(logoMatch[1]));
    if (!logo) {
      res.writeHead(404, { 'Cache-Control': 'public, max-age=600' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': logo.type,
      'Content-Length': logo.buf.length,
      'Cache-Control': 'public, max-age=86400',
    });
    res.end(logo.buf);
    return;
  }

  const obMatch = u.pathname.match(/^\/api\/orderbook\/([^/]+)$/);
  if (obMatch) {
    try {
      const data = await orderBookFor(decodeURIComponent(obMatch[1]));
      return sendJSON(res, 200, data);
    } catch (err) {
      return sendJSON(res, err.status || 404, { error: err.message || 'Стакан недоступен' });
    }
  }

  if (u.pathname === '/api/health') {
    const stale = serverCodeStale();
    let codeMtime = null;
    try { codeMtime = fs.statSync(__filename).mtimeMs; } catch { /* ignore */ }
    let appMtime = null;
    try { appMtime = fs.statSync(path.join(PUBLIC_DIR, 'app.js')).mtimeMs; } catch { /* ignore */ }
    return sendJSON(res, 200, {
      ok: true,
      startedAt: SERVER_STARTED_AT,
      codeMtime,
      appMtime,
      stale,
      uptimeSec: Math.round(process.uptime()),
      pid: process.pid,
    });
  }

  if (u.pathname === '/api/notifications/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    sseClients.add(res);
    const ping = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* ignore */ }
    }, 25000);
    if (ping.unref) ping.unref();
    res.on('close', () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
    return;
  }

  if (u.pathname === '/api/notifications/history') {
    return sendJSON(res, 200, { events: notificationHistory.slice(-50) });
  }

  if (u.pathname === '/api/notifications/rules' && req.method === 'GET') {
    const rules = loadNotifyRules();
    const runtime = {};
    for (const [id, info] of notifyRuleRuntime.entries()) runtime[id] = info;
    return sendJSON(res, 200, { ok: true, rules, runtime, pollSec: notifyRulesCache.pollSec });
  }

  if (u.pathname === '/api/notifications/rules' && req.method === 'PUT') {
    const body = await readJsonBody(req).catch(() => null);
    if (!body || !Array.isArray(body.rules)) {
      return sendJSON(res, 400, { error: 'Ожидается JSON { rules: [...] }' });
    }
    try {
      const rules = saveNotifyRules(body.rules);
      /* сразу обновить runtime/состояние в фоне, не дожидаясь 15-секундного тика */
      setTimeout(() => { notifyTick(); }, 50);
      return sendJSON(res, 200, { ok: true, rules });
    } catch (err) {
      return sendJSON(res, 500, { error: 'Не удалось сохранить правила: ' + err.message });
    }
  }

  if (u.pathname === '/api/notifications/rules/test' && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => null);
    if (!body || typeof body.rule !== 'object') {
      return sendJSON(res, 400, { error: 'Ожидается JSON { rule: {...} }' });
    }
    const rule = notify.normalizeRule(body.rule, 0);
    if (!rule) return sendJSON(res, 400, { error: 'Некорректное правило: проверьте тип и тикер' });
    let view;
    try { view = await ruleView(rule, Date.now()); } catch (err) { view = null; }
    if (!view) {
      return sendJSON(res, 200, {
        ok: false, error: `Нет данных для проверки: ${rule.symbol} (${rule.type}) — тикер или история недоступны`,
      });
    }
    const pv = notify.previewRule(rule, view);
    if (!pv) {
      return sendJSON(res, 200, {
        ok: false, error: `Не удалось посчитать условие ${rule.type} для ${rule.symbol} — проверьте параметры (период/диапазон)`,
      });
    }
    const ev = notify.makeEvent(Object.assign({}, pv, {
      source: 'rule-test',
      data: Object.assign({ ruleId: rule.id, preview: true, met: pv.met }, pv.data || {}),
    }));
    dispatchNotification(ev);
    return sendJSON(res, 200, { ok: true, met: pv.met, view, event: ev });
  }

  if (u.pathname === '/api/notifications/test' && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => ({}));
    const ev = notify.makeEvent({
      title: body.title || 'Stocks — проверка уведомлений',
      body: body.body || 'Уведомления работают: панель Windows и браузер',
      tag: 'test',
      kind: 'test',
      source: 'test',
    });
    dispatchNotification(ev);
    return sendJSON(res, 200, { ok: true, event: ev });
  }

  if (u.pathname === '/api/notifications/emit' && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => null);
    if (!body || typeof body !== 'object') return sendJSON(res, 400, { error: 'Ожидается JSON' });
    const ev = notify.makeEvent(Object.assign({}, body, {
      source: body.source || 'client',
      kind: body.kind || 'info',
    }));
    const channels = Array.isArray(body.channels) ? body.channels : ['windows', 'browser'];
    dispatchNotification(ev, channels);
    return sendJSON(res, 200, { ok: true, event: ev });
  }

  if (u.pathname === '/api/search') {
    const q = (u.searchParams.get('q') || '').trim();
    if (!q) return sendJSON(res, 400, { error: 'Пустой поисковый запрос' });
    const items = await searchAll(q);
    return sendJSON(res, 200, { items });
  }

  return sendJSON(res, 404, { error: 'Неизвестный API-метод' });
}

function serveStatic(pathname, req, res) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendText(res, 403, 'Forbidden');
  }
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      // SPA-фолбэк: неизвестные пути отдают index.html
      return sendFileWithEtag(path.join(PUBLIC_DIR, 'index.html'), '.html', req, res);
    }
    const ext = path.extname(filePath).toLowerCase();
    sendFileWithEtag(filePath, ext, req, res, buf);
  });
}

let staticEtagSeq = 0;

/** Статика с ETag/304: браузер всегда ревалидирует файл (Cache-Control:
 *  no-cache), но после обновления кода не держит старую версию app.js —
 *  правка файла меняет ETag, и ответ приходит 200 с новым содержимым. */
function sendFileWithEtag(filePath, ext, req, res, preBuf) {
  const finish = (buf) => {
    let st = null;
    try { st = fs.statSync(filePath); } catch { /* ignore */ }
    const etag = st
      ? `"${buf.length.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`
      : `"${buf.length.toString(16)}-${++staticEtagSeq}"`;
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ETag: etag,
    };
    if (req && req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(200, headers);
    res.end(buf);
  };
  if (preBuf) return finish(preBuf);
  fs.readFile(filePath, (err, buf) => {
    if (err) return sendText(res, 404, 'Not found');
    finish(buf);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (u.pathname.startsWith('/api/')) return await handleApi(u, req, res);
    return serveStatic(u.pathname, req, res);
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
  startNotifyWatcher();
  const rules = loadNotifyRules();
  if (rules.length) log(`Уведомления: активно правил — ${rules.filter((r) => r.enabled !== false).length}`);
});

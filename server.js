#!/usr/bin/env node
/**
 * Stocks App — сервер без зависимостей.
 *
 * Задачи:
 *   1. Раздавать статику из public/.
 *   2. Проксировать Yahoo Finance (обход CORS в браузере):
 *        /api/quotes?symbols=AAPL,MSFT  — текущие котировки для списка наблюдения;
 *        /api/chart/SYMBOL?range=1mo    — история цен для графика;
 *        /api/search?q=...              — поиск тикеров с подсказками.
 *   3. Если Yahoo недоступен (нет сети, лимиты) — отдавать демо-данные,
 *      чтобы интерфейс оставался полностью рабочим (помечается флагом demo).
 *
 * Запуск: node server.js   (порт/хост можно задать переменными PORT / HOST)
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

const QUOTE_TTL_MS = 10_000;      // кэш текущих котировок, мс
const REQUEST_TIMEOUT_MS = 8_000; // таймаут запроса к Yahoo, мс
const MAX_SYMBOLS = 30;

const quoteCache = new Map();     // SYMBOL -> { at, data }

const RANGE_INTERVAL = { '1d': '5m', '5d': '15m', '1mo': '1d', '6mo': '1d', '1y': '1d', '5y': '1wk' };
const RANGE_DAYS = { '1d': 1, '5d': 5, '1mo': 30, '6mo': 180, '1y': 365, '5y': 1825 };

function log(...args) {
  console.log(`[${new Date().toLocaleTimeString('ru-RU')}]`, ...args);
}

/* ================================================================
 *  HTTP-клиент
 * ================================================================ */

function getJSON(target, timeoutMs = REQUEST_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      target,
      { headers: { 'User-Agent': 'Mozilla/5.0 (stocks-app)', Accept: 'application/json' }, timeout: timeoutMs },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          const err = new Error(`HTTP ${res.statusCode} от ${target.hostname}`);
          if (res.statusCode === 404) err.code = 'NOT_FOUND'; // Yahoo: тикер не найден
          reject(err);
          return;
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try { resolve(JSON.parse(raw)); }
          catch { reject(new Error('Некорректный JSON от Yahoo')); }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Таймаут запроса к Yahoo')));
    req.on('error', reject);
    req.end();
  });
}

/* ================================================================
 *  Yahoo Finance
 * ================================================================ */

function chartUrl(symbol, range, interval) {
  const params = new URLSearchParams({
    range,
    interval,
    includePrePost: 'false',
    events: 'div,splits',
  });
  return new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${params}`);
}

/** Разбирает ответ /v8/finance/chart. Бросает ошибку с code='NOT_FOUND', если тикер не найден. */
function parseChart(json) {
  const chart = json && json.chart;
  if (!chart || !Array.isArray(chart.result) || chart.result.length === 0) {
    const err = new Error((chart && chart.error && chart.error.description) || 'Yahoo вернул пустой ответ');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const result = chart.result[0];
  const meta = result.meta || {};
  const stamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const closes = (((result.indicators || {}).quote || [])[0] || {}).close || [];
  const points = [];
  for (let i = 0; i < stamps.length; i++) {
    const close = closes[i];
    if (close != null) points.push([stamps[i] * 1000, close]);
  }
  return { meta, points };
}

function downsample(points, max) {
  if (points.length <= max) return points;
  const stride = Math.ceil(points.length / max);
  return points.filter((_, i) => i % stride === 0 || i === points.length - 1);
}

function round2(v) { return Math.round(v * 100) / 100; }

/** Текущая котировка: цена, изменение за день, спарклайн внутридневной. */
async function yahooQuote(symbol) {
  const cached = quoteCache.get(symbol);
  if (cached && Date.now() - cached.at < QUOTE_TTL_MS) return cached.data;

  const { meta, points } = parseChart(await getJSON(chartUrl(symbol, '1d', '5m')));
  const price = meta.regularMarketPrice != null
    ? meta.regularMarketPrice
    : (points.length ? points[points.length - 1][1] : null);
  const previousClose = meta.chartPreviousClose != null
    ? meta.chartPreviousClose
    : (meta.previousClose != null ? meta.previousClose : null);
  if (price == null) throw new Error('Yahoo не вернул цену');

  const data = {
    symbol,
    notFound: false,
    demo: false,
    name: meta.longName || meta.shortName || symbol,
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
  quoteCache.set(symbol, { at: Date.now(), data });
  return data;
}

/** История цен для детального графика. */
async function yahooHistory(symbol, range) {
  const interval = RANGE_INTERVAL[range];
  const { meta, points } = parseChart(await getJSON(chartUrl(symbol, range, interval)));
  return {
    points,
    currency: meta.currency || 'USD',
    name: meta.longName || meta.shortName || symbol,
    exchange: meta.fullExchangeName || meta.exchangeName || '',
    price: meta.regularMarketPrice != null
      ? meta.regularMarketPrice
      : (points.length ? points[points.length - 1][1] : null),
    previousClose: meta.previousClose != null
      ? meta.previousClose
      : (meta.chartPreviousClose != null ? meta.chartPreviousClose : null),
    dayHigh: meta.regularMarketDayHigh != null ? meta.regularMarketDayHigh : null,
    dayLow: meta.regularMarketDayLow != null ? meta.regularMarketDayLow : null,
    volume: meta.regularMarketVolume != null ? meta.regularMarketVolume : null,
  };
}

/** Поиск тикеров. */
async function yahooSearch(q) {
  const url = new URL(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&listsCount=0`);
  const json = await getJSON(url);
  const quotes = (json && json.quotes) || [];
  return quotes
    .filter((it) => it && it.symbol)
    .map((it) => ({
      symbol: it.symbol,
      name: it.shortname || it.shortName || it.longname || it.longName || it.symbol,
      exchange: it.exchDisp || it.exchange || '',
      type: it.quoteType || it.typeDisp || '',
    }));
}

/* ================================================================
 *  Демо-данные (когда Yahoo недоступен)
 * ================================================================ */

const DEMO = {
  'AAPL': { name: 'Apple Inc.', currency: 'USD', base: 232.5, exchange: 'NasdaqGS' },
  'MSFT': { name: 'Microsoft Corporation', currency: 'USD', base: 428.1, exchange: 'NasdaqGS' },
  'NVDA': { name: 'NVIDIA Corporation', currency: 'USD', base: 145.3, exchange: 'NasdaqGS' },
  'TSLA': { name: 'Tesla, Inc.', currency: 'USD', base: 352.6, exchange: 'NasdaqGS' },
  'GOOGL': { name: 'Alphabet Inc.', currency: 'USD', base: 178.4, exchange: 'NasdaqGS' },
  'AMZN': { name: 'Amazon.com, Inc.', currency: 'USD', base: 205.7, exchange: 'NasdaqGS' },
  'SBER.ME': { name: 'ПАО Сбербанк', currency: 'RUB', base: 286.4, exchange: 'МосБиржа' },
  'GAZP.ME': { name: 'ПАО Газпром', currency: 'RUB', base: 129.8, exchange: 'МосБиржа' },
  'LKOH.ME': { name: 'ПАО ЛУКОЙЛ', currency: 'RUB', base: 6894.0, exchange: 'МосБиржа' },
  '^GSPC': { name: 'S&P 500', currency: 'USD', base: 5902.0, exchange: 'SNP' },
  'BTC-USD': { name: 'Bitcoin / USD', currency: 'USD', base: 97500.0, exchange: 'CCC' },
};

function hash32(s) {
  let h = 2166136261;
  for (const ch of String(s)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rndFor(symbol, salt) { return mulberry32(hash32(symbol) ^ salt); }

function demoBase(symbol) {
  const known = DEMO[symbol.toUpperCase()];
  if (known) return known;
  const r = mulberry32(hash32(symbol))();
  return { name: symbol, currency: 'USD', base: 20 + Math.floor(r * 480), exchange: 'DEMO' };
}

/** Демо-котировка: «живёт» 30 секунд, потом плавно меняется. */
function demoQuote(symbol) {
  symbol = symbol.toUpperCase();
  const info = demoBase(symbol);
  const bucket = Math.floor(Date.now() / 30_000);
  const rnd = rndFor(symbol, bucket);
  const price = round2(info.base * (1 + (rnd() - 0.5) * 0.04));
  const previousClose = round2(info.base * (1 + (rnd() - 0.5) * 0.05));
  const change = round2(price - previousClose);
  const now = Date.now();
  const n = 48;
  const span = 6.5 * 3600 * 1000;
  let v = previousClose;
  const spark = [];
  for (let i = 0; i < n; i++) {
    v *= 1 + (rnd() - 0.5) * 0.012;
    spark.push([now - span + (i * span) / n, round2(v)]);
  }
  spark.push([now, price]);
  return {
    symbol,
    notFound: false,
    demo: true,
    name: info.name,
    exchange: info.exchange,
    currency: info.currency,
    price,
    previousClose,
    change,
    changePercent: previousClose ? round2((change / previousClose) * 100) : null,
    dayHigh: round2(price * 1.008),
    dayLow: round2(price * 0.992),
    volume: Math.floor(1e6 + rnd() * 4e7),
    marketTime: now,
    spark,
  };
}

/** Демо-история: случайное блуждание, заканчивающееся текущей демо-ценой. */
function demoHistory(symbol, range) {
  symbol = symbol.toUpperCase();
  const info = demoBase(symbol);
  const q = demoQuote(symbol);
  const days = RANGE_DAYS[range] || 30;
  const n = Math.min(400, Math.max(80, days * 2));
  const rnd = mulberry32(hash32(symbol + '|' + range) ^ Math.floor(Date.now() / 60_000));
  const end = Date.now();
  const span = days * 24 * 3600 * 1000;
  const vol = 0.02 * Math.sqrt(days / 60 + 0.2);
  const raw = [q.price];
  for (let i = 1; i < n; i++) raw.push(raw[i - 1] * (1 - (rnd() - 0.5) * vol));
  // raw[0] — сейчас; разворачиваем: самая старая точка первой
  const points = raw
    .map((val, i) => [end - (span / (n - 1)) * i, round2(val)])
    .reverse();
  return {
    points,
    currency: info.currency,
    name: info.name,
    exchange: info.exchange,
    price: q.price,
    previousClose: q.previousClose,
    dayHigh: q.dayHigh,
    dayLow: q.dayLow,
    volume: q.volume,
  };
}

function demoSearch(q) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  return Object.entries(DEMO)
    .filter(([s, d]) => s.toLowerCase().includes(q) || d.name.toLowerCase().includes(q))
    .slice(0, 8)
    .map(([s, d]) => ({ symbol: s, name: d.name, exchange: d.exchange, type: 'EQUITY' }));
}

/* ================================================================
 *  Ответы и маршрутизация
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
  /* Котировки списка наблюдения */
  if (u.pathname === '/api/quotes') {
    const symbols = [...new Set(
      (u.searchParams.get('symbols') || '')
        .split(/[,\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    )].slice(0, MAX_SYMBOLS);
    if (!symbols.length) return sendJSON(res, 400, { error: 'Не указаны тикеры (параметр symbols)' });
    const quotes = await Promise.all(symbols.map(async (s) => {
      try { return await yahooQuote(s); }
      catch (err) {
        if (err.code === 'NOT_FOUND') return { symbol: s, notFound: true };
        log(`Yahoo недоступен для ${s}: ${err.message}`);
        return demoQuote(s);
      }
    }));
    return sendJSON(res, 200, { quotes });
  }

  /* История для графика */
  const chartMatch = u.pathname.match(/^\/api\/chart\/([^/]+)$/);
  if (chartMatch) {
    const symbol = decodeURIComponent(chartMatch[1]).toUpperCase();
    const rangeParam = u.searchParams.get('range') || '1mo';
    const range = RANGE_INTERVAL[rangeParam] ? rangeParam : '1mo';
    const interval = RANGE_INTERVAL[range];
    try {
      const data = await yahooHistory(symbol, range);
      return sendJSON(res, 200, { symbol, range, interval, demo: false, ...data });
    }
    catch (err) {
      if (err.code === 'NOT_FOUND') return sendJSON(res, 404, { error: `Тикер ${symbol} не найден` });
      log(`Yahoo недоступен для ${symbol}: ${err.message}`);
      const data = demoHistory(symbol, range);
      return sendJSON(res, 200, { symbol, range, interval, demo: true, ...data });
    }
  }

  /* Поиск тикеров */
  if (u.pathname === '/api/search') {
    const q = (u.searchParams.get('q') || '').trim();
    if (!q) return sendJSON(res, 400, { error: 'Пустой поисковый запрос' });
    try {
      return sendJSON(res, 200, { items: await yahooSearch(q), demo: false });
    }
    catch (err) {
      log(`Поиск Yahoo недоступен: ${err.message}`);
      return sendJSON(res, 200, { items: demoSearch(q), demo: true });
    }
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
      // SPA-фолбэк: любые неизвестные пути отдают index.html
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
  log('Данные: Yahoo Finance; при недоступности — демо-режим.');
});

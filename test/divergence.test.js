'use strict';
/* Дивергенции цены и RSI: поиск пивотов и распознавание расхождений. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { findPivots, findDivergences } = require('../public/lib/divergence.js');

/** Свеча: [ts, close, volume, open, high, low] */
function candle(ts, close, high, low) {
  return [ts, close, 0, close, high != null ? high : close, low != null ? low : close];
}

/** Ряд свечей из массива минимумов: close = low + 1, high = low + 2. */
function fromLows(lows) {
  return lows.map((v, i) => candle(i, v + 1, v + 2, v));
}

/** Ряд свечей из массива максимумов: close = high - 1, low = high - 2. */
function fromHighs(highs) {
  return highs.map((v, i) => candle(i, v - 1, v, v - 2));
}

test('пивоты: находят локальные минимумы и максимумы окна', () => {
  const valley = [10, 9, 8, 9, 10].map((v, i) => candle(i, v));
  assert.deepEqual(findPivots(valley, 5, 'low', 2), [2]);
  const hill = [8, 9, 10, 9, 8].map((v, i) => candle(i, v));
  assert.deepEqual(findPivots(hill, 4, 'high', 2), [2]);
  assert.deepEqual(findPivots(valley, 5, 'low', 3), [], 'окно шире ряда — пивотов нет');
});

test('бычья дивергенция: цена ниже, RSI выше', () => {
  const lows = [12, 11, 10.4, 10, 10.3, 10.7, 11.1, 11.5, 11.9,
    11.3, 10.5, 9, 10.3, 11.1, 11.7, 12.2];
  const points = fromLows(lows);
  const rsi = new Array(lows.length).fill(48);
  rsi[3] = 25;   /* первый провал: цена 10, RSI 25 */
  rsi[11] = 32;  /* второй глубже: цена 9, но RSI выше */

  const found = findDivergences(points, rsi, { pivot: 2, minDiff: 1, zone: 55 });
  const bull = found.filter((d) => d.kind === 'bull');
  assert.equal(bull.length, 1, `найдено: ${JSON.stringify(found)}`);
  assert.equal(bull[0].price1, 10);
  assert.equal(bull[0].price2, 9);
  assert.ok(bull[0].rsi2 > bull[0].rsi1);
  assert.equal(bull[0].i1, 3);
  assert.equal(bull[0].i2, 11);
});

test('медвежья дивергенция: цена выше, RSI ниже', () => {
  const highs = [10, 10.6, 11.1, 11.2, 11, 10.7, 10.3, 10.1, 10.6,
    11.2, 11.7, 12, 11.6, 11.1, 10.7, 10.3];
  const points = fromHighs(highs);
  const rsi = new Array(highs.length).fill(52);
  rsi[3] = 78;   /* первый максимум: цена 11.2, RSI 78 */
  rsi[11] = 70;  /* цена выше, RSI ниже — рост выдыхается */

  const found = findDivergences(points, rsi, { pivot: 2, minDiff: 1, zone: 55 });
  const bear = found.filter((d) => d.kind === 'bear');
  assert.equal(bear.length, 1, `найдено: ${JSON.stringify(found)}`);
  assert.equal(bear[0].price1, 11.2);
  assert.equal(bear[0].price2, 12);
  assert.ok(bear[0].rsi2 < bear[0].rsi1);
});

test('без расхождения (цена и RSI согласованы) — пусто', () => {
  const lows = [12, 11, 10.4, 10, 10.3, 10.7, 11.1, 11.5, 11.9,
    11.3, 10.5, 9, 10.3, 11.1, 11.7, 12.2];
  const points = fromLows(lows);
  const rsi = new Array(lows.length).fill(48);
  rsi[3] = 25;
  rsi[11] = 20; /* RSI тоже ниже — это не дивергенция, а подтверждение */
  assert.deepEqual(findDivergences(points, rsi, { pivot: 2, minDiff: 1, zone: 55 }), []);
});

test('слишком близкие пивоты не считаются дивергенцией', () => {
  /* два минимума подряд через 4 бара: цена ниже, RSI выше — но это шум */
  const lows = [12, 11, 10.4, 10, 10.5, 10.2, 9.8, 10.4, 11, 11.6, 12];
  const points = fromLows(lows);
  const rsi = new Array(lows.length).fill(48);
  rsi[3] = 25;
  rsi[6] = 30;
  assert.deepEqual(findDivergences(points, rsi, { pivot: 2, minDiff: 1, minGap: 5 }), []);
});

test('ровный тренд без пивотов — ничего не выдумывается', () => {
  const points = Array.from({ length: 40 }, (_, i) => candle(i, 100 + i, 101 + i, 99 + i));
  const rsi = new Array(40).fill(60);
  assert.deepEqual(findDivergences(points, rsi, { pivot: 2 }), []);
});

test('мало данных — пустой результат, без ошибок', () => {
  assert.deepEqual(findDivergences([], []), []);
  assert.deepEqual(findDivergences([candle(0, 1)], [50]), []);
});

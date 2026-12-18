'use strict';
/* Сценарии уведомлений: чистая логика (src/notify.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const notify = require('../src/notify.js');

const { evaluateRule, normalizeConfig, makeEvent } = notify;

test('normalizeConfig: отбрасывает неизвестные/битые правила и чинит дубли id', () => {
  const cfg = normalizeConfig({
    pollSec: 0,
    rules: [
      { id: 'a', type: 'price_above', symbol: 'sber', level: 100 },
      { id: 'a', type: 'price_below', symbol: 'sber', level: 90 },
      { type: 'what', symbol: 'AAPL' },
      { type: 'price_above', level: 1 },
      { id: 'off', type: 'ma_cross', symbol: 'AAPL', enabled: false, cooldownMin: -5 },
    ],
  });
  assert.equal(cfg.pollSec, 15);
  assert.equal(cfg.rules.length, 3);
  assert.deepEqual(cfg.rules.map((r) => r.id), ['a', 'a#2', 'off']);
  assert.equal(cfg.rules[0].symbol, 'SBER');
  assert.equal(cfg.rules[2].enabled, false);
  assert.equal(cfg.rules[2].cooldownMin, 0);
});

test('makeEvent: единая модель события', () => {
  const ev = makeEvent({ title: 'T', body: 'B', symbol: 'AAPL', kind: 'test' });
  assert.equal(ev.title, 'T');
  assert.equal(ev.body, 'B');
  assert.equal(ev.symbol, 'AAPL');
  assert.equal(ev.tag, 'AAPL');
  assert.equal(ev.urgency, 'normal');
  assert.ok(ev.id && ev.ts);
  assert.notEqual(makeEvent({}).id, makeEvent({}).id);
});

test('price_above: срабатывает на переходе снизу вверх и перевзводится', () => {
  const rule = { id: 'r', type: 'price_above', symbol: 'SBER', level: 100 };
  const st = {};
  assert.equal(evaluateRule(rule, { price: 95 }, st, 1000), null, 'первое наблюдение не шлёт');
  assert.equal(evaluateRule(rule, { price: 99 }, st, 2000), null);
  const ev = evaluateRule(rule, { price: 101 }, st, 3000);
  assert.ok(ev && ev.title.includes('выше 100'), 'переход вверх');
  assert.equal(ev.kind, 'price_above');
  assert.equal(evaluateRule(rule, { price: 102 }, st, 4000), null, 'держится выше — тишина');
  assert.equal(evaluateRule(rule, { price: 99 }, st, 5000), null, 'ушло вниз — только перевзвод');
  assert.ok(evaluateRule(rule, { price: 100.5 }, st, 6000), 'повторный переход снова стреляет');
});

test('cooldownMin подавляет повторное срабатывание', () => {
  const rule = { id: 'r', type: 'price_cross', symbol: 'SBER', level: 100, cooldownMin: 30 };
  const st = {};
  evaluateRule(rule, { price: 95 }, st, 0);
  assert.ok(evaluateRule(rule, { price: 105 }, st, 60_000));
  evaluateRule(rule, { price: 95 }, st, 2 * 60_000);
  assert.equal(evaluateRule(rule, { price: 105 }, st, 3 * 60_000), null, 'кулдаун 30 мин');
  evaluateRule(rule, { price: 95 }, st, 4 * 60_000);
  assert.ok(evaluateRule(rule, { price: 105 }, st, 33 * 60_000), 'после кулдауна снова можно');
});

test('price_below / price_cross: направления', () => {
  const ruleBelow = { id: 'b', type: 'price_below', symbol: 'SBER', level: 100 };
  const sb = {};
  evaluateRule(ruleBelow, { price: 105 }, sb, 0);
  assert.ok(evaluateRule(ruleBelow, { price: 95 }, sb, 1000));

  const ruleCross = { id: 'c', type: 'price_cross', symbol: 'SBER', level: 100 };
  const sc = {};
  evaluateRule(ruleCross, { price: 105 }, sc, 0);
  assert.ok(evaluateRule(ruleCross, { price: 95 }, sc, 1000).title.includes('вниз'));
  assert.ok(evaluateRule(ruleCross, { price: 105 }, sc, 2000).title.includes('вверх'));
});

test('spike_pct: скачок за окно, порог и окно соблюдаются', () => {
  const rule = { id: 's', type: 'spike_pct', symbol: 'AAPL', windowMin: 15, thresholdPct: 2 };
  const st = {};
  const T = 60_000;
  assert.equal(evaluateRule(rule, { price: 100, ts: 0 }, st, 0), null);
  assert.equal(evaluateRule(rule, { price: 101, ts: 10 * T }, st, 10 * T), null, 'за 10 мин +1% — мало');
  const ev = evaluateRule(rule, { price: 103, ts: 16 * T }, st, 16 * T);
  assert.ok(ev && ev.data.pct > 2.9, 'за 16 мин от 100 → 103 = +3%');
  assert.equal(evaluateRule(rule, { price: 104, ts: 17 * T }, st, 17 * T), null, 'держится — не спамим');
});

test('rsi_zone: вход в зону перекупленности/перепроданности', () => {
  const ob = { id: 'ob', type: 'rsi_zone', symbol: 'BR1!', zone: 'overbought', level: 70 };
  const st = {};
  assert.equal(evaluateRule(ob, { rsi: 72 }, st, 0), null, 'старт уже в зоне — без спама');
  assert.equal(evaluateRule(ob, { rsi: 75 }, st, 1000), null);
  assert.equal(evaluateRule(ob, { rsi: 65 }, st, 2000), null, 'вышли из зоны');
  const ev = evaluateRule(ob, { rsi: 71 }, st, 3000);
  assert.ok(ev && ev.title.includes('перекупленность'));

  const os = { id: 'os', type: 'rsi_zone', symbol: 'BR1!', zone: 'oversold', level: 30 };
  const st2 = {};
  evaluateRule(os, { rsi: 45 }, st2, 0);
  const ev2 = evaluateRule(os, { rsi: 28 }, st2, 1000);
  assert.ok(ev2 && ev2.title.includes('перепроданность'));
});

test('previewRule: пробное событие на текущих данных и met', () => {
  const r = { id: 'p', type: 'price_above', symbol: 'SBER', level: 100 };
  const p1 = notify.previewRule(r, { price: 90 });
  assert.equal(p1.met, false);
  assert.ok(p1.title.includes('выше 100') && p1.body.includes('90'));
  const p2 = notify.previewRule(r, { price: 105 });
  assert.equal(p2.met, true);

  const rsi = notify.previewRule({ id: 'r', type: 'rsi_zone', symbol: 'X', zone: 'oversold', level: 30, period: 14, range: '4h' }, { rsi: 25 });
  assert.equal(rsi.met, true);
  assert.ok(rsi.title.includes('перепроданность'));
  const rsi2 = notify.previewRule({ id: 'r', type: 'rsi_zone', symbol: 'X', zone: 'overbought', level: 70 }, { rsi: 55 });
  assert.equal(rsi2.met, false);

  const sp = notify.previewRule({ id: 's', type: 'spike_pct', symbol: 'X', windowMin: 10, thresholdPct: 3 }, { price: 10 });
  assert.equal(sp.met, null);
  assert.ok(sp.title.includes('±3%'));

  const mac = notify.previewRule({ id: 'm', type: 'ma_cross', symbol: 'X', fast: 50, slow: 200 }, { fast: 10, slow: 5 });
  assert.equal(mac.met, null);
  assert.ok(mac.title.includes('золотой крест'));
  assert.equal(notify.previewRule({ id: 'x', type: 'price_above', symbol: 'S' }, {}), null);
});

test('price_cross_ma и ma_cross: пересечения средних', () => {
  const pma = { id: 'p', type: 'price_cross_ma', symbol: 'AAPL', ma: 'ema', period: 200 };
  const sp = {};
  evaluateRule(pma, { price: 90, ma: 100 }, sp, 0);
  const ev = evaluateRule(pma, { price: 101, ma: 100 }, sp, 1000);
  assert.ok(ev && ev.title.includes('EMA 200') && ev.title.includes('вверх'));

  const mc = { id: 'm', type: 'ma_cross', symbol: 'AAPL', fast: 50, slow: 200 };
  const sm = {};
  evaluateRule(mc, { fast: 90, slow: 100 }, sm, 0);
  assert.ok(evaluateRule(mc, { fast: 101, slow: 100 }, sm, 1000).title.includes('золотой крест'));
  assert.ok(evaluateRule(mc, { fast: 99, slow: 100 }, sm, 2000).title.includes('мёртвый крест'));
});

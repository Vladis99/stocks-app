'use strict';
/* Интеграция: модули lib + app.js загружаются без ошибок и связка работает. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const LIB_FILES = ['indicators.js', 'axis.js', 'drawing.js', 'alerts.js'];

function makeContext() {
  const node = () => ({
    textContent: '', innerHTML: '', className: '', hidden: false, value: '', style: {},
    width: 0, height: 0, offsetWidth: 100, offsetHeight: 40,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {}, remove() {}, addEventListener() {}, focus() {}, select() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 300, bottom: 300, right: 600 }),
  });
  const ctx = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: (fn) => fn(),
    AbortController,
    fetch: async () => { throw new Error('no network in test'); },
    localStorage: { getItem: () => null, setItem() {} },
    document: {
      hidden: false,
      addEventListener() {},
      querySelector: () => node(),
      querySelectorAll: () => [],
      createElement: () => node(),
    },
  };
  ctx.window = {
    devicePixelRatio: 1,
    innerWidth: 1400,
    innerHeight: 900,
    addEventListener() {},
    matchMedia: () => ({ matches: true }),
  };
  ctx.globalThis = ctx;
  return ctx;
}

test('lib-модули регистрируются в window.StocksLib', () => {
  const ctx = makeContext();
  vm.createContext(ctx);
  for (const f of LIB_FILES) {
    vm.runInContext(fs.readFileSync(path.join(root, 'public/lib', f), 'utf8'), ctx, { filename: f });
  }
  const lib = ctx.window.StocksLib;
  assert.ok(lib, 'StocksLib не создан');
  for (const name of ['calcEMA', 'calcRSI', 'calcMACD', 'calcVolumeProfile', 'buildTimeAxis', 'segDist', 'distToLine', 'hitDrawing', 'hitMeasure', 'hitAnyMeasure', 'applyDrawDrag', 'evaluateAlert']) {
    assert.equal(typeof lib[name], 'function', `${name} отсутствует в StocksLib`);
  }
});

test('app.js загружается после lib и видит модули', () => {
  const ctx = makeContext();
  vm.createContext(ctx);
  for (const f of LIB_FILES) {
    vm.runInContext(fs.readFileSync(path.join(root, 'public/lib', f), 'utf8'), ctx, { filename: f });
  }
  const appCode = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  assert.doesNotThrow(() => vm.runInContext(appCode, ctx, { filename: 'app.js' }));
  assert.equal(typeof ctx.renderAll, 'function', 'renderAll не определён');
  assert.equal(typeof ctx.applyQuotes, 'function', 'applyQuotes не определён');
  assert.equal(typeof ctx.refreshChartSilent, 'function');
  assert.equal(typeof ctx.deleteDrawingAt, 'function', 'deleteDrawingAt не определён');
});

test('index.html подключает модули ДО app.js', () => {
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const order = ['lib/indicators.js', 'lib/divergence.js', 'lib/axis.js', 'lib/drawing.js', 'lib/alerts.js', 'app.js']
    .map((s) => html.indexOf(s));
  assert.ok(order.every((i) => i >= 0), 'не все скрипты подключены');
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i] > order[i - 1], 'порядок скриптов нарушен');
  }
});

test('renderAll не падает на пустом состоянии', () => {
  const ctx = makeContext();
  vm.createContext(ctx);
  for (const f of LIB_FILES) {
    vm.runInContext(fs.readFileSync(path.join(root, 'public/lib', f), 'utf8'), ctx, { filename: f });
  }
  vm.runInContext(fs.readFileSync(path.join(root, 'public/app.js'), 'utf8'), ctx, { filename: 'app.js' });
  vm.runInContext(`
    state.symbols = [];
    state.quotes = new Map();
    state.selected = null;
    state.userGroups = [];
    state.assign = {};
    state.alerts = [];
    initColumns();
    renderAll();
  `, ctx);
});

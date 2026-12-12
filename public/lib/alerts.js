/**
 * Логика алертов по цене: условие срабатывания по типу направления.
 * Чистая функция: не знает про DOM, уведомления и localStorage.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StocksLib = Object.assign(root.StocksLib || {}, api);
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /**
   * Проверить условие алерта для текущей цены.
   * Для dir === 'cross' сторона фиксируется при первом наблюдении,
   * срабатывание — при переходе цены на другую сторону уровня.
   * @param {object} a     алерт {dir, level, state, startSide}
   * @param {number} price текущая цена
   * @returns {{hit: boolean, how: string}}
   */
  function evaluateAlert(a, price) {
    if (!a || a.state !== 'active' || price == null) return { hit: false, how: '' };
    if (a.dir === 'above') return { hit: price >= a.level, how: 'поднялся выше' };
    if (a.dir === 'below') return { hit: price <= a.level, how: 'опустился ниже' };
    /* пересечение */
    const side = price > a.level ? 'above' : 'below';
    if (!a.startSide) {
      a.startSide = side;
      return { hit: false, how: '' };
    }
    return {
      hit: side !== a.startSide,
      how: price >= a.level ? 'пересёк снизу вверх' : 'пересёк сверху вниз',
    };
  }

  return { evaluateAlert };
});

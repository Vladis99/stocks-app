# Уведомления

Stocks App умеет показывать уведомления **в панели уведомлений Windows** (Action Center)
и **в браузере** (системное уведомление Windows из Chrome/Edge + всплывающая плашка внутри интерфейса).
Каналы работают независимо, а архитектура рассчитана на то, чтобы позже добавить Android-канал
без переписывания сценариев.

## Архитектура

```
источник события                   единая модель события               каналы доставки
──────────────────────────────    ────────────────────────────────    ──────────────────────────────
сценарий из data/notifications.json  ─┐                           ┌─► windows — тост Windows (Action Center)
алерт по цене из браузера            ─┼─► notify.makeEvent(event) ─┼─► browser — SSE → вкладка:
POST /api/notifications/emit         ─┤    {id, ts, title, body,  │     • плашка .toast в интерфейсе
POST /api/notifications/test         ─┘     tag, symbol, kind,     │     • Notification API (Chrome/Edge на Windows)
                                            urgency, source, data} └─► android (будущее) — тот же event
                                                                        через push-шлюз / SSE-клиент
```

- **`src/notify.js`** — чистая логика (без сети/DOM/таймеров): нормализация конфига,
  `evaluateRule(rule, view, state, now)` и `makeEvent`. Покрыта тестами `test/notify.test.js`.
- **`src/server.js`** — watcher правил (опрос `data/notifications.json` и тикер каждые
  `NOTIFY_INTERVAL_MS`, по умолчанию 15 с), диспетчер `dispatchNotification(event, channels)`,
  SSE-поток `/api/notifications/stream`, история последних 200 событий в памяти.
- **Windows-канал** — `scripts/win-toast.ps1`: WinRT `ToastNotificationManager` от имени
  PowerShell (AppId встроенного PowerShell-тоста, отдельная регистрация не нужна).
  Вызовы поставлены в очередь `toastChain`, чтобы не плодить процессы.
- **Браузерный канал** — `public/app.js`: `EventSource('/api/notifications/stream')` →
  `toast()` + `new Notification(...)` (если пользователь разрешил
  «Уведомления на рабочий стол» в панели колокольчика).
- **Алерты по цене** срабатывают в браузере (как и раньше) и теперь дополнительно шлют
  `POST /api/notifications/emit` с `channels: ['windows']` — тост Windows + браузерное
  уведомление.

## Сценарии, которые уже работают

Сценарии задаются в `data/notifications.json` (можно указать другой файл через
`NOTIFICATIONS_FILE`). Правила перечитываются при изменении файла. События
**edge-triggered**: первое наблюдение только запоминает состояние, уведомление приходит
при переходе (уровень пересечён, вход в зону и т. п.). `cooldownMin` подавляет повторные
срабатывания.

| Тип | Что делает | Параметры | Пример |
|---|---|---|---|
| `price_above` | цена пересекла уровень **снизу вверх** | `symbol`, `level`, `cooldownMin` | Сбер выше 280 ₽ |
| `price_below` | цена пересекла уровень **сверху вниз** | `symbol`, `level`, `cooldownMin` | Сбер ниже 260 ₽ |
| `price_cross` | пересечение уровня в любую сторону | `symbol`, `level`, `cooldownMin` | USD/RUB пробил 100 |
| `spike_pct` | резкий скачок цены за окно `windowMin` минут | `symbol`, `windowMin`, `thresholdPct`, `cooldownMin` | AAPL +2% за 15 мин |
| `rsi_zone` | вход RSI в зону перепроданности/перекупленности | `symbol`, `range`, `period`, `zone` (`oversold`/`overbought`), `level` | RSI(14) дневного BR1! ≥ 70 |
| `price_cross_ma` | цена пересекла EMA/SMA | `symbol`, `range`, `ma` (`ema`/`sma`), `period` | IMOEX пересек EMA 200 вверх |
| `ma_cross` | золотой/мёртвый крест двух EMA | `symbol`, `range`, `fast`, `slow` | AAPL: EMA 50/200 |

В комплекте (`data/notifications.json`) уже лежат 7 правил: Сбер 280/260, скачок AAPL ±2%
за 15 мин, RSI BR1! 4Ч перекупленность/перепроданность, IMOEX × EMA 200, крест EMA 50/200 AAPL.

Формат правила:

```json
{
  "id": "sber-above-280",
  "type": "price_above",
  "symbol": "MOEX:SBER",
  "level": 280,
  "cooldownMin": 30,
  "enabled": true,
  "name": "Сбер"
}
```

## Сценарии, которые можно добавить

Это идеи на будущее (пока **не реализованы**): на их основе можно расширять `TYPES`
в `src/notify.js`.

- `volume_spike` — объём бара выше среднего за 20 баров в N раз (подтверждает пробой).
- `fbma_signal` — смена состояния FBMA-индикатора (`up`/`down`/`flat`) на выбранном ТФ.
- `day_change` — дневное изменение больше ±X% (закрытие/открытие дня).
- `rsi_divergence` — появилась бычья/медвежья дивергенция цены и RSI (модуль `divergence.js` уже есть).
- `ma_slope` — EMA развернулась (наклон сменил знак) или цена подошла к EMA на X%.
- `watchlist_digest` — сводка по списку наблюдения утром/вечером «кто вырос/упал сильнее всего».
- `snooze` — напоминание не сработало, повторить через N минут (пока цена в зоне).
- `android_push` — доставка тех же событий на телефон (FCM / собственный push-шлюз).

## Как проверить

1. Откройте http://127.0.0.1:3000, нажмите 🔔 в шапке.
2. В блоке «Уведомления на рабочий стол» нажмите **«Разрешить в браузере»** — появится
   системное уведомление Windows от браузера.
3. Нажмите **«Проверить»** — нативная тост-плашка Windows (Action Center) + плашка
   в интерфейсе + браузерное уведомление; сервер пишет в лог `Уведомление: …`.

Для разработки/тестов можно выключить канал или watcher переменными окружения:
`NOTIFY_WINDOWS=0` (без тост-плашек Windows), `NOTIFY_WATCHER=0` (без правил),
`NOTIFY_INTERVAL_MS=5000` (чаще опрос).

## API

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/notifications/stream` | SSE-поток событий (`event: notification`) |
| GET | `/api/notifications/history` | последние 50 событий (в памяти, сбрасываются при перезапуске) |
| POST | `/api/notifications/test` | тестовое уведомление во все каналы |
| POST | `/api/notifications/emit` | отправить событие (тело — JSON события, `channels` по умолчанию `['windows','browser']`) |

## Под Android в будущем

Сценарии и события уже отделены от транспорта: `dispatchNotification` рассылает одно и то же
событие в каналы. Чтобы добавить телефон, достаточно:
- либо нового канала `android`: сервер отправляет событие на push-шлюз (FCM/WebPush) — на телефоне
  приложение принимает и показывает его в своей панели уведомлений;
- либо мобильный клиент подключается к `/api/notifications/stream` (SSE) или опрашивает
  `/api/notifications/history`, а серверные правила/сценарии при этом не меняются.

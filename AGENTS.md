# AGENTS.md

## Project

Dependency-free Node.js ≥ 18 market dashboard with a vanilla JS `<canvas>` frontend.
No npm dependencies, no build step, no API keys. Sources: MOEX ISS, SPB Exchange, Yahoo Finance.

## Structure

- `src/server.js` — static server + proxy for quotes, charts, search, notifications.
- `src/notify.js` — pure notification rule logic.
- `public/app.js` — UI state, canvas chart rendering, events.
- `public/lib/*.js` — pure logic without DOM (`indicators.js`, `divergence.js`, `axis.js`, `drawing.js`, `alerts.js`); UMD-style, usable via `window.StocksLib` in browser and `require()` in Node.
- `test/*.test.js` — `node:test` tests.
- `data/notifications.json` — notification rules.
- `docs/` — documentation, screenshots, Pine scripts.

## Code conventions

- Keep the project dependency-free and build-free; prefer vanilla JS and Node built-ins.
- UI strings and code comments in Russian; identifiers in English.
- Put testable calculations in `public/lib/` as pure functions and cover them with tests in `test/`.
- Charts are drawn on `<canvas>` in `public/app.js`; indicators are computed over full history and rendered over the visible window.
- Never fabricate prices: if a source is unavailable, return an error / 503 and label the ticker accordingly.

## Commands

```bash
npm test                 # node:test suite
node src/server.js       # start server (or: npm start)
npm run dev              # auto-restart on src/server.js changes
```

- Changes to `src/server.js` require a server restart to take effect.
- After changing frontend files, run tests and reload the page (Ctrl+F5) — the app shows a stale-tab warning via `/api/health`.
- Run `npm test` before finishing any change.

## Git

- Commit every finished change to the current branch immediately; pushing is not required unless the user asks.
- Before starting a new task, commit any pending changes from the previous task first.

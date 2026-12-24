# otcfeed (JavaScript / TypeScript)

Official JavaScript client for the [OTCFeed](https://otcfeed.com) market-data
API: 1-minute candles, current payouts and a live price stream for Quotex OTC
pairs, Pocket Option OTC pairs and forex pairs.

- No dependencies. ESM, Node 20.3 or newer (built-in `fetch`, `AbortSignal.any`)
- TypeScript definitions included (`index.d.ts`)
- Typed errors, timeouts, bounded automatic retry on 429 and 5xx
- Paging through long history and a live stream as async iterators
- For servers and scripts: the client refuses to run with a key inside a browser

OTCFeed is an independent data provider, not affiliated with or endorsed by
Quotex or Pocket Option. Data is for research and education. Not financial advice.

## Install

```bash
npm install github:otcfeed/otcfeed-js
```

Get a free key at <https://otcfeed.com/signup> and put it in the environment:

```bash
export OTCFEED_API_KEY=otcf_your_key
```

Use the client from a server or a script. Never put your key in a web page or
in a URL: every visitor could read it. A page talks to your own backend, and
your backend talks to OTCFeed.

## 60-second example

```js
import { OTCFeed } from "otcfeed";

const client = new OTCFeed();                       // reads OTCFEED_API_KEY
console.log((await client.health()).lag_seconds, "s delay");   // no key needed

const { symbols } = await client.symbols();
console.log(symbols.length, "symbols; first:", symbols[0].symbol, symbols[0].status);

for (const c of await client.candles("EURUSD_otc", { tf: "5m", limit: 3 })) {
  console.log(c.time, c.open, c.high, c.low, c.close);
}
```

Symbols: Quotex OTC `EURUSD_otc`, Pocket Option OTC `po.EURUSD_otc`, forex
`fx.EURUSD`. The same pair at two brokers is two symbols, because OTC prices
differ by platform. Times in answers are Unix seconds (UTC); a candle's `time`
is the start of its interval.

## Features

| Area | Methods | State |
| --- | --- | --- |
| Symbols, status, payouts | `symbols()`, `payouts()`, `overview()`, `health()` | available |
| Candles | `candles()`, `latestPrice()`, `iterHistory()` (pages through a long range), `findMissing()` | available |
| Live price of one symbol | `stream()` | available on paid plans |
| Indicators (92) and candlestick patterns (47) | `indicators()`, `indicator()`, `indicatorBatch()` | see the note below |
| Data quality | `quality()`, `gaps()`, `coverage()`, `freshness()`, `status()`, `marketHours()` | see the note below |
| Monthly files | `datasets()`, `download()` (checks SHA-256) | see the note below |
| Sandbox without a key | `new OTCFeed({ sandbox: true })`: fixed past days of a few symbols | see the note below |
| Live prices of many symbols | `streamMany()` | **not enabled yet** |
| Webhooks | none in this package | **not enabled yet** |

Note: the API switches feature groups on one at a time. When a group is not on
yet, its methods throw `ApiError` with `status === 404`. The current state is
on <https://otcfeed.com/docs>.

**Not enabled yet** means the code is in this package and tested, but the API
does not offer it in production today: `streamMany()` throws `ApiError` (404)
until multi-symbol streams are switched on, and webhooks are not sent yet.
Use `stream()` for one symbol, or poll `candles()`.

## TypeScript

The types come with the package; nothing else to install.

```ts
import { OTCFeed, type Candle, type Timeframe } from "otcfeed";

const client = new OTCFeed();
const tf: Timeframe = "5m";
const candles: Candle[] = await client.candles("fx.EURUSD", { tf, limit: 100 });
```

In the types of `quality()` and `gaps()` answers every field is optional on
purpose, so a field added at the API never breaks your build.

## Reference

```js
new OTCFeed({ apiKey, timeout = 15, maxRetries = 2, backoff = 2, maxRetryWait = 65, sandbox = false, validate = false })
```

| Method | Returns |
| --- | --- |
| `symbols()` | `{ ok, checked, symbols }`; each symbol has `symbol`, `name`, `market`, `broker`, `first`, `last`, `bars_1m`, `live`, `updated`, `status`, `payout` |
| `candles(symbol, { tf, limit, start, end, raw, signal })` | array of `{ time, open, high, low, close, complete }`, oldest first; `raw: true` returns the whole answer |
| `iterHistory(symbol, start, { end, tf, pageSize, pause })` | async iterator of candles over a long range, one request per 5000 candles |
| `stream(symbol, { reconnect, maxReconnects, readTimeout, signal })` | async iterator of `{ time, open, high, low, close, payout, at }` (paid plans) |
| `overview()` | `{ ok, symbols: [{ symbol, name, broker, market, price, change_1h, payout }] }` |
| `health()` | `{ ok, newest, live_at, lag_seconds, brokers }` |
| `latestPrice(symbol)` | `{ symbol, time, price, forming, delayedMinutes }` or `null` |
| `payouts(broker)` | array of `{ symbol, broker, payout, active, at }`, highest first |

`start` and `end` are Unix seconds or `Date` objects. `tf` is one of
`1m 5m 15m 30m 1h 4h 1d`. `limit` is 1 to 5000. Without `start` and `end` the
last `limit` intervals up to now are read, so a closed market gives fewer
candles or none. `validate: true` checks the shape of every candle.

### History

```js
const end = Math.floor(Date.now() / 1000);
const rows = [];
for await (const c of client.iterHistory("po.EURUSD_otc", end - 3 * 86400, { end })) rows.push(c);
console.log(rows.length, "candles");
```

How far back you can go depends on your plan (free: 3 days). Minutes without
data are absent; they are never filled in.

### Live stream of one symbol (paid plans)

```js
let last = null;
for await (const tick of client.stream("po.EURUSD_otc")) {   // reconnects by itself
  if (last && tick.time !== last.time) console.log("closed candle:", last);
  last = tick;
}
```

Each event is the state of the 1-minute candle that is still forming, not a
single tick. The API closes a connection after 10 minutes; the iterator
reconnects and waits longer after each failed attempt (1 s doubling to 30 s).
Pass an `AbortSignal` as `signal`, or `break` out of the loop, to stop.

### Errors

```js
import { ApiError, AuthError, DailyLimitError, PlanError, RateLimitError, NetworkError } from "otcfeed";

try {
  await client.candles("EURUSD_otc");
} catch (e) {
  if (e instanceof AuthError) { /* 401: no key, or an invalid or revoked key */ }
  else if (e instanceof PlanError) { /* 403: not included in your plan */ }
  else if (e instanceof DailyLimitError) { /* 429: the daily quota of a free key is used up (never retried) */ }
  else if (e instanceof RateLimitError) { /* 429; e.retryAfter is set only if the API sends Retry-After */ }
  else if (e instanceof ApiError) { /* other status: e.status, e.code, e.apiMessage, e.body */ }
  else if (e instanceof NetworkError) { /* timeout or connection problem */ }
  else throw e;
}
```

Retries are bounded (2 by default) with a growing, slightly random wait;
`Retry-After` is honoured up to `maxRetryWait` (65 s). A missing or wrong key,
a plan error, a bad request and the daily quota are thrown at once and never
retried. `client.rateLimit` holds the limits the API reported with the last
answer (`null` where it sent none).

### Indicators, data quality, monthly files, sandbox

```js
const feed = new OTCFeed();                        // { sandbox: true }: fixed past days, no key
await feed.indicator("EURUSD_otc", "rsi", { tf: "5m", params: { length: 14 }, latest: true });
await feed.indicatorBatch(["EURUSD_otc", "fx.EURUSD"], ["rsi", { id: "ema", params: { length: 50 } }]);
await feed.quality("EURUSD_otc"); await feed.gaps("EURUSD_otc"); await feed.status();
const bytes = await feed.download("EURUSD_otc", "2026-12");      // Uint8Array, SHA-256 checked
```

Indicators are calculated on closed candles only; `null` means warm-up.

`(await feed.quality(symbol)).last_24h` counts the minutes of the last day:
`observed_minutes` (with a candle), `confirmed_closed_minutes`,
`feed_interruption_minutes`, `missing_expected_minutes` and `unknown_minutes`,
with `raw_calendar_coverage_percent` and `market_adjusted_completeness_percent`
(`null` when it cannot be known). `(await feed.gaps(symbol)).gaps` lists each
run of minutes without a candle with its `kind`; `feed.gaps(symbol, { kind:
"feed_interruption" })` returns one kind only. A closed market is not counted
as a fault.

### Many symbols on one connection (not enabled yet)

```js
const stop = new AbortController();
for await (const event of feed.streamMany(["EURUSD_otc", "po.EURUSD_otc"], { backfill: true, signal: stop.signal })) {
  // "price" events; "gap" when minutes passed while reconnecting, then "candle" for those minutes
}
```

This is ready in the client and will work when the API switches multi-symbol
streams on. Until then it throws `ApiError` with status 404.

## Limitations

- Free keys: data 15 minutes delayed, 3 days of history, 50 requests a day,
  60 a minute, no live stream. Plans: <https://otcfeed.com/pricing>.
- Server-side only (Node 20.3+). ESM only: use `import`, not `require`.
- No tick data. The smallest unit is the 1-minute candle; the stream sends the
  state of the minute that is still forming.
- Missing minutes are never filled in. A minute without data is absent.
- Only the current payout of a pair; no payout history.
- Market data only: no orders, no access to an account at any broker.
- Multi-symbol streams and webhooks are not enabled yet (see above).
- While the version starts with 0, a minor version (0.3) may change the interface.

## Links

- Documentation: <https://otcfeed.com/docs>
- OpenAPI description: <https://otcfeed.com/openapi.json>
- Python client: <https://github.com/otcfeed/otcfeed-python>
- MCP server: <https://github.com/otcfeed/otcfeed-mcp>
- Examples (Next.js, Express, React with a backend, TypeScript): <https://github.com/otcfeed/otcfeed-examples>
- Changes: [CHANGELOG.md](https://github.com/otcfeed/otcfeed-js/blob/main/CHANGELOG.md)
- Support: <support@otcfeed.com>

## Tests

```bash
npm test
```

The tests use a local mock server and never call the real API.

## Licence

MIT. Maintained by the OTCFeed Team, <support@otcfeed.com>.

A backtest result is not a forecast. Past results do not guarantee future
results. Trading carries a risk of loss.

## Independence

OTCFeed is an independent data provider. It is not affiliated with, endorsed by or sponsored by Quotex, Pocket Option or any other broker or trading platform. OTC prices are specific to each broker. The data is for research and education and is not financial advice.

Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) · Security: [SECURITY.md](SECURITY.md) · Changes: [CHANGELOG.md](CHANGELOG.md)

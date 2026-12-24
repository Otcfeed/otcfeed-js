# Changelog

Versions follow [semantic versioning](https://semver.org). While the major version is 0, a new minor version (0.3) may change the interface; a patch version (0.2.1) only fixes things.

## 0.2.0 (first public release)

The first public version. Multi-symbol streams (`streamMany()`) are in the package but **not enabled yet** at the API; webhooks are not enabled yet either. Indicators, data quality, monthly files and the sandbox work where the API has that feature group switched on (a 404 answer means it is not on yet).

Added
- `streamMany()` with `AbortSignal`, reconnect, resubscribe, duplicate dropping, `gap` events and `backfill`.
- `indicators()`, `indicator()`, `indicatorBatch()`; `quality()`, `gaps()` (with `kind` to read one kind of gap), `coverage()`, `freshness()`, `status()`, `marketHours()`. Quality answers say for every minute without a candle whether the market was closed, the feed was interrupted, the minute is missing, or it is unknown.
- `datasets()` and `download()` (checks SHA-256).
- `latestPrice()`, `payouts()`.
- `sandbox: true`: fixed past days, no key. `validate: true` checks every candle. `signal` on requests and history.
- `client.rateLimit`: the limits reported with the last answer.
- `DailyLimitError`; `code` on every `ApiError`; full TypeScript types. The fields of `quality()` and `gaps()` answers are all optional in the types, so a new field at the API never breaks a build.
- `candles()` without a key throws `AuthError` when the API answers with no candles and asks for a key, instead of returning an empty array.

Changed
- Retry waits now have a random part, and a `Retry-After` longer than `maxRetryWait` (65 s) is raised instead of waited for. The daily quota is never retried.

## 0.1.0 (not published)

First version: symbols, candles, history paging, single-symbol stream, overview, health, TypeScript types.

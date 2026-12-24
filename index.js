// JavaScript client for the OTCFeed market-data API (https://otcfeed.com/docs).
// ESM, Node 20.3+ (global fetch, AbortSignal.any), no dependencies.

export const VERSION = "0.2.0";
export const DEFAULT_BASE_URL = "https://otcfeed.com";
export const TIMEFRAMES = Object.freeze({
  "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400,
});
const MAX_LIMIT = 5000;

/** Base class for every error thrown by this package. */
export class OTCFeedError extends Error {
  constructor(message) { super(message); this.name = this.constructor.name; }
}

/** The request did not get an answer: connection problem or timeout. */
export class NetworkError extends OTCFeedError {}

/** The API answered with an error status. */
export class ApiError extends OTCFeedError {
  constructor(status, message, body = null) {
    super(`${status}: ${message}`);
    this.status = status;
    this.apiMessage = message;
    this.body = body;
    /** the fixed word of the error, for example "plan_required"; null when the API sent none */
    this.code = body?.code ?? null;
  }
}

/** 401: the key is missing, invalid or revoked. */
export class AuthError extends ApiError {}

/** 403: not included in the plan of this key (for example /v1/stream with a free key). */
export class PlanError extends ApiError {}

/** 429: rate limit. `retryAfter` is seconds from the Retry-After header, or null when the API sends none. */
export class RateLimitError extends ApiError {
  constructor(status, message, body = null, retryAfter = null) {
    super(status, message, body);
    this.retryAfter = retryAfter;
  }
}

/** 429: the daily quota is used up. Never retried; `retryAfter` is the time until 00:00 UTC in seconds. */
export class DailyLimitError extends RateLimitError {}

const sleep = (seconds, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const timer = setTimeout(done, Math.max(0, seconds) * 1000);
  function done() { signal?.removeEventListener("abort", done); clearTimeout(timer); resolve(); }
  signal?.addEventListener("abort", done, { once: true });
});

function toUnix(value) {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Date) return Math.floor(value.getTime() / 1000);
  return Math.floor(Number(value));
}

function checkTf(tf) {
  if (!Object.hasOwn(TIMEFRAMES, tf)) throw new TypeError("tf must be one of " + Object.keys(TIMEFRAMES).join(", "));
}

async function errorFrom(response) {
  const text = await response.text().catch(() => "");
  let body = null;
  try { const parsed = JSON.parse(text); if (parsed && typeof parsed === "object") body = parsed; } catch { /* not JSON */ }
  const message = String(body?.error || body?.detail || text.trim().slice(0, 200) || "HTTP error");
  const status = response.status;
  if (status === 401) return new AuthError(status, message, body);
  if (status === 403) return new PlanError(status, message, body);
  if (status === 429) {
    const raw = response.headers.get("retry-after");
    const seconds = raw === null || raw === "" ? NaN : Number(raw);
    const daily = body?.code === "daily_quota_exceeded" || message.includes("daily limit");
    return new (daily ? DailyLimitError : RateLimitError)(status, message, body, Number.isFinite(seconds) ? Math.max(0, seconds) : null);
  }
  return new ApiError(status, message, body);
}

/** The X-RateLimit-* headers as numbers (null when not sent). */
function rateLimits(headers) {
  const number = (name) => { const v = headers?.get(name); return v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v); };
  return { limit: number("x-ratelimit-limit"), remaining: number("x-ratelimit-remaining"), reset: number("x-ratelimit-reset"),
    limitDay: number("x-ratelimit-limit-day"), remainingDay: number("x-ratelimit-remaining-day"), resetDay: number("x-ratelimit-reset-day") };
}

/** Seconds before the next try, or null when trying again makes no sense (key, plan, wrong request, daily quota, very long Retry-After). */
function retryWait(error, attempt, backoff, longest) {
  if (error instanceof DailyLimitError) return null;
  if (error instanceof RateLimitError) {
    if (error.retryAfter !== null) return error.retryAfter <= longest ? error.retryAfter + Math.random() * 0.25 : null;
  } else if (error instanceof ApiError) {
    if (error.status < 500) return null;
  } else if (!(error instanceof NetworkError)) return null;
  return Math.min(longest, backoff * 2 ** attempt) * (0.5 + Math.random() / 2);
}

/** Server-sent events of a response body as { event, id, data }. */
async function* readEvents(body, onChunk) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    onChunk?.();
    buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const item = { event: "message", id: null, data: [] };
      for (const line of buffer.slice(0, cut).split("\n")) {
        const at = line.indexOf(":");
        const field = at < 0 ? line : line.slice(0, at);
        const value = at < 0 ? "" : line.slice(at + 1).replace(/^ /, "");
        if (field === "data") item.data.push(value);
        else if (field === "event") item.event = value;
        else if (field === "id") item.id = value;
      }
      buffer = buffer.slice(cut + 2);
      if (!item.data.length) continue;
      let data;
      try { data = JSON.parse(item.data.join("\n")); } catch { continue; }
      if (data && typeof data === "object") yield { event: item.event, id: item.id, data };
    }
  }
}

const names = (symbols) => (typeof symbols === "string" ? symbols : [...symbols].join(","));

/** Throws a TypeError when a candle does not have the documented shape. */
export function assertCandle(c) {
  const ok = c && Number.isInteger(c.time) && ["open", "high", "low", "close"].every((k) => Number.isFinite(c[k])) && c.high >= c.low;
  if (!ok) throw new TypeError("not a valid candle: " + JSON.stringify(c));
  return c;
}

export class OTCFeed {
  /**
   * @param {object} [options]
   * @param {string} [options.apiKey]   otcf_... key; default: process.env.OTCFEED_API_KEY
   * @param {string} [options.baseUrl]  change only for tests
   * @param {number} [options.timeout]  seconds to wait for a normal request (default 15)
   * @param {number} [options.maxRetries] repeats after a 429, a 5xx answer or a network problem (default 2)
   * @param {number} [options.backoff]  first wait between retries in seconds; doubles each time (default 2)
   * @param {number} [options.maxRetryWait] longest single wait in seconds; a longer Retry-After is thrown (default 65)
   * @param {boolean} [options.sandbox] use the free sandbox: fixed past days, no key needed
   * @param {boolean} [options.validate] check the shape of every candle and throw a TypeError when it is wrong
   * After every answer `client.rateLimit` holds the limits the API reported.
   */
  constructor(options = {}) {
    if (typeof options === "string") options = { apiKey: options };
    const env = typeof process !== "undefined" ? process.env?.OTCFEED_API_KEY : undefined;
    this.apiKey = options.apiKey || env || null;
    const envBase = typeof process !== "undefined" ? process.env?.OTCFEED_BASE_URL : undefined;   // only for tests
    this.baseUrl = (options.baseUrl || envBase || DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeout = options.timeout ?? 15;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.backoff = options.backoff ?? 2;
    this.maxRetryWait = options.maxRetryWait ?? 65;
    this.sandbox = Boolean(options.sandbox);
    this.validate = Boolean(options.validate);
    this.rateLimit = rateLimits(null);
    if (this.apiKey && !this.sandbox && typeof window !== "undefined" && typeof document !== "undefined") {
      throw new OTCFeedError("Do not use an API key in browser code: every visitor could read it. Call OTCFeed from your server.");
    }
    this.userAgent = options.userAgent || `otcfeed-js/${VERSION}`;
  }

  #headers(accept) {
    const headers = { Accept: accept, "User-Agent": this.userAgent };
    if (this.apiKey && !this.sandbox) headers.Authorization = "Bearer " + this.apiKey;
    return headers;
  }

  #url(path, params = {}) {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) query.set(k, String(v));
    const qs = query.toString();
    return this.baseUrl + (this.sandbox ? path.replace("/v1/", "/v1/sandbox/") : path) + (qs ? "?" + qs : "");
  }

  async #once(url, body, signal) {
    let response;
    let text;
    try {
      response = await fetch(url, {
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
        headers: { ...this.#headers("application/json"), ...(body ? { "Content-Type": "application/json" } : {}) },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(this.timeout * 1000)]) : AbortSignal.timeout(this.timeout * 1000),
      });
      this.rateLimit = rateLimits(response.headers);
      if (!response.ok) throw await errorFrom(response);
      text = await response.text();
    } catch (e) {
      if (e instanceof OTCFeedError) throw e;
      signal?.throwIfAborted();
      throw new NetworkError("request failed: " + (e?.cause?.message || e?.message || e));
    }
    let data;
    try { data = JSON.parse(text); } catch { throw new ApiError(response.status, "the answer was not JSON"); }
    if (data && data.ok === false) throw new ApiError(response.status, String(data.error || "request failed"), data);
    return data;
  }

  async #get(path, params, { body, signal } = {}) {
    const url = this.#url(path, params);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#once(url, body, signal);
      } catch (e) {
        const wait = retryWait(e, attempt, this.backoff, this.maxRetryWait);
        if (wait === null || attempt >= this.maxRetries) throw e;
        await sleep(wait, signal);
        signal?.throwIfAborted();
      }
    }
  }

  /** GET /v1/symbols: `{ ok, checked, symbols: [...] }`. */
  symbols() { return this.#get("/v1/symbols"); }

  /**
   * GET /v1/candles: candles for one symbol, oldest first.
   * Options: tf ("1m"), limit (1000, up to 5000), start and end (Unix seconds or Date, sent as from/to),
   * raw (true = return the whole answer instead of only the candles).
   */
  async candles(symbol, { tf = "1m", limit = 1000, start, end, raw = false, signal } = {}) {
    checkTf(tf);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new RangeError(`limit must be between 1 and ${MAX_LIMIT}`);
    const data = await this.#get("/v1/candles", { symbol, tf, limit, from: toUnix(start), to: toUnix(end) }, { signal });
    // without a key the API answers 200 with login_required and no candles: say so instead of returning an empty list
    if (!this.apiKey && !this.sandbox && data.login_required && !(data.candles ?? []).length) {
      throw new AuthError(401, "an API key is needed for candles: set OTCFEED_API_KEY (free key: https://otcfeed.com/signup)", data);
    }
    if (this.validate) (data.candles ?? []).forEach(assertCandle);
    return raw ? data : (data.candles ?? []);
  }

  /**
   * Every candle from `start` to `end` (default: now), oldest first, requested page by page.
   * Options: end, tf ("1m"), pageSize (5000), pause (seconds between requests, default 1).
   */
  async *iterHistory(symbol, start, { end, tf = "1m", pageSize = MAX_LIMIT, pause = 1, signal } = {}) {
    checkTf(tf);
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_LIMIT) throw new RangeError(`pageSize must be between 1 and ${MAX_LIMIT}`);
    const step = TIMEFRAMES[tf];
    let cursor = toUnix(start);
    if (!Number.isFinite(cursor)) throw new TypeError("start is required (Unix seconds or Date)");
    cursor -= cursor % step;
    const stop = toUnix(end) ?? Math.floor(Date.now() / 1000);
    let lastTime = -1;
    let first = true;
    while (cursor < stop) {
      if (!first && pause > 0) await sleep(pause, signal);
      signal?.throwIfAborted();
      first = false;
      const pageEnd = Math.min(cursor + pageSize * step, stop);
      for (const candle of await this.candles(symbol, { tf, limit: pageSize, start: cursor, end: pageEnd, signal })) {
        if (candle.time > lastTime) { lastTime = candle.time; yield candle; }
      }
      cursor = pageEnd;
    }
  }

  /** GET /v1/overview: `{ ok, symbols: [{ symbol, name, broker, market, price, change_1h, payout }] }`. */
  overview() { return this.#get("/v1/overview"); }

  /** GET /v1/health: newest candle and the current delay in seconds. No key needed. */
  health() { return this.#get("/v1/health"); }

  /** The newest price: `{ symbol, time, price, forming, delayedMinutes }`, or null without a recent candle. */
  async latestPrice(symbol) {
    const data = await this.candles(symbol, { limit: 5, raw: true });
    const last = data.candles?.at(-1);
    return last ? { symbol, time: last.time, price: last.close, forming: Boolean(last.forming), delayedMinutes: data.delayed_minutes ?? 0 } : null;
  }

  /** Payouts listed in the last hour, highest first: `[{ symbol, broker, payout, active, at }]`. */
  async payouts(broker) {
    return (await this.symbols()).symbols.filter((s) => s.payout && (!broker || s.broker === broker))
      .map((s) => ({ symbol: s.symbol, broker: s.broker, payout: s.payout.value, active: s.payout.active, at: s.payout.at }))
      .sort((a, b) => (b.payout ?? 0) - (a.payout ?? 0) || (a.symbol < b.symbol ? -1 : 1));
  }

  /** GET /v1/indicators: every indicator with its parameters, formula and warm-up. */
  async indicators() { return (await this.#get("/v1/indicators")).indicators; }

  /**
   * GET /v1/indicator: one indicator on closed candles, e.g. `indicator("EURUSD_otc", "macd", { params: { fast: 12 } })`.
   * Options: params, tf, limit (200), start, end, gaps ("reset" or "ignore"), latest (only the newest value), raw, signal.
   */
  async indicator(symbol, id, { params = {}, tf = "1m", limit = 200, start, end, gaps = "reset", latest = false, raw = false, signal } = {}) {
    checkTf(tf);
    const data = await this.#get("/v1/indicator", { ...params, symbol, id, tf, limit, from: toUnix(start), to: toUnix(end), gaps, latest: latest ? 1 : undefined }, { signal });
    return raw ? data : latest ? data.latest : data.values;
  }

  /** POST /v1/indicators/batch: several indicators for several symbols. */
  indicatorBatch(symbols, indicators, { tf = "1m", limit = 1, gaps = "reset", signal } = {}) {
    return this.#get("/v1/indicators/batch", {}, { body: { symbols: [...symbols], indicators: [...indicators], tf, limit, gaps }, signal });
  }

  /** GET /v1/quality: data quality of one symbol (minutes observed, closed, interrupted, missing, unknown), or a summary per broker. */
  quality(symbol) { return this.#get("/v1/quality", { symbol }); }
  /**
   * GET /v1/gaps: the runs of minutes without a candle, in `gaps` (default: the last 24 hours, at most 31 days).
   * Options: start, end, kind ("confirmed_closed", "feed_interruption", "missing_expected" or "unknown": only that kind).
   */
  gaps(symbol, { start, end, kind } = {}) { return this.#get("/v1/gaps", { symbol, from: toUnix(start), to: toUnix(end), kind }); }
  /** GET /v1/coverage: first and last candle of every symbol. */
  async coverage({ symbol, broker } = {}) { return (await this.#get("/v1/coverage", { symbol, broker })).symbols; }
  /** GET /v1/freshness: LIVE, DELAYED, STALE, CLOSED or UNKNOWN per symbol. */
  async freshness({ symbols, broker } = {}) { return (await this.#get("/v1/freshness", { symbols: symbols && names(symbols), broker })).symbols; }
  /** GET /v1/status: state of every broker feed and incidents of the last 7 days. */
  status() { return this.#get("/v1/status"); }
  /** GET /v1/market-hours. */
  marketHours(symbol) { return this.#get("/v1/market-hours", { symbol }); }
  /** GET /v1/datasets: the monthly files your plan can download. */
  datasets(symbols, { tf = "1m", start, end } = {}) { return this.#get("/v1/datasets", { symbols: names(symbols), tf, from: toUnix(start), to: toUnix(end) }); }

  /** One monthly file as a Uint8Array, checked with SHA-256. `format`: csv, json or jsonl. */
  async download(symbol, month, { tf = "1m", format = "csv", signal } = {}) {
    const url = this.#url(`/v1/datasets/${encodeURIComponent(symbol)}/${tf}/${month}`, { format });
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(url, { headers: this.#headers("*/*"), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(300000)]) : AbortSignal.timeout(300000) });
        this.rateLimit = rateLimits(response.headers);
        if (!response.ok) throw await errorFrom(response);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const want = response.headers.get("x-content-sha256");
        const have = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
        if (want && want !== have) throw new NetworkError("the download is not complete");
        return bytes;
      } catch (e) {
        signal?.throwIfAborted();
        const error = e instanceof OTCFeedError ? e : new NetworkError("download interrupted: " + (e?.message || e));
        const wait = retryWait(error, attempt, this.backoff, this.maxRetryWait);
        if (wait === null || attempt >= this.maxRetries) throw error;
        await sleep(wait, signal);
      }
    }
  }

  /**
   * GET /v1/streams (paid plans): live prices of many symbols on one connection, as an async iterator of
   * `{ event: "price", symbol, time, open, high, low, close, payout, status, seq, skipped }`.
   * Reconnects by itself, subscribes again and drops prices it already delivered. When whole minutes passed in between it
   * yields `{ event: "gap", symbol, from, to }`; with `backfill: true` the closed candles of that time follow as `{ event: "candle" }`.
   * Options: broker, backfill, allEvents (also hello, status, heartbeat, bye), maxReconnects, readTimeout, minBackoff, maxBackoff, signal, query.
   */
  async *streamMany(symbols, { broker, backfill = false, allEvents = false, maxReconnects = null, readTimeout = 40, minBackoff = 1, maxBackoff = 30, signal, query = {} } = {}) {
    const url = this.#url("/v1/streams", { ...query, symbols: names(symbols), broker });
    const last = new Map();
    let fresh = new Set();
    let lastId = null;
    let failures = 0;
    while (!signal?.aborted) {
      let error = null;
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      let idle;
      const arm = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(new Error("no data for " + readTimeout + " s")), readTimeout * 1000); };
      fresh = new Set(last.keys());
      try {
        arm();
        const response = await fetch(url, { headers: { ...this.#headers("text/event-stream"), ...(lastId ? { "Last-Event-ID": lastId } : {}) }, signal: controller.signal });
        this.rateLimit = rateLimits(response.headers);
        if (!response.ok) throw await errorFrom(response);
        for await (const { event, id, data } of readEvents(response.body, arm)) {
          if (event !== "price") {
            if (allEvents) yield { event, ...data };
            if (event === "bye" && data.reason === "replay_finished") return;
            continue;
          }
          failures = 0;
          if (id) lastId = id;
          const state = JSON.stringify([data.time, data.open, data.high, data.low, data.close, data.payout]);
          const old = last.get(data.symbol);
          const first = fresh.delete(data.symbol);
          if (old && (old.state === state || data.time < old.time)) continue;      // already delivered
          clearTimeout(idle);                                                       // the consumer may take its time
          if (old && first && data.time - old.time > 60) {
            yield { event: "gap", symbol: data.symbol, from: old.time, to: data.time };
            if (backfill) for (const c of await this.candles(data.symbol, { limit: MAX_LIMIT, start: old.time, end: data.time, signal })) if (!c.forming) yield { event: "candle", symbol: data.symbol, ...c };
          }
          last.set(data.symbol, { time: data.time, state });
          yield { event: "price", ...data };
          arm();
        }
      } catch (e) {
        if (signal?.aborted) return;
        error = e instanceof OTCFeedError ? e : new NetworkError("stream interrupted: " + (controller.signal.reason?.message || e?.cause?.message || e?.message || e));
      } finally {
        clearTimeout(idle);
        signal?.removeEventListener("abort", onAbort);
        controller.abort();
      }
      if (signal?.aborted) return;
      let wait = minBackoff;
      if (error) {
        const again = retryWait(error, Math.min(failures, 10), minBackoff, Math.max(maxBackoff, this.maxRetryWait));
        if (again === null) throw error;
        wait = error instanceof RateLimitError ? again : Math.min(again, maxBackoff);
      }
      failures += 1;
      if (maxReconnects !== null && failures > maxReconnects) { if (error) throw error; return; }
      await sleep(wait, signal);
    }
  }

  /**
   * GET /v1/stream (paid plans): async iterator of `{ time, open, high, low, close, payout, at }`,
   * the state of the forming minute. Reconnects by itself (the API closes a connection after 10 minutes)
   * with a growing wait while reconnecting fails. 400, 401 and 403 are thrown at once.
   * Options: reconnect (true), maxReconnects (null = keep trying), readTimeout (40 s without any data),
   * minBackoff (1 s), maxBackoff (30 s), signal (AbortSignal that ends the iterator).
   */
  async *stream(symbol, { reconnect = true, maxReconnects = null, readTimeout = 40, minBackoff = 1, maxBackoff = 30, signal } = {}) {
    const url = this.#url("/v1/stream", { symbol });
    let failures = 0;
    let delay = minBackoff;
    while (!signal?.aborted) {
      let error = null;
      let serverRetry = null;
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      let idle;
      const arm = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(new Error("no data for " + readTimeout + " s")), readTimeout * 1000); };
      try {
        arm();
        const response = await fetch(url, { headers: this.#headers("text/event-stream"), signal: controller.signal });
        if (!response.ok) throw await errorFrom(response);
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of response.body) {
          arm();
          buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n");
          let cut;
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const data = [];
            for (const line of block.split("\n")) {
              if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
              else if (line.startsWith("retry:")) { const ms = Number(line.slice(6)); if (Number.isFinite(ms)) serverRetry = ms / 1000; }
            }
            if (!data.length) continue;               // comment (": keep-alive") or retry only
            let event;
            try { event = JSON.parse(data.join("\n")); } catch { continue; }
            failures = 0;
            delay = minBackoff;
            clearTimeout(idle);                        // the consumer may take its time
            yield event;
            arm();
          }
        }
      } catch (e) {
        if (signal?.aborted) return;
        if (e instanceof DailyLimitError || (e instanceof ApiError && e.status < 500 && !(e instanceof RateLimitError))) throw e;
        error = e instanceof OTCFeedError ? e : new NetworkError("stream interrupted: " + (controller.signal.reason?.message || e?.cause?.message || e?.message || e));
        if (e instanceof RateLimitError && e.retryAfter !== null) serverRetry = e.retryAfter;
      } finally {
        clearTimeout(idle);
        signal?.removeEventListener("abort", onAbort);
        controller.abort();
      }
      if (signal?.aborted) return;
      failures += 1;
      if (!reconnect || (maxReconnects !== null && failures > maxReconnects)) {
        if (error) throw error;
        return;
      }
      let wait = minBackoff;
      if (error) {
        wait = delay;
        delay = Math.min(delay * 2, maxBackoff);
        if (error instanceof RateLimitError && serverRetry !== null) wait = Math.max(wait, serverRetry);
      }
      await sleep(wait, signal);
    }
  }
}

/** Start times (Unix seconds) of the intervals without a candle, between the first and last candle or start/end. */
export function findMissing(candles, { tf = "1m", start, end } = {}) {
  checkTf(tf);
  const step = TIMEFRAMES[tf];
  const times = [...new Set(candles.map((c) => c.time))].sort((a, b) => a - b);
  let lo = toUnix(start) ?? times[0];
  const hi = toUnix(end) ?? (times.length ? times[times.length - 1] + step : undefined);
  if (lo === undefined || hi === undefined) return [];
  lo -= lo % step;
  const have = new Set(times);
  const missing = [];
  for (let t = lo; t < hi; t += step) if (!have.has(t)) missing.push(t);
  return missing;
}

export default OTCFeed;

// Type definitions for the otcfeed package (https://otcfeed.com/docs).

export declare const VERSION: string;
export declare const DEFAULT_BASE_URL: string;

export type Timeframe = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d";
export declare const TIMEFRAMES: Readonly<Record<Timeframe, number>>;

/** Unix seconds (UTC) or a Date. */
export type TimeLike = number | Date;

export type SymbolStatus = "LIVE" | "DELAYED" | "STALE" | "CLOSED" | "UNKNOWN" | "SAMPLE";

export interface Payout {
  /** Percent for a 1-minute trade. */
  value: number;
  /** false when the pair is closed for trading. */
  active: boolean;
  /** Unix seconds (UTC) of this payout value. */
  at: number;
}

export interface SymbolInfo {
  symbol: string;
  name: string;
  market: string;
  broker: string;
  broker_name: string;
  /** Time of the first 1-minute candle, Unix seconds. */
  first: number;
  /** Time of the last 1-minute candle, Unix seconds. */
  last: number;
  bars_1m: number;
  /** true when a price update arrived in the last 30 seconds. */
  live: boolean;
  /** Unix time of the last price update, or null when there is none. */
  updated: number | null;
  status: SymbolStatus;
  payout: Payout | null;
}

export interface SymbolsResponse {
  ok: true;
  /** Unix time at which the status of every symbol was worked out. */
  checked: number;
  symbols: SymbolInfo[];
  [key: string]: unknown;
}

export interface Candle {
  /** Start of the interval, Unix seconds (UTC). */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** false while the bucket is forming or when minutes are missing. */
  complete: boolean;
  /** Present and true for the minute that is still running. */
  forming?: boolean;
}

export interface CandlesResponse {
  ok: true;
  symbol: string;
  tf: Timeframe;
  candles: Candle[];
  payout?: Payout | null;
  [key: string]: unknown;
}

export interface OverviewItem {
  symbol: string;
  name: string;
  broker: string;
  market: string;
  price: number;
  /** Change over the last hour in percent, or null. */
  change_1h: number | null;
  /** Payout in percent, or null. */
  payout: number | null;
  [key: string]: unknown;
}

export interface OverviewResponse {
  ok: true;
  symbols: OverviewItem[];
  [key: string]: unknown;
}

export interface HealthResponse {
  ok: true;
  newest: number | null;
  live_at: number | null;
  lag_seconds: number | null;
  brokers: Record<string, { lag_seconds: number | null; live_at: number | null }>;
  [key: string]: unknown;
}

/** One live update: the state of the 1-minute candle that is still forming. */
export interface StreamEvent {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Current payout in percent, or null. */
  payout: number | null;
  /** When the event was sent, Unix seconds. */
  at: number;
  [key: string]: unknown;
}

export interface ClientOptions {
  /** otcf_... key. Default: process.env.OTCFEED_API_KEY. */
  apiKey?: string;
  baseUrl?: string;
  /** Seconds to wait for a normal request. Default 15. */
  timeout?: number;
  /** Repeats after a 429, a 5xx answer or a network problem. Default 2. */
  maxRetries?: number;
  /** First wait between retries in seconds; doubles each time. Default 2. */
  backoff?: number;
  /** Longest single wait in seconds; a longer Retry-After is thrown. Default 65. */
  maxRetryWait?: number;
  /** Use the free sandbox: fixed past days, no key needed. */
  sandbox?: boolean;
  /** Check the shape of every candle and throw a TypeError when it is wrong. */
  validate?: boolean;
  userAgent?: string;
}

/** Limits the API reported with the last answer; null when not sent. */
export interface RateLimit {
  limit: number | null; remaining: number | null; reset: number | null;
  limitDay: number | null; remainingDay: number | null; resetDay: number | null;
}
export type Broker = "quotex" | "pocketoption" | "forex";
export interface LatestPrice { symbol: string; time: number; price: number; forming: boolean; delayedMinutes: number }
export interface PayoutRow { symbol: string; broker: string; payout: number | null; active: boolean; at: number }

export interface IndicatorInfo {
  id: string; name: string; group: string; outputs: string[]; formula: string; warmup_candles: number; smoothed: boolean;
  params: Record<string, { default: number; min: number; max: number; type: "integer" | "number"; unit: string }>;
}
/** `time` plus one number per output; null means warm-up. */
export type IndicatorValue = { time: number } & Record<string, number | null>;
export interface IndicatorResponse {
  ok: true; symbol: string; tf: Timeframe; indicator: string; params: Record<string, number>; closed_candles_only: true;
  gaps: "reset" | "ignore"; calculation_version: string; warmup_candles: number; last_closed: number | null;
  gaps_in_range: number; incomplete_candles: number; values?: IndicatorValue[]; latest?: IndicatorValue | null; [key: string]: unknown;
}
export interface IndicatorOptions {
  params?: Record<string, number>; tf?: Timeframe; limit?: number; start?: TimeLike; end?: TimeLike;
  /** "reset" (default) starts again after a missing candle; "ignore" joins the candles. */
  gaps?: "reset" | "ignore"; latest?: boolean; raw?: boolean; signal?: AbortSignal;
}
export interface BatchResponse {
  ok: true; tf: Timeframe; calculation_version: string;
  symbols: Array<{ symbol: string; last_closed: number | null; gaps_in_range: number; note?: string;
    results: Array<{ id: string; params: Record<string, number>; latest?: IndicatorValue | null; values?: IndicatorValue[] }> }>;
  [key: string]: unknown;
}
/** Why a minute has no candle. */
export type GapKind = "confirmed_closed" | "feed_interruption" | "missing_expected" | "unknown";
/** One run of minutes without a candle. */
export interface GapRange { from: number; to: number; minutes: number; kind?: GapKind | (string & {}); [key: string]: unknown }
/**
 * Minute counts of a time range. Every field is optional in the type on purpose, so a new or renamed
 * field at the API never breaks a build; `definitions` in the answer explains each of them.
 */
export interface QualityWindow {
  from?: number; to?: number; minutes_total?: number;
  /** minutes with a candle */
  observed_minutes?: number;
  confirmed_closed_minutes?: number; feed_interruption_minutes?: number; missing_expected_minutes?: number; unknown_minutes?: number;
  not_carried_minutes?: number; late_candles?: number;
  raw_calendar_coverage_percent?: number | null; availability_known_percent?: number | null;
  /** null when it cannot be known */
  market_adjusted_completeness_percent?: number | null;
  /** longest run per kind, in minutes */
  longest_gap_minutes?: Record<string, number>;
  [key: string]: unknown;
}
/** Answer of `/v1/gaps`: the counts of the range plus the runs in `gaps`. */
export interface GapsResponse extends QualityWindow {
  ok: true; symbol: string; truncated?: boolean; gaps?: GapRange[]; definitions?: Record<string, string>; note?: string;
}
/** Answer of `/v1/quality`: for one symbol `last_24h` and `last_7d`, without a symbol a summary per broker. */
export interface QualityResponse {
  ok: true; symbol?: string; last_24h?: QualityWindow; last_7d?: QualityWindow; definitions?: Record<string, string>; note?: string;
  [key: string]: unknown;
}
export interface PriceEvent {
  event: "price"; seq: number; symbol: string; time: number; open: number; high: number; low: number; close: number;
  payout: number | null; status: SymbolStatus; updated?: number; server_time?: number;
  /** Updates left out because newer ones replaced them. */
  skipped: number;
}
export interface GapEvent { event: "gap"; symbol: string; from: number; to: number }
export type CandleEvent = Candle & { event: "candle"; symbol: string };
export interface InfoEvent { event: "hello" | "status" | "heartbeat" | "bye"; [key: string]: unknown }
export interface StreamManyOptions {
  broker?: Broker; backfill?: boolean; allEvents?: boolean; maxReconnects?: number | null; readTimeout?: number;
  minBackoff?: number; maxBackoff?: number; signal?: AbortSignal; query?: Record<string, string | number>;
}

export interface CandlesOptions {
  tf?: Timeframe;
  /** 1 to 5000. Default 1000. */
  limit?: number;
  start?: TimeLike;
  end?: TimeLike;
  raw?: boolean;
  signal?: AbortSignal;
}

export interface HistoryOptions {
  /** Default: now. */
  end?: TimeLike;
  tf?: Timeframe;
  /** Candles per request, 1 to 5000. Default 5000. */
  pageSize?: number;
  /** Seconds between requests. Default 1. */
  pause?: number;
  signal?: AbortSignal;
}

export interface StreamOptions {
  /** Default true. */
  reconnect?: boolean;
  /** Give up after this many reconnects in a row without an event. Default null (keep trying). */
  maxReconnects?: number | null;
  /** Seconds without any data before the connection is treated as lost. Default 40. */
  readTimeout?: number;
  /** Seconds. Default 1. */
  minBackoff?: number;
  /** Seconds. Default 30. */
  maxBackoff?: number;
  /** Ends the iterator when aborted. */
  signal?: AbortSignal;
}

export declare class OTCFeedError extends Error {}
export declare class NetworkError extends OTCFeedError {}
export declare class ApiError extends OTCFeedError {
  constructor(status: number, message: string, body?: Record<string, unknown> | null);
  /** HTTP status code. */
  status: number;
  /** The readable `error` text of the answer. */
  apiMessage: string;
  body: Record<string, unknown> | null;
  /** The fixed word of the error, for example "plan_required". */
  code: string | null;
}
/** 401 */
export declare class AuthError extends ApiError {}
/** 403 */
export declare class PlanError extends ApiError {}
/** 429 */
export declare class RateLimitError extends ApiError {
  constructor(status: number, message: string, body?: Record<string, unknown> | null, retryAfter?: number | null);
  /** Seconds from the Retry-After header, or null when the API sends none. */
  retryAfter: number | null;
}
/** 429: the daily quota is used up. Never retried by the client. */
export declare class DailyLimitError extends RateLimitError {}

export declare class OTCFeed {
  constructor(options?: ClientOptions | string);
  apiKey: string | null;
  baseUrl: string;
  timeout: number;
  maxRetries: number;
  backoff: number;
  maxRetryWait: number;
  sandbox: boolean;
  rateLimit: RateLimit;
  latestPrice(symbol: string): Promise<LatestPrice | null>;
  payouts(broker?: Broker): Promise<PayoutRow[]>;
  indicators(): Promise<IndicatorInfo[]>;
  indicator(symbol: string, id: string, options: IndicatorOptions & { raw: true }): Promise<IndicatorResponse>;
  indicator(symbol: string, id: string, options: IndicatorOptions & { latest: true }): Promise<IndicatorValue | null>;
  indicator(symbol: string, id: string, options?: IndicatorOptions): Promise<IndicatorValue[]>;
  indicatorBatch(symbols: Iterable<string>, indicators: Iterable<string | { id: string; params?: Record<string, number> }>, options?: { tf?: Timeframe; limit?: number; gaps?: "reset" | "ignore"; signal?: AbortSignal }): Promise<BatchResponse>;
  quality(symbol?: string): Promise<QualityResponse>;
  gaps(symbol: string, options?: { start?: TimeLike; end?: TimeLike; kind?: GapKind }): Promise<GapsResponse>;
  coverage(options?: { symbol?: string; broker?: Broker }): Promise<Array<{ symbol: string; broker: string; first_candle: number; last_candle: number; candles_1m: number; days_span: number }>>;
  freshness(options?: { symbols?: string | Iterable<string>; broker?: Broker }): Promise<Array<{ symbol: string; status: SymbolStatus; updated: number | null; age_seconds: number | null }>>;
  status(): Promise<Record<string, unknown>>;
  marketHours(symbol?: string): Promise<Record<string, unknown>>;
  datasets(symbols: string | Iterable<string>, options?: { tf?: Timeframe; start?: TimeLike; end?: TimeLike }): Promise<Record<string, unknown>>;
  download(symbol: string, month: string, options?: { tf?: Timeframe; format?: "csv" | "json" | "jsonl"; signal?: AbortSignal }): Promise<Uint8Array>;
  streamMany(symbols: string | Iterable<string>, options: StreamManyOptions & { allEvents: true }): AsyncGenerator<PriceEvent | GapEvent | CandleEvent | InfoEvent, void, undefined>;
  streamMany(symbols: string | Iterable<string>, options?: StreamManyOptions): AsyncGenerator<PriceEvent | GapEvent | CandleEvent, void, undefined>;
  symbols(): Promise<SymbolsResponse>;
  candles(symbol: string, options: CandlesOptions & { raw: true }): Promise<CandlesResponse>;
  candles(symbol: string, options?: CandlesOptions): Promise<Candle[]>;
  iterHistory(symbol: string, start: TimeLike, options?: HistoryOptions): AsyncGenerator<Candle, void, undefined>;
  stream(symbol: string, options?: StreamOptions): AsyncGenerator<StreamEvent, void, undefined>;
  overview(): Promise<OverviewResponse>;
  health(): Promise<HealthResponse>;
}

export declare function findMissing(
  candles: ReadonlyArray<{ time: number }>,
  options?: { tf?: Timeframe; start?: TimeLike; end?: TimeLike },
): number[];

/** Throws a TypeError when a candle does not have the documented shape. */
export declare function assertCandle(candle: unknown): Candle;

export default OTCFeed;

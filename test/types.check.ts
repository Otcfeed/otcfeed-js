// Type check only (never run): npx tsc --noEmit --strict --target es2022 --module nodenext --moduleResolution nodenext test/types.check.ts
import OTCFeedDefault, { ApiError, AuthError, DailyLimitError, OTCFeed, VERSION, findMissing } from "../index.js";
import type { Candle, GapsResponse, QualityResponse, SymbolInfo, Timeframe } from "../index.js";

const client: OTCFeed = new OTCFeedDefault({ apiKey: "otcf_your_key", timeout: 10, maxRetries: 1, sandbox: false });
const tf: Timeframe = "5m";

export async function check(): Promise<void> {
  const candles: Candle[] = await client.candles("EURUSD_otc", { tf, limit: 3 });
  const close: number = candles[0].close;
  const first: SymbolInfo = (await client.symbols()).symbols[0];
  const lag: number | null = (await client.health()).lag_seconds;
  for await (const c of client.iterHistory("fx.EURUSD", 0, { tf })) { const t: number = c.time; void t; }
  for await (const tick of client.stream("po.EURUSD_otc", { signal: new AbortController().signal })) { const p: number = tick.close; void p; }
  const missing: number[] = findMissing(candles, { tf });

  // quality answers: only the frame is fixed, the counts are read by name
  const gaps: GapsResponse = await client.gaps("EURUSD_otc");
  const runs = gaps.gaps ?? [];
  const minutes: number = runs.length ? runs[0].minutes : 0;
  const kind: string | undefined = runs[0]?.kind;
  const anything: unknown = gaps["a_field_added_later"];
  const closed = await client.gaps("EURUSD_otc", { kind: "confirmed_closed" });
  const quality: QualityResponse = await client.quality("EURUSD_otc");
  const day: number | undefined = quality.last_24h?.observed_minutes;
  const adjusted: number | null | undefined = quality.last_7d?.market_adjusted_completeness_percent ?? closed.raw_calendar_coverage_percent;
  void adjusted;

  for await (const e of client.streamMany(["EURUSD_otc"], { backfill: true })) { if (e.event === "price") { const s: string = e.symbol; void s; } }
  try { await client.overview(); } catch (e) {
    if (e instanceof DailyLimitError) { const r: number | null = e.retryAfter; void r; }
    else if (e instanceof AuthError || e instanceof ApiError) { const s: number = e.status; const code: string | null = e.code; void s; void code; }
  }
  void [close, first, lag, missing, minutes, kind, anything, day, VERSION];
}

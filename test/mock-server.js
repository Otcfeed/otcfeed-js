// A small local stand-in for the OTCFeed API, used only by the tests.
import http from "node:http";

export const GOOD_KEY = "otcf_test_paid";
export const FREE_KEY = "otcf_test_free";
export const LIMITED_KEY = "otcf_test_limited";

const STEPS = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };
export const DATA_START = 1_800_000_000;
export const DATA_END = DATA_START + 12_000 * 60;
export const GAP = [100, 101, 102].map((i) => DATA_START + i * 60);   // three missing minutes

const SYMBOLS = [
  { symbol: "EURUSD_otc", name: "EUR/USD (OTC)", market: "otc", broker: "quotex", broker_name: "Quotex", first: DATA_START,
    last: DATA_END - 60, bars_1m: 11997, live: true, updated: DATA_END - 2.5, status: "LIVE", payout: { value: 87, active: true, at: DATA_END - 30 } },
  { symbol: "po.EURUSD_otc", name: "EUR/USD (OTC)", market: "otc", broker: "pocketoption", broker_name: "Pocket Option", first: DATA_START,
    last: DATA_END - 7200, bars_1m: 9000, live: false, updated: DATA_END - 7200, status: "STALE", payout: { value: 92, active: true, at: DATA_END - 40 } },
  { symbol: "fx.EURUSD", name: "EUR/USD", market: "forex", broker: "forex", broker_name: "Forex", first: DATA_START,
    last: DATA_END - 90000, bars_1m: 5000, live: false, updated: null, status: "CLOSED", payout: null },
];

function candle(t) {
  const base = 1 + (t % 86400) / 1e6;
  const r = (x) => Math.round(x * 1e6) / 1e6;
  return { time: t, open: r(base), high: r(base + 0.0003), low: r(base - 0.0002), close: r(base + 0.0001), complete: true };
}

export function tick(t, close, payout = 92) {
  return "data: " + JSON.stringify({ time: t, open: 1.07, high: 1.08, low: 1.06, close, payout, crowd: null, at: t + 5.5 }) + "\n\n";
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

export async function startMock() {
  const state = { requests: [], flakyLeft: 0, busyLeft: 0, streamScript: [], streamConnections: 0 };
  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
  const fail = (res, status, message, headers) => json(res, status, { ok: false, error: message }, headers);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const q = Object.fromEntries(url.searchParams);
    state.requests.push({ path: url.pathname, query: q, headers: req.headers });
    const auth = req.headers.authorization || "";
    const key = auth.startsWith("Bearer ") ? auth.slice(7) : null;

    if (url.pathname === "/v1/health") {
      return json(res, 200, { ok: true, newest: DATA_END - 60, live_at: DATA_END - 1.5, lag_seconds: 1,
        brokers: { quotex: { lag_seconds: 1, live_at: DATA_END - 1.5 } } });
    }
    if (url.pathname === "/v1/slow") { await wait(1500); return json(res, 200, { ok: true }); }
    if (key === null && url.pathname === "/v1/candles") {   // what the API answers without a key: 200, no candles
      return json(res, 200, { ok: true, symbol: q.symbol, tf: q.tf || "1m", tier: "preview", payout: null, login_required: true, delayed_minutes: 15, candles: [] });
    }
    if (![GOOD_KEY, FREE_KEY, LIMITED_KEY].includes(key)) return fail(res, 401, "Invalid API key");
    if (key === LIMITED_KEY) return fail(res, 429, "Rate limit exceeded for this key", { "Retry-After": "7" });
    if (state.flakyLeft > 0) { state.flakyLeft--; return fail(res, 429, "Rate limit exceeded for this key"); }
    if (state.busyLeft > 0) { state.busyLeft--; return fail(res, 503, "Temporarily unavailable"); }

    if (url.pathname === "/v1/symbols") return json(res, 200, { ok: true, checked: DATA_END, symbols: SYMBOLS });
    if (url.pathname === "/v1/overview") {
      return json(res, 200, { ok: true, symbols: [{ symbol: "EURUSD_otc", name: "EUR/USD (OTC)", broker: "quotex", market: "otc",
        price: 1.06968, change_1h: 0.015, payout: 87 }] });
    }
    if (url.pathname === "/v1/candles") {
      const tf = q.tf || "1m";
      if (!SYMBOLS.some((s) => s.symbol === q.symbol)) return fail(res, 400, "Unknown symbol format; see /v1/symbols");
      if (!STEPS[tf]) return fail(res, 400, "tf must be one of " + Object.keys(STEPS).join(", "));
      const step = STEPS[tf];
      const limit = Number(q.limit ?? 1000);
      const end = Math.min(Number(q.to ?? DATA_END), DATA_END);
      let start = q.from !== undefined ? Number(q.from) : end - step * limit;
      start = Math.max(start - (start % step), DATA_START);
      const rows = [];
      for (let t = start; t < end; t += step) if (!(tf === "1m" && GAP.includes(t))) rows.push(candle(t));
      return json(res, 200, { ok: true, symbol: q.symbol, tf, payout: { value: 87, active: true, at: DATA_END }, candles: rows.slice(-limit) });
    }
    if (url.pathname === "/v1/stream") {
      if (key === FREE_KEY) return fail(res, 403, "The live stream needs a paid plan.");
      state.streamConnections++;
      const script = state.streamScript.shift() ?? { status: 404 };
      if ((script.status ?? 200) !== 200) return fail(res, script.status, script.error ?? "error", script.headers);
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.flushHeaders();
      for (const chunk of script.chunks) {
        if (res.destroyed) break;
        if (typeof chunk === "number") await wait(chunk * 1000); else res.write(chunk);
      }
      return res.end();
    }
    return fail(res, 404, "Not found");
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    reset() { Object.assign(state, { flakyLeft: 0, busyLeft: 0, streamScript: [], streamConnections: 0 }); state.requests.length = 0; },
    close() { server.closeAllConnections?.(); return new Promise((ok) => server.close(ok)); },
  };
}

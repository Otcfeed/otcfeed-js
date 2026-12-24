// Tests. They talk only to the local mock server in mock-server.js.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import OTCFeedDefault, { ApiError, AuthError, NetworkError, OTCFeed, PlanError, RateLimitError, TIMEFRAMES, findMissing } from "../index.js";
import { DATA_END, DATA_START, FREE_KEY, GAP, GOOD_KEY, LIMITED_KEY, startMock, tick } from "./mock-server.js";

let mock;
before(async () => { mock = await startMock(); });
after(async () => { await mock.close(); });
beforeEach(() => mock.reset());

const client = (apiKey = GOOD_KEY, extra = {}) => new OTCFeed({ apiKey, baseUrl: mock.url, backoff: 0.01, ...extra });
const collect = async (iterable) => { const out = []; for await (const x of iterable) out.push(x); return out; };

describe("requests", () => {
  it("candles without a key is an AuthError", async () => {
    const saved = process.env.OTCFEED_API_KEY; delete process.env.OTCFEED_API_KEY;
    try {
      await assert.rejects(new OTCFeed({ baseUrl: mock.url }).candles("EURUSD_otc"), (e) => e instanceof AuthError && e.status === 401 && e.body.login_required === true);
      assert.equal(mock.state.requests.length, 1);   // not retried
    } finally { if (saved !== undefined) process.env.OTCFEED_API_KEY = saved; }
  });

  it("exports", () => {
    assert.equal(OTCFeedDefault, OTCFeed);
    assert.equal(TIMEFRAMES["4h"], 14400);
  });

  it("health needs no key", async () => {
    const saved = process.env.OTCFEED_API_KEY; delete process.env.OTCFEED_API_KEY;
    try {
      const c = new OTCFeed({ baseUrl: mock.url });
      assert.equal(c.apiKey, null);
      assert.equal((await c.health()).lag_seconds, 1);
      assert.equal(mock.state.requests.at(-1).headers.authorization, undefined);
    } finally { if (saved !== undefined) process.env.OTCFEED_API_KEY = saved; }
  });

  it("reads the key from OTCFEED_API_KEY", async () => {
    const saved = process.env.OTCFEED_API_KEY; process.env.OTCFEED_API_KEY = GOOD_KEY;
    try {
      const c = new OTCFeed({ baseUrl: mock.url });
      assert.equal((await c.symbols()).symbols.length, 3);
      assert.equal(mock.state.requests.at(-1).headers.authorization, "Bearer " + GOOD_KEY);
    } finally { if (saved === undefined) delete process.env.OTCFEED_API_KEY; else process.env.OTCFEED_API_KEY = saved; }
  });

  it("symbols and overview shapes", async () => {
    const data = await client().symbols();
    assert.equal(data.checked, DATA_END);
    assert.equal(data.symbols[0].status, "LIVE");
    assert.equal(data.symbols[0].payout.value, 87);
    assert.equal((await client().overview()).symbols[0].price, 1.06968);
  });

  it("candles sends the right parameters", async () => {
    const rows = await client().candles("EURUSD_otc", { tf: "5m", limit: 3 });
    assert.equal(rows.length, 3);
    assert.equal(rows[1].time - rows[0].time, 300);
    const { path, query } = mock.state.requests.at(-1);
    assert.equal(path, "/v1/candles");
    assert.deepEqual(query, { symbol: "EURUSD_otc", tf: "5m", limit: "3" });
  });

  it("candles accepts Date, start/end and raw", async () => {
    const data = await client().candles("po.EURUSD_otc", { limit: 10, start: new Date(DATA_START * 1000), end: DATA_START + 600, raw: true });
    assert.equal(data.candles.length, 10);
    assert.equal(data.payout.value, 87);
    const { query } = mock.state.requests.at(-1);
    assert.deepEqual([query.from, query.to], [String(DATA_START), String(DATA_START + 600)]);
  });

  it("rejects bad arguments locally", async () => {
    await assert.rejects(client().candles("EURUSD_otc", { tf: "2m" }), TypeError);
    await assert.rejects(client().candles("EURUSD_otc", { limit: 5001 }), RangeError);
    assert.equal(mock.state.requests.length, 0);
  });

  it("400 is ApiError", async () => {
    await assert.rejects(client().candles("NOPE"), (e) => e instanceof ApiError && !(e instanceof AuthError)
      && e.status === 400 && e.apiMessage.includes("Unknown symbol"));
  });

  it("401 is AuthError and is not retried", async () => {
    await assert.rejects(client("otcf_wrong").symbols(), (e) => e instanceof AuthError && e.status === 401
      && e.body.error === "Invalid API key");
    assert.equal(mock.state.requests.length, 1);
  });

  it("429 carries Retry-After when the API sends it", async () => {
    await assert.rejects(client(LIMITED_KEY, { maxRetries: 0 }).symbols(), (e) => e instanceof RateLimitError && e.retryAfter === 7);
    mock.state.flakyLeft = 1;
    await assert.rejects(client(GOOD_KEY, { maxRetries: 0 }).symbols(), (e) => e instanceof RateLimitError && e.retryAfter === null);
  });

  it("429 and 503 are retried, then given up", async () => {
    mock.state.flakyLeft = 2;
    assert.equal((await client().symbols()).ok, true);
    assert.equal(mock.state.requests.length, 3);
    mock.state.busyLeft = 1;
    assert.equal((await client().overview()).ok, true);
    mock.reset(); mock.state.flakyLeft = 5;
    await assert.rejects(client(GOOD_KEY, { maxRetries: 1 }).symbols(), RateLimitError);
    assert.equal(mock.state.requests.length, 2);
  });

  it("timeout and refused connection are NetworkError", async () => {
    const slow = new OTCFeed({ apiKey: GOOD_KEY, baseUrl: mock.url + "/v1/slow?x=", timeout: 0.3, maxRetries: 0 });
    await assert.rejects(slow.health(), NetworkError);
    const dead = new OTCFeed({ apiKey: GOOD_KEY, baseUrl: "http://127.0.0.1:9", timeout: 1, maxRetries: 0 });
    await assert.rejects(dead.health(), NetworkError);
  });
});

describe("history", () => {
  it("iterHistory pages through a long range in order", async () => {
    const start = DATA_START, end = DATA_START + 11_000 * 60;
    const rows = await collect(client().iterHistory("EURUSD_otc", start, { end, pause: 0 }));
    const calls = mock.state.requests.filter((r) => r.path === "/v1/candles");
    assert.equal(calls.length, 3);
    assert.equal(rows.length, 11_000 - GAP.length);
    const times = rows.map((r) => r.time);
    assert.deepEqual(times, [...new Set(times)].sort((a, b) => a - b));
    assert.deepEqual([times[0], times.at(-1)], [start, end - 60]);
    assert.equal(calls[1].query.from, String(start + 5000 * 60));
  });

  it("iterHistory with small pages has no duplicates", async () => {
    const rows = await collect(client().iterHistory("EURUSD_otc", DATA_START + 30, { end: DATA_START + 3600, tf: "5m", pageSize: 5, pause: 0 }));
    assert.deepEqual(rows.map((r) => r.time), Array.from({ length: 12 }, (_, i) => DATA_START + i * 300));
  });

  it("findMissing", async () => {
    const rows = await client().candles("EURUSD_otc", { limit: 200, start: DATA_START, end: DATA_START + 200 * 60 });
    assert.deepEqual(findMissing(rows), GAP);
    assert.deepEqual(findMissing([]), []);
    assert.deepEqual(findMissing(rows.slice(0, 5), { start: DATA_START - 120, end: DATA_START + 300 }), [DATA_START - 120, DATA_START - 60]);
  });
});

describe("stream", () => {
  it("yields events, skips keep-alives and reconnects", async () => {
    const t = DATA_END;
    mock.state.streamScript = [
      { chunks: ["retry: 2000\n\n", ": keep-alive\n\n", tick(t, 1.071), 0.05, tick(t, 1.072)] },
      { chunks: ["retry: 2000\n\n", tick(t + 60, 1.073)] },
      { chunks: [] },
    ];
    const events = await collect(client().stream("po.EURUSD_otc", { minBackoff: 0.01, maxReconnects: 1 }));
    assert.deepEqual(events.map((e) => e.close), [1.071, 1.072, 1.073]);
    assert.equal(events.at(-1).time, t + 60);
    assert.equal(events[0].payout, 92);
    assert.equal(mock.state.streamConnections, 3);
    const call = mock.state.requests.find((r) => r.path === "/v1/stream");
    assert.deepEqual(call.query, { symbol: "po.EURUSD_otc" });
    assert.equal(call.headers.accept, "text/event-stream");
  });

  it("handles an event split across chunks", async () => {
    const whole = tick(DATA_END, 1.5);
    mock.state.streamScript = [{ chunks: [whole.slice(0, 20), 0.05, whole.slice(20)] }];
    const events = await collect(client().stream("EURUSD_otc", { reconnect: false }));
    assert.deepEqual(events.map((e) => e.close), [1.5]);
  });

  it("backs off after 429 and 503, then continues", async () => {
    mock.state.streamScript = [{ status: 429, error: "Too many open live streams from this address" }, { status: 503 }, { chunks: [tick(DATA_END, 1.2), 5] }];
    for await (const e of client().stream("EURUSD_otc", { minBackoff: 0.01, maxBackoff: 0.05 })) {
      assert.equal(e.close, 1.2);
      break;
    }
    assert.equal(mock.state.streamConnections, 3);
  });

  it("gives up after maxReconnects", async () => {
    mock.state.streamScript = [{ status: 429 }, { status: 429 }, { status: 429 }];
    await assert.rejects(collect(client().stream("EURUSD_otc", { minBackoff: 0.01, maxReconnects: 2 })), RateLimitError);
    assert.equal(mock.state.streamConnections, 3);
  });

  it("free key gets PlanError at once, wrong key AuthError", async () => {
    await assert.rejects(collect(client(FREE_KEY).stream("EURUSD_otc")), (e) => e instanceof PlanError && e.status === 403);
    await assert.rejects(collect(client("otcf_wrong").stream("EURUSD_otc")), AuthError);
  });

  it("a silent connection times out and reconnects", async () => {
    mock.state.streamScript = [{ chunks: [1.0] }, { chunks: [tick(DATA_END, 1.3)] }];
    for await (const e of client().stream("EURUSD_otc", { readTimeout: 0.2, minBackoff: 0.01 })) {
      assert.equal(e.close, 1.3);
      break;
    }
    assert.equal(mock.state.streamConnections, 2);
  });

  it("an AbortSignal ends the iterator", async () => {
    mock.state.streamScript = [{ chunks: [tick(DATA_END, 1.4), 5] }];
    const controller = new AbortController();
    const events = [];
    for await (const e of client().stream("EURUSD_otc", { signal: controller.signal })) { events.push(e); controller.abort(); }
    assert.equal(events.length, 1);
  });
});

// Live market data from the public Stellar DEX (mainnet Horizon, keyless, read-only).
// Prices are in each pair's own quote asset: XLM/USDC in USDC, USDC/EURC in EURC, AQUA/XLM in XLM.

const HORIZON = "https://horizon.stellar.org";

type Asset = "native" | { code: string; issuer: string };

const XLM: Asset = "native";
// Issuers confirmed against the issuers' own stellar.toml (circle.com, aqua.network).
const USDC: Asset = { code: "USDC", issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" };
const EURC: Asset = { code: "EURC", issuer: "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2" };
const AQUA: Asset = { code: "AQUA", issuer: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA" };

/** Base and counter asset of each market id in mock-data.ts. */
const PAIRS: Record<string, { base: Asset; counter: Asset }> = {
  "XLM-USDC": { base: XLM, counter: USDC },
  "USDC-EURC": { base: USDC, counter: EURC },
  "AQUA-XLM": { base: AQUA, counter: XLM },
};

export type ChartTimeframe = "1H" | "1D" | "1W" | "1M";

/** One chart bucket: start time in ms since epoch, closing price and traded volume, both in the quote asset. */
export type PricePoint = { time: number; price: number; volume?: number };

/** Rolling 24-hour summary of one market, prices and volume in its quote asset. */
export type MarketTicker = {
  price: number;
  change24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  updatedAt: number;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const TIMEFRAME_MS: Record<ChartTimeframe, number> = { "1H": HOUR, "1D": DAY, "1W": 7 * DAY, "1M": 30 * DAY };

// Horizon accepts only 1m, 5m, 15m, 1h, 1d and 1w buckets.
const RESOLUTION: Record<ChartTimeframe, number> = { "1H": MINUTE, "1D": 15 * MINUTE, "1W": HOUR, "1M": HOUR };

type Bucket = {
  timestamp: string;
  counter_volume: string;
  high: string;
  low: string;
  open: string;
  close: string;
};

type BucketPage = { _embedded?: { records?: Bucket[] } };

// Horizon returns at most 200 buckets per request.
const PAGE_LIMIT = 200;

export function hasLiveData(marketId: string): boolean {
  return marketId in PAIRS;
}

function assetParams(prefix: "base" | "counter", asset: Asset): string {
  if (asset === "native") return `${prefix}_asset_type=native`;
  const type = asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12";
  return `${prefix}_asset_type=${type}&${prefix}_asset_code=${asset.code}&${prefix}_asset_issuer=${asset.issuer}`;
}

/** Every trade bucket in [start, end], oldest first. Buckets with no trades are absent. */
async function fetchBuckets(marketId: string, resolution: number, start: number, end: number, signal?: AbortSignal): Promise<Bucket[]> {
  const pair = PAIRS[marketId];
  if (!pair) throw new Error(`No Stellar pair is configured for ${marketId}`);
  const query = `${HORIZON}/trade_aggregations?${assetParams("base", pair.base)}&${assetParams("counter", pair.counter)}`;
  // Split the range into windows of at most one page each and load them together: a month of hourly
  // buckets is four windows, which would otherwise be four round trips one after another.
  const windowMs = PAGE_LIMIT * resolution;
  const windows: [number, number][] = [];
  for (let from = start; from < end; from += windowMs) windows.push([from, Math.min(end, from + windowMs)]);
  const pages = await Promise.all(
    windows.map(async ([from, to]) => {
      const url = `${query}&resolution=${resolution}&start_time=${from}&end_time=${to}&order=asc&limit=${PAGE_LIMIT}`;
      const response = await fetch(url, { headers: { accept: "application/json" }, signal });
      if (!response.ok) throw new Error(`${marketId} history request failed with ${response.status}`);
      return ((await response.json()) as BucketPage)._embedded?.records ?? [];
    }),
  );
  // Neighbouring windows can both return the bucket on their shared edge: keep one per timestamp.
  const byTime = new Map(pages.flat().map((bucket) => [bucket.timestamp, bucket]));
  return [...byTime.values()]
    .filter((bucket) => Number(bucket.close) > 0 && Number.isFinite(Number(bucket.timestamp)))
    .sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
}

/** Price history of one market for one chart range, oldest first, in its quote asset. */
export async function fetchPairHistory(marketId: string, timeframe: ChartTimeframe, signal?: AbortSignal): Promise<PricePoint[]> {
  const end = Date.now();
  const buckets = await fetchBuckets(marketId, RESOLUTION[timeframe], end - TIMEFRAME_MS[timeframe], end, signal);
  const points = buckets.map((bucket) => ({
    time: Number(bucket.timestamp),
    price: Number(bucket.close),
    volume: Number(bucket.counter_volume),
  }));
  if (points.length < 2) throw new Error(`${marketId} had too few trades for ${timeframe}`);
  return points;
}

/** Last price and 24-hour change, high, low and volume of one market, from 15-minute buckets. */
export async function fetchPairTicker(marketId: string, signal?: AbortSignal): Promise<MarketTicker> {
  const end = Date.now();
  const buckets = await fetchBuckets(marketId, 15 * MINUTE, end - DAY, end, signal);
  if (buckets.length === 0) throw new Error(`${marketId} had no trades in 24 hours`);
  const first = Number(buckets[0].open);
  const price = Number(buckets[buckets.length - 1].close);
  return {
    price,
    change24h: ((price - first) / first) * 100,
    high24h: Math.max(...buckets.map((bucket) => Number(bucket.high))),
    low24h: Math.min(...buckets.map((bucket) => Number(bucket.low))),
    volume24h: buckets.reduce((sum, bucket) => sum + Number(bucket.counter_volume), 0),
    updatedAt: end,
  };
}

/** One price level of the order book: amount in the base asset, total = running sum from the spread outward. */
export type LiveBookLevel = { price: number; amount: number; total: number };

/** Best asks (lowest first) and bids (highest first) of one market on the Stellar DEX. */
export type LiveBook = { asks: LiveBookLevel[]; bids: LiveBookLevel[]; updatedAt: number };

/** live: stream open; reconnecting: stream dropped, browser is retrying; polling: no stream, fetching on a timer. */
export type BookFeedStatus = "connecting" | "live" | "reconnecting" | "polling";

type RawLevel = { price: string; amount: string };
type RawBook = { asks?: RawLevel[]; bids?: RawLevel[] };

// Horizon prices carry 7 decimals: merge levels into the precision the page shows, so one row is one price.
const bookPrecision = (price: number) => (price < 0.01 ? 6 : 4);

function toLevels(raw: RawLevel[], side: "ask" | "bid", depth: number): LiveBookLevel[] {
  const merged = new Map<string, { price: number; amount: number }>();
  for (const level of raw) {
    const price = Number(level.price);
    // Asks sell the base asset, so their amount is in base. Bids sell the counter asset: divide by price.
    const amount = side === "ask" ? Number(level.amount) : Number(level.amount) / price;
    if (!(price > 0) || !Number.isFinite(amount)) continue;
    const key = price.toFixed(bookPrecision(price));
    const current = merged.get(key);
    if (current) current.amount += amount;
    else merged.set(key, { price: Number(key), amount });
  }
  let total = 0;
  return [...merged.values()].slice(0, depth).map((level) => {
    total += level.amount;
    return { ...level, total };
  });
}

function parseBook(raw: RawBook, depth: number): LiveBook {
  return {
    asks: toLevels(raw.asks ?? [], "ask", depth),
    bids: toLevels(raw.bids ?? [], "bid", depth),
    updatedAt: Date.now(),
  };
}

const BOOK_POLL_MS = 5_000;

/**
 * Follows one market's order book on the Stellar DEX: Horizon streams a snapshot on connect and another on
 * every change. If the stream cannot be opened the feed falls back to polling. Returns the unsubscribe.
 * Liquidity pools (AMMs) are not part of Horizon's order book, so thin pairs look thinner here than they trade.
 */
export function subscribeOrderBook(
  marketId: string,
  onBook: (book: LiveBook) => void,
  onStatus: (status: BookFeedStatus) => void,
  depth = 12,
): () => void {
  const pair = PAIRS[marketId];
  if (!pair) throw new Error(`No Stellar pair is configured for ${marketId}`);
  const params = `${assetParams("base", pair.base)}&${assetParams("counter", pair.counter)}`
    .replaceAll("base_", "selling_")
    .replaceAll("counter_", "buying_");
  // Ask for more than shown: levels merge once rounded to the displayed precision.
  const url = `${HORIZON}/order_book?${params}&limit=${Math.min(200, depth * 4)}`;

  let closed = false;
  let source: EventSource | undefined;
  let poll: number | undefined;
  const controller = new AbortController();

  const startPolling = () => {
    if (closed || poll !== undefined) return;
    source?.close();
    onStatus("polling");
    const load = () =>
      fetch(url, { headers: { accept: "application/json" }, signal: controller.signal })
        .then((response) => {
          if (!response.ok) throw new Error(`${marketId} order book request failed with ${response.status}`);
          return response.json() as Promise<RawBook>;
        })
        .then((raw) => !closed && onBook(parseBook(raw, depth)))
        .catch((error: unknown) => {
          if (!closed) console.warn(error);
        });
    void load();
    poll = window.setInterval(load, BOOK_POLL_MS);
  };

  onStatus("connecting");
  if (typeof EventSource === "undefined") {
    startPolling();
  } else {
    source = new EventSource(url);
    let failures = 0;
    source.onopen = () => {
      failures = 0;
      onStatus("live");
    };
    source.onmessage = (event: MessageEvent<string>) => {
      // Horizon greets with "hello" and signs off with "byebye" before it recycles the connection.
      if (!event.data.startsWith("{")) return;
      try {
        onBook(parseBook(JSON.parse(event.data) as RawBook, depth));
        onStatus("live");
      } catch (error) {
        console.warn(error);
      }
    };
    source.onerror = () => {
      if (closed) return;
      failures += 1;
      // The browser reconnects by itself; give up on streaming only if it keeps failing or gives up first.
      if (failures >= 3 || source?.readyState === EventSource.CLOSED) startPolling();
      else onStatus("reconnecting");
    };
  }

  return () => {
    closed = true;
    source?.close();
    controller.abort();
    if (poll !== undefined) window.clearInterval(poll);
  };
}

/** One trade on the Stellar DEX: price in the quote asset, amount in the base asset. */
export type LiveTrade = {
  id: string;
  time: number;
  price: number;
  amount: number;
  /** sell: the base asset was sold into the market (red); buy: it was bought (green). */
  side: "buy" | "sell";
  /** Matched against an AMM liquidity pool rather than an order book offer. */
  pool: boolean;
};

type RawTrade = {
  id: string;
  paging_token: string;
  ledger_close_time: string;
  trade_type?: string;
  base_amount: string;
  base_is_seller: boolean;
  price: { n: string | number; d: string | number };
};

type TradePage = { _embedded?: { records?: RawTrade[] } };

/** Trade paging tokens are "<operation id>-<index>": compare them as numbers, not strings. */
function laterToken(a: string, b: string): string {
  if (a === "now") return b;
  const [aOp, aIndex] = a.split("-");
  const [bOp, bIndex] = b.split("-");
  const aBig = BigInt(aOp);
  const bBig = BigInt(bOp);
  if (aBig !== bBig) return aBig > bBig ? a : b;
  return Number(aIndex) >= Number(bIndex) ? a : b;
}

function toTrade(raw: RawTrade): LiveTrade | undefined {
  const price = Number(raw.price.n) / Number(raw.price.d);
  const amount = Number(raw.base_amount);
  const time = Date.parse(raw.ledger_close_time);
  if (!(price > 0) || !(amount > 0) || !Number.isFinite(time)) return undefined;
  return { id: raw.id, time, price, amount, side: raw.base_is_seller ? "sell" : "buy", pool: raw.trade_type === "liquidity_pool" };
}

const TRADE_POLL_MS = 5_000;

/**
 * Follows one market's trades on the Stellar DEX, order book and liquidity pools alike. Loads the latest
 * `count` trades, then streams every new one from right after them (polling if the stream cannot be kept open).
 * onTrades receives the newest trades first, already capped at `count`. Returns the unsubscribe.
 */
export function subscribeTrades(
  marketId: string,
  onTrades: (trades: LiveTrade[]) => void,
  onStatus: (status: BookFeedStatus) => void,
  count = 12,
): () => void {
  const pair = PAIRS[marketId];
  if (!pair) throw new Error(`No Stellar pair is configured for ${marketId}`);
  const base = `${HORIZON}/trades?${assetParams("base", pair.base)}&${assetParams("counter", pair.counter)}`;

  let closed = false;
  let source: EventSource | undefined;
  let poll: number | undefined;
  let cursor = "now";
  let trades: LiveTrade[] = [];
  const controller = new AbortController();

  const add = (raw: RawTrade[]) => {
    if (raw.length === 0) return;
    cursor = raw.reduce((latest, trade) => laterToken(latest, trade.paging_token), cursor);
    const known = new Set(trades.map((trade) => trade.id));
    const fresh = raw.map(toTrade).filter((trade): trade is LiveTrade => trade !== undefined && !known.has(trade.id));
    if (fresh.length === 0) return;
    trades = [...fresh, ...trades].sort((a, b) => b.time - a.time || (b.id > a.id ? 1 : -1)).slice(0, count);
    if (!closed) onTrades(trades);
  };

  const fetchPage = async (url: string) => {
    const response = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
    if (!response.ok) throw new Error(`${marketId} trades request failed with ${response.status}`);
    return ((await response.json()) as TradePage)._embedded?.records ?? [];
  };

  const startPolling = () => {
    if (closed || poll !== undefined) return;
    source?.close();
    onStatus("polling");
    // Until a first page has loaded there is no cursor to continue from: load the latest trades instead.
    const load = () =>
      fetchPage(cursor === "now" ? `${base}&order=desc&limit=${count}` : `${base}&order=asc&limit=200&cursor=${cursor}`)
        .then(add)
        .catch((error: unknown) => {
          if (!closed) console.warn(error);
        });
    void load();
    poll = window.setInterval(load, TRADE_POLL_MS);
  };

  const startStream = () => {
    if (closed) return;
    if (typeof EventSource === "undefined") return startPolling();
    // The browser resends the last event id on reconnect, so Horizon resumes without gaps.
    source = new EventSource(`${base}&order=asc&cursor=${cursor}`);
    let failures = 0;
    source.onopen = () => {
      failures = 0;
      onStatus("live");
    };
    source.onmessage = (event: MessageEvent<string>) => {
      if (!event.data.startsWith("{")) return;
      try {
        add([JSON.parse(event.data) as RawTrade]);
      } catch (error) {
        console.warn(error);
      }
    };
    source.onerror = () => {
      if (closed) return;
      failures += 1;
      if (failures >= 3 || source?.readyState === EventSource.CLOSED) startPolling();
      else onStatus("reconnecting");
    };
  };

  onStatus("connecting");
  fetchPage(`${base}&order=desc&limit=${count}`)
    .then((records) => {
      if (closed) return;
      if (records.length === 0) onTrades([]);
      add(records);
      startStream();
    })
    .catch((error: unknown) => {
      if (closed) return;
      console.warn(error);
      startPolling();
    });

  return () => {
    closed = true;
    source?.close();
    controller.abort();
    if (poll !== undefined) window.clearInterval(poll);
  };
}

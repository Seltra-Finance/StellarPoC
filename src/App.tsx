import {
  BarChart3,
  Check,
  ChevronDown,
  CircleHelp,
  Clock3,
  ExternalLink,
  LogOut,
  Menu,
  Radio,
  ShieldCheck,
  Sparkles,
  WalletCards,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  fills,
  initialOrders,
  makeBook,
  markets,
  type BookLevel,
  type DemoOrder,
  type Market,
} from "./mock-data";
import {
  fetchPairHistory,
  fetchPairTicker,
  hasLiveData,
  subscribeOrderBook,
  subscribeTrades,
  TIMEFRAME_MS,
  type BookFeedStatus,
  type ChartTimeframe,
  type LiveBook,
  type LiveTrade,
  type MarketTicker,
  type PricePoint,
} from "./live-price";
import {
  connectWallet,
  disconnectWallet,
  initializeWalletKit,
  walletErrorMessage,
  watchWalletAddress,
} from "./wallet";
import { TokenPairIcons } from "./token-icon";

const CHART_WIDTH = 760;
const CHART_HEIGHT = 270;
const CHART_PADDING = 18;

function shortAddress(address: string): string {
  return `${address.slice(0, 5)}…${address.slice(-5)}`;
}

function formatPrice(value: number): string {
  return value < 0.01 ? value.toFixed(6) : value.toFixed(4);
}

type ChartPoint = { x: number; y: number };

/**
 * Chart (viewBox) coordinates of each price: x by its time within [start, end], so hours without trades
 * leave a gap in time rather than squeezing the line, and y scaled to fill the height.
 */
function chartCoordinates(prices: number[], times: number[], start: number, end: number, offset = 0): ChartPoint[] {
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const spread = max - min || 1;
  const width = CHART_WIDTH - CHART_PADDING * 2;
  const height = CHART_HEIGHT - CHART_PADDING * 2;
  const span = end - start || 1;

  return prices.map((price, index) => ({
    x: CHART_PADDING + Math.min(1, Math.max(0, (times[index] - start) / span)) * width,
    y: CHART_HEIGHT - CHART_PADDING - ((price - min) / spread) * height + offset,
  }));
}

function linePath(points: ChartPoint[]): string {
  return points.map(({ x, y }, index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}

const tooltipTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});

const compactNumber = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 });

function formatVolume(value: number, asset: string): string {
  return `${value >= 10_000 ? compactNumber.format(value) : value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${asset}`;
}

function areaPath(points: ChartPoint[]): string {
  const bottom = CHART_HEIGHT - CHART_PADDING;
  return `${linePath(points)} L${points[points.length - 1].x.toFixed(1)},${bottom} L${points[0].x.toFixed(1)},${bottom} Z`;
}

function SeltraMark() {
  return (
    <div className="brand-mark" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  );
}

function NetworkBadge() {
  return (
    <div className="network-badge" title="The wallet connector is locked to Stellar testnet">
      <span className="network-orbit" aria-hidden="true">
        <span />
      </span>
      <span>Stellar Testnet</span>
    </div>
  );
}

type WalletButtonProps = {
  address?: string;
  connecting: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
};

function WalletButton({ address, connecting, onConnect, onDisconnect }: WalletButtonProps) {
  if (!address) {
    return (
      <button className="wallet-button" type="button" onClick={onConnect} disabled={connecting}>
        <WalletCards size={17} />
        <span>{connecting ? "Opening wallets…" : "Connect wallet"}</span>
      </button>
    );
  }

  return (
    <div className="connected-wallet">
      <span className="wallet-dot" />
      <span>{shortAddress(address)}</span>
      <button type="button" onClick={onDisconnect} aria-label="Disconnect wallet" title="Disconnect">
        <LogOut size={15} />
      </button>
    </div>
  );
}

function MarketPicker({ market, items, onSelect }: { market: Market; items: Market[]; onSelect: (market: Market) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  return (
    <div className="market-picker" ref={root}>
      <button type="button" className="market-picker-trigger" onClick={() => setOpen((value) => !value)}>
        <TokenPairIcons base={market.base} quote={market.quote} />
        <div>
          <strong>{market.base}/{market.quote}</strong>
          <span>Spot market</span>
        </div>
        <ChevronDown size={17} className={open ? "rotate" : ""} />
      </button>

      {open && (
        <div className="market-menu">
          <div className="market-menu-label">Markets</div>
          {items.map((item) => (
            <button
              type="button"
              key={item.id}
              className={item.id === market.id ? "selected" : ""}
              onClick={() => {
                onSelect(item);
                setOpen(false);
              }}
            >
              <span className="market-symbols">{item.base}/{item.quote}</span>
              <span className="market-menu-price">{formatPrice(item.price)}</span>
              <span className={item.change >= 0 ? "positive" : "negative"}>
                {item.change >= 0 ? "+" : ""}{item.change.toFixed(2)}%
              </span>
              {item.id === market.id && <Check size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const TIMEFRAMES: ChartTimeframe[] = ["1H", "1D", "1W", "1M"];

const TIMEFRAME_AXIS: Record<ChartTimeframe, string[]> = {
  "1H": ["-60m", "-45m", "-30m", "-15m", "Now"],
  "1D": ["-24h", "-18h", "-12h", "-6h", "Now"],
  "1W": ["-7d", "-5d", "-3d", "-1d", "Now"],
  "1M": ["-30d", "-22d", "-15d", "-7d", "Now"],
};

// Swing size per range for the generated reference series, as a share of the price.
const TIMEFRAME_SHAPE: Record<ChartTimeframe, { points: number; swing: number }> = {
  "1H": { points: 36, swing: 0.006 },
  "1D": { points: 27, swing: 0.03 },
  "1W": { points: 42, swing: 0.08 },
  "1M": { points: 45, swing: 0.16 },
};

function seededRandom(seed: string): () => number {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822507);
    state = Math.imul(state ^ (state >>> 13), 3266489909);
    state ^= state >>> 16;
    return (state >>> 0) / 4294967296;
  };
}

/** Reference series for markets without a history feed: a seeded walk that ends on the current price, spaced evenly up to now. */
function referenceSeries(market: Market, timeframe: ChartTimeframe, now: number): PricePoint[] {
  let prices: number[];
  if (timeframe === "1D") {
    const last = market.chart[market.chart.length - 1];
    prices = market.chart.map((point) => (point / last) * market.price);
  } else {
    const { points, swing } = TIMEFRAME_SHAPE[timeframe];
    const random = seededRandom(`${market.id}:${timeframe}`);
    const steps: number[] = [0];
    for (let index = 1; index < points; index += 1) {
      steps.push(steps[index - 1] + (random() - 0.5) * 2 * (swing / Math.sqrt(points)));
    }
    const end = steps[steps.length - 1];
    prices = steps.map((step) => market.price * (1 + step - end));
  }
  const span = TIMEFRAME_MS[timeframe];
  return prices.map((price, index) => ({
    time: now - span + (index / Math.max(prices.length - 1, 1)) * span,
    price,
  }));
}

type ChartHover = { index: number; left: number; top: number; flip: boolean };

type LoadedHistory = { points: PricePoint[]; fetchedAt: number };

const REFRESH_MS = 60_000;

function PriceChart({ market }: { market: Market }) {
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("1D");
  // Keyed by "<market id>:<timeframe>"; null marks a range the feed could not supply.
  const [history, setHistory] = useState<Record<string, LoadedHistory | null>>({});
  const [hover, setHover] = useState<ChartHover | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const live = hasLiveData(market.id);
  const key = `${market.id}:${timeframe}`;

  // Load the shown range, then reload it every minute so the line keeps up with new trades.
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    const load = () => {
      void fetchPairHistory(market.id, timeframe, controller.signal)
        .then((points) => setHistory((current) => ({ ...current, [key]: { points, fetchedAt: Date.now() } })))
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          console.warn(error);
          // Keep a line already drawn; only a range never loaded falls back to the reference series.
          setHistory((current) => (current[key] ? current : { ...current, [key]: null }));
        });
    };
    const cached = history[key];
    if (!cached || Date.now() - cached.fetchedAt > REFRESH_MS) load();
    const interval = window.setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
    // history is read only to skip a fresh cache entry; reacting to it would reload in a loop.
  }, [key, live, market.id, timeframe]);

  const loaded = live ? history[key] : undefined;
  const { samples, start, end } = useMemo(() => {
    if (loaded) {
      return { samples: loaded.points, start: loaded.fetchedAt - TIMEFRAME_MS[timeframe], end: loaded.fetchedAt };
    }
    const now = Date.now();
    return { samples: referenceSeries(market, timeframe, now), start: now - TIMEFRAME_MS[timeframe], end: now };
  }, [loaded, market, timeframe]);
  const series = useMemo(() => samples.map((sample) => sample.price), [samples]);
  const times = useMemo(() => samples.map((sample) => sample.time), [samples]);
  const coordinates = useMemo(() => chartCoordinates(series, times, start, end), [series, times, start, end]);
  // 1D shows the market's 24h change, the same figure as the market strip above the chart.
  const change = timeframe === "1D"
    ? market.change
    : ((series[series.length - 1] - series[0]) / series[0]) * 100;

  // A new range, market or reload redraws the line, so an old hover position no longer points at anything.
  useEffect(() => setHover(null), [key, loaded]);

  function trackPointer(event: ReactPointerEvent<SVGSVGElement>) {
    const svg = svgRef.current;
    const wrap = wrapRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !wrap || !matrix) return;
    // Map the pointer into viewBox units, so the letterboxing of the scaled SVG does not matter.
    const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    // Points are ordered by time, hence by x: the nearest one is next to the first point right of the cursor.
    let right = coordinates.findIndex((point) => point.x >= cursor.x);
    if (right === -1) right = coordinates.length - 1;
    const left = Math.max(0, right - 1);
    const index = Math.abs(coordinates[left].x - cursor.x) <= Math.abs(coordinates[right].x - cursor.x) ? left : right;
    const { x, y } = coordinates[index];
    const anchor = new DOMPoint(x, y).matrixTransform(matrix);
    const box = wrap.getBoundingClientRect();
    const offset = anchor.x - box.left;
    setHover({ index, left: offset, top: anchor.y - box.top, flip: offset > box.width / 2 });
  }

  const hovered = hover ? samples[hover.index] : undefined;
  const hoverPoint = hover ? coordinates[hover.index] : undefined;

  const path = linePath(coordinates);
  const secondary = linePath(chartCoordinates(series.map((point, index) => point * (1 + Math.sin(index * 0.9) * 0.0018)), times, start, end, 2));
  const tertiary = linePath(chartCoordinates(series.map((point, index) => point * (1 - Math.cos(index * 0.72) * 0.0014)), times, start, end, -1));
  const lastPoint = coordinates[coordinates.length - 1];

  return (
    <section className="panel chart-panel">
      <div className="panel-header chart-heading">
        <div>
          <div className="eyebrow"><BarChart3 size={13} /> Aggregated price</div>
          <div className="chart-price-row">
            <strong>{formatPrice(market.price)}</strong>
            <span>{market.quote}</span>
            <span className={change >= 0 ? "change-pill positive-bg" : "change-pill negative-bg"}>
              {change >= 0 ? "+" : ""}{change.toFixed(2)}% <small>{timeframe}</small>
            </span>
          </div>
        </div>
        <div className="timeframes" aria-label="Chart timeframe">
          {TIMEFRAMES.map((item) => (
            <button
              type="button"
              key={item}
              className={item === timeframe ? "active" : ""}
              aria-pressed={item === timeframe}
              onClick={() => setTimeframe(item)}
            >
              {item}
            </button>
          ))}
        </div>
      </div>

      <div className="venue-legend">
        <span><i className="venue-dot stellar-dex" />Stellar DEX <b>{formatPrice(market.price)}</b></span>
        <span><i className="venue-dot soroswap" />Soroswap <b>{formatPrice(market.price * 0.9994)}</b></span>
        <span><i className="venue-dot aqua" />Aqua AMM <b>{formatPrice(market.price * 1.0007)}</b></span>
      </div>

      <div className="chart-wrap" ref={wrapRef}>
        <svg
          ref={svgRef}
          className="price-chart"
          onPointerMove={trackPointer}
          onPointerDown={trackPointer}
          onPointerLeave={() => setHover(null)}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} role="img" aria-label={`${market.base} to ${market.quote} price chart`}>
          <defs>
            <linearGradient id="chart-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#a691ff" stopOpacity="0.24" />
              <stop offset="100%" stopColor="#a691ff" stopOpacity="0" />
            </linearGradient>
            <filter id="line-glow" x="-10%" y="-20%" width="120%" height="140%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
          </defs>
          {[58, 112, 166, 220].map((y) => <line key={y} x1="18" x2="742" y1={y} y2={y} className="chart-grid" />)}
          <path d={areaPath(coordinates)} fill="url(#chart-fill)" />
          <path d={secondary} className="chart-line chart-secondary" />
          <path d={tertiary} className="chart-line chart-tertiary" />
          <path d={path} className="chart-line chart-primary" filter="url(#line-glow)" />
          <circle cx={lastPoint.x} cy={lastPoint.y} r="4.5" className="chart-end" />
          {hoverPoint && (
            <g className="chart-hover" aria-hidden="true">
              <line x1={hoverPoint.x} x2={hoverPoint.x} y1={CHART_PADDING / 2} y2={CHART_HEIGHT - CHART_PADDING} className="chart-crosshair" />
              <circle cx={hoverPoint.x} cy={hoverPoint.y} r="4.5" className="chart-hover-dot" />
            </g>
          )}
          {/* Transparent hit area so the whole plot, not only the line, picks up the pointer. */}
          <rect x="0" y="0" width={CHART_WIDTH} height={CHART_HEIGHT} fill="transparent" />
        </svg>
        {hover && hovered && (
          <div
            className={`chart-tooltip ${hover.flip ? "flip" : ""}`}
            style={{ left: hover.left, top: hover.top }}
            role="status"
          >
            <time dateTime={new Date(hovered.time).toISOString()}>{tooltipTime.format(hovered.time)}</time>
            <div><span>Price</span><b>{formatPrice(hovered.price)} {market.quote}</b></div>
            {hovered.volume !== undefined && <div><span>Vol</span><b>{formatVolume(hovered.volume, market.quote)}</b></div>}
          </div>
        )}
        <div className="chart-axis">
          {TIMEFRAME_AXIS[timeframe].map((label) => <span key={label}>{label}</span>)}
        </div>
        <div className={`price-source ${loaded ? "live" : ""}`}>
          <Radio size={12} />
          {loaded ? "Live · Stellar DEX" : live && loaded === undefined ? "Loading Stellar DEX…" : "Reference snapshot"}
        </div>
      </div>
    </section>
  );
}

type DisplayBookLevel = BookLevel & {
  key: string;
  user?: boolean;
  protected?: boolean;
  /** A demo order priced through the other side of the book: on a real exchange it would fill at once. */
  crossing?: boolean;
};

const BOOK_ROWS = 6;
/** How long a live market waits for its first snapshot before showing simulated liquidity instead. */
const BOOK_FALLBACK_MS = 10_000;

function orderAmount(order: DemoOrder): number {
  return Number(order.amount.split(" ")[0].replaceAll(",", ""));
}

function formatAmount(value: number): string {
  if (value > 0 && value < 1) return value.toLocaleString(undefined, { maximumSignificantDigits: 3 });
  return value.toLocaleString(undefined, { maximumFractionDigits: value >= 1000 ? 0 : 2 });
}

/** Running totals from the spread outward. */
function withTotals(levels: { price: number; amount: number }[]): BookLevel[] {
  let total = 0;
  return levels.map((level) => {
    total += level.amount;
    return { price: level.price, amount: level.amount, total };
  });
}

type Flash = { direction: "up" | "down"; count: number };

/** Which way a value last moved, with a counter that restarts the flash animation on every change. */
function useChangeFlash(value: number): Flash | undefined {
  const previous = useRef(value);
  const [flash, setFlash] = useState<Flash>();
  useEffect(() => {
    const before = previous.current;
    previous.current = value;
    if (value === before) return;
    setFlash((current) => ({ direction: value > before ? "up" : "down", count: (current?.count ?? 0) + 1 }));
  }, [value]);
  return flash;
}

function BookRow({ level, width }: { level: DisplayBookLevel; width: number }) {
  const flash = useChangeFlash(level.amount);
  const tag = level.user ? `Your${level.crossing ? " · fills" : level.protected ? " · TP/SL" : ""}` : undefined;
  return (
    <div className={`book-row${level.user ? " user-order" : ""}${level.crossing ? " crossing" : ""}`}>
      <i style={{ width: `${Math.max(2, Math.min(100, width))}%` }} />
      {flash && <b key={flash.count} className={`book-flash ${flash.direction}`} />}
      <span>{tag && <em>{tag}</em>}{formatPrice(level.price)}</span>
      <span>{formatAmount(level.amount)}</span>
      <span>{formatAmount(level.total)}</span>
    </div>
  );
}

function BookPlaceholder() {
  return (
    <>
      {Array.from({ length: BOOK_ROWS }, (_, index) => (
        <div className="book-row placeholder" key={index}><span /><span /><span /></div>
      ))}
    </>
  );
}

const FEED_LABEL: Record<BookFeedStatus, string> = {
  connecting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  polling: "Live · 5s",
};

function OrderBook({ market, orders }: { market: Market; orders: DemoOrder[] }) {
  const live = hasLiveData(market.id);
  const [feed, setFeed] = useState<{ marketId: string; book: LiveBook }>();
  const [status, setStatus] = useState<BookFeedStatus>("connecting");
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    setFallback(false);
    if (!live) return;
    return subscribeOrderBook(market.id, (book) => setFeed({ marketId: market.id, book }), setStatus);
  }, [market.id, live]);

  const liveBook = feed?.marketId === market.id ? feed.book : undefined;

  useEffect(() => {
    if (!live || liveBook) return;
    const timer = window.setTimeout(() => setFallback(true), BOOK_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [market.id, live, liveBook]);

  const simulated = !liveBook && (!live || fallback);

  const view = useMemo(() => {
    let source: { asks: BookLevel[]; bids: BookLevel[] } | undefined = liveBook;
    if (!source && simulated) {
      const mock = makeBook(market);
      // The mock lists asks farthest first; the book below works nearest first on both sides.
      source = { asks: withTotals([...mock.asks].reverse()), bids: withTotals(mock.bids) };
    }
    if (!source) return undefined;

    const bestAsk = source.asks[0]?.price;
    const bestBid = source.bids[0]?.price;
    const pair = `${market.base}/${market.quote}`;
    const activeOrders = orders.filter((order) => order.pair === pair && order.status !== "Filled");
    const userLevels = activeOrders
      .map((order) => {
        const price = Number(order.price);
        const amount = orderAmount(order);
        const crossing =
          order.side === "Buy" ? bestAsk !== undefined && price >= bestAsk : bestBid !== undefined && price <= bestBid;
        return {
          side: order.side,
          level: {
            key: order.id,
            price,
            amount,
            total: amount,
            user: true,
            protected: Boolean(order.takeProfit || order.stopLoss),
            crossing,
          } satisfies DisplayBookLevel,
        };
      })
      .filter(({ level }) => Number.isFinite(level.price) && Number.isFinite(level.amount));

    const userAsks = userLevels.filter((entry) => entry.side === "Sell").map((entry) => entry.level);
    const userBids = userLevels.filter((entry) => entry.side === "Buy").map((entry) => entry.level);
    const marketAsks = source.asks
      .slice(0, Math.max(3, BOOK_ROWS - userAsks.length))
      .map((level) => ({ ...level, key: `ask-${formatPrice(level.price)}` }));
    const marketBids = source.bids
      .slice(0, Math.max(3, BOOK_ROWS - userBids.length))
      .map((level) => ({ ...level, key: `bid-${formatPrice(level.price)}` }));

    // Each side scales its own depth bars: on thin pairs one side can be a thousand times the other.
    const askMax = Math.max(marketAsks.at(-1)?.total ?? 0, ...userAsks.map((level) => level.amount), 1e-12);
    const bidMax = Math.max(marketBids.at(-1)?.total ?? 0, ...userBids.map((level) => level.amount), 1e-12);
    const mid = bestAsk !== undefined && bestBid !== undefined ? (bestAsk + bestBid) / 2 : market.price;
    const spread = bestAsk !== undefined && bestBid !== undefined ? bestAsk - bestBid : undefined;

    return {
      asks: [...marketAsks, ...userAsks].sort((a, b) => b.price - a.price),
      bids: [...marketBids, ...userBids].sort((a, b) => b.price - a.price),
      askMax,
      bidMax,
      mid,
      spread,
      userCount: activeOrders.length,
    };
  }, [liveBook, simulated, market, orders]);

  const mid = view?.mid ?? market.price;
  const midFlash = useChangeFlash(mid);
  const feedState = simulated ? "simulated" : status;
  const feedLabel = simulated ? "Simulated" : FEED_LABEL[status];

  return (
    <section className="panel book-panel">
      <div className="panel-header">
        <div>
          <h2>Order book</h2>
          <span className="panel-subtitle">
            {simulated ? "Simulated liquidity" : "Stellar DEX offers"}
            {view && view.userCount > 0 ? ` · ${view.userCount} yours` : ""}
          </span>
        </div>
        <span className={`feed-pill ${feedState}`} title={simulated ? "No live order book for this market" : "Streaming from Stellar Horizon"}>
          <i />{feedLabel}
        </span>
      </div>
      <div className="book-columns"><span>Price ({market.quote})</span><span>Amount ({market.base})</span><span>Sum ({market.base})</span></div>
      <div className="book-levels asks">
        {view ? view.asks.map((level) => <BookRow key={level.key} level={level} width={(level.total / view.askMax) * 100} />) : <BookPlaceholder />}
      </div>
      <div className="spread-row">
        <strong className={midFlash ? `mid-flash ${midFlash.direction}` : ""} key={midFlash?.count ?? 0}>{formatPrice(mid)}</strong>
        <span>{view?.spread !== undefined ? `Spread ${Number(view.spread.toPrecision(2))} ${market.quote}` : `Mid ${market.quote}`}</span>
        <small>{view?.spread !== undefined ? `${((view.spread / mid) * 100).toFixed(2)}% spread` : "—"}</small>
      </div>
      <div className="book-levels bids">
        {view ? view.bids.map((level) => <BookRow key={level.key} level={level} width={(level.total / view.bidMax) * 100} />) : <BookPlaceholder />}
      </div>
    </section>
  );
}

type OrderTicketProps = {
  market: Market;
  onPlace: (order: DemoOrder) => void;
};

function OrderTicket({ market, onPlace }: OrderTicketProps) {
  const [side, setSide] = useState<"Buy" | "Sell">("Buy");
  const [orderType, setOrderType] = useState<"Limit" | "Grid">("Limit");
  const [amount, setAmount] = useState("250");
  const [price, setPrice] = useState(formatPrice(market.price * 0.99));
  const [placement, setPlacement] = useState<"idle" | "placed">("idle");
  const [takeProfitEnabled, setTakeProfitEnabled] = useState(false);
  const [stopLossEnabled, setStopLossEnabled] = useState(false);
  const [takeProfit, setTakeProfit] = useState(formatPrice(market.price * 1.04));
  const [stopLoss, setStopLoss] = useState(formatPrice(market.price * 0.975));

  useEffect(() => {
    setPrice(formatPrice(market.price * 0.99));
    setAmount(market.base === "AQUA" ? "2500" : market.base === "XLM" ? "25" : "50");
    setTakeProfit(formatPrice(market.price * (side === "Buy" ? 1.04 : 0.96)));
    setStopLoss(formatPrice(market.price * (side === "Buy" ? 0.975 : 1.025)));
    setPlacement("idle");
  }, [market, side]);

  const chooseSide = (nextSide: "Buy" | "Sell") => {
    setSide(nextSide);
    setTakeProfit(formatPrice(market.price * (nextSide === "Buy" ? 1.04 : 0.96)));
    setStopLoss(formatPrice(market.price * (nextSide === "Buy" ? 0.975 : 1.025)));
  };

  const total = (Number(amount || 0) * Number(price || 0)).toLocaleString(undefined, {
    maximumFractionDigits: 4,
  });

  const submit = () => {
    onPlace({
      id: `ST-${Math.floor(1100 + Math.random() * 800)}`,
      pair: `${market.base}/${market.quote}`,
      side,
      price,
      amount: `${Number(amount || 0).toLocaleString()} ${market.base}`,
      status: "Placed",
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      takeProfit: takeProfitEnabled ? takeProfit : undefined,
      stopLoss: stopLossEnabled ? stopLoss : undefined,
    });
    setPlacement("placed");
    window.setTimeout(() => setPlacement("idle"), 2200);
  };

  return (
    <section className="panel ticket-panel">
      <div className="ticket-tabs">
        <button type="button" className={orderType === "Limit" ? "active" : ""} onClick={() => setOrderType("Limit")}>Limit</button>
        <button type="button" className={orderType === "Grid" ? "active" : ""} onClick={() => setOrderType("Grid")}>Grid</button>
      </div>
      <div className="side-toggle">
        <button type="button" className={side === "Buy" ? "active buy" : ""} onClick={() => chooseSide("Buy")}>Buy</button>
        <button type="button" className={side === "Sell" ? "active sell" : ""} onClick={() => chooseSide("Sell")}>Sell</button>
      </div>

      <div className="demo-balance">
        <span>Balance</span>
        <strong>{side === "Buy" ? `${market.quoteBalance} ${market.quote}` : `${market.baseBalance} ${market.base}`}</strong>
      </div>

      <label className="order-field">
        <span>Amount</span>
        <div><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /><b>{market.base}</b></div>
      </label>
      <label className="order-field">
        <span>Limit price</span>
        <div><input inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} /><b>{market.quote}</b></div>
      </label>

      {orderType === "Grid" && (
        <div className="grid-preview-fields">
          <div><span>Levels</span><strong>5</strong></div>
          <div><span>Range</span><strong>± 3.0%</strong></div>
          <div><span>Expiry</span><strong>7 days</strong></div>
        </div>
      )}

      <div className="protection-section">
        <div className="protection-heading"><span>Exit strategy</span><small>Optional</small></div>
        <div className={`protection-control ${takeProfitEnabled ? "enabled" : ""}`}>
          <button type="button" role="switch" aria-checked={takeProfitEnabled} onClick={() => setTakeProfitEnabled((value) => !value)}>
            <i />
          </button>
          <span>Take profit</span>
          <div className="protection-input"><input aria-label="Take profit price" inputMode="decimal" value={takeProfit} disabled={!takeProfitEnabled} onChange={(event) => setTakeProfit(event.target.value)} /><b>{market.quote}</b></div>
        </div>
        <div className={`protection-control ${stopLossEnabled ? "enabled" : ""}`}>
          <button type="button" role="switch" aria-checked={stopLossEnabled} onClick={() => setStopLossEnabled((value) => !value)}>
            <i />
          </button>
          <span>Stop loss</span>
          <div className="protection-input"><input aria-label="Stop loss price" inputMode="decimal" value={stopLoss} disabled={!stopLossEnabled} onChange={(event) => setStopLoss(event.target.value)} /><b>{market.quote}</b></div>
        </div>
      </div>

      <div className="order-summary">
        <span>Estimated total</span><strong>{total} {market.quote}</strong>
      </div>
      <button type="button" className={`preview-button ${side.toLowerCase()} ${placement}`} onClick={submit} disabled={!Number(amount) || !Number(price) || placement === "placed"}>
        {placement === "placed" ? <Check size={17} /> : <Zap size={17} />}
        {placement === "placed" ? "Order placed" : `Place ${orderType.toLowerCase()} order`}
      </button>
    </section>
  );
}

const TRADE_ROWS = 6;

function formatAgo(time: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The current time, ticking every second, so relative times keep counting between trades. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

type TradeFeed = { marketId: string; trades: LiveTrade[]; fresh: Set<string> };

function RecentTrades({ market }: { market: Market }) {
  const live = hasLiveData(market.id);
  const [feed, setFeed] = useState<TradeFeed>();
  const [status, setStatus] = useState<BookFeedStatus>("connecting");
  const [fallback, setFallback] = useState(false);
  const now = useNow();

  useEffect(() => {
    setFallback(false);
    if (!live) return;
    return subscribeTrades(
      market.id,
      (trades) =>
        // Only trades that arrive after the first page are new: those slide in, the first page just appears.
        setFeed((previous) => {
          const known = previous?.marketId === market.id ? new Set(previous.trades.map((trade) => trade.id)) : undefined;
          const fresh = new Set(known ? trades.filter((trade) => !known.has(trade.id)).map((trade) => trade.id) : []);
          return { marketId: market.id, trades, fresh };
        }),
      setStatus,
      TRADE_ROWS,
    );
  }, [market.id, live]);

  const liveFeed = feed?.marketId === market.id ? feed : undefined;

  useEffect(() => {
    if (!live || liveFeed) return;
    const timer = window.setTimeout(() => setFallback(true), BOOK_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [market.id, live, liveFeed]);

  const simulated = !liveFeed && (!live || fallback);
  const rows = useMemo<LiveTrade[] | undefined>(() => {
    if (liveFeed) return liveFeed.trades;
    if (!simulated) return undefined;
    // Simulated fills keep their shape from the mock list, scaled to this market's own price.
    const reference = Number(fills[0].price);
    const today = new Date().toDateString();
    return fills.map((fill, index) => ({
      id: `sim-${index}`,
      time: Date.parse(`${today} ${fill.time}`),
      price: (market.price * Number(fill.price)) / reference,
      amount: Number(fill.amount.replaceAll(",", "")),
      side: fill.side === "buy" ? "buy" : "sell",
      pool: false,
    }));
  }, [liveFeed, simulated, market.price]);

  const feedState = simulated ? "simulated" : status;

  return (
    <section className="panel trades-panel">
      <div className="panel-header">
        <div>
          <h2>Recent fills</h2>
          <span className="panel-subtitle">{simulated ? "Simulated matches" : "Stellar DEX trades · offers and AMM pools"}</span>
        </div>
        <span className={`feed-pill ${feedState}`} title={simulated ? "No live trades for this market" : "Streaming from Stellar Horizon"}>
          <i />{simulated ? "Simulated" : FEED_LABEL[status]}
        </span>
      </div>
      <div className="trade-heading"><span>Price ({market.quote})</span><span>Amount ({market.base})</span><span>Time</span></div>
      {!rows && Array.from({ length: 5 }, (_, index) => (
        <div className="trade-row placeholder" key={index}><span /><span /><span /></div>
      ))}
      {rows?.length === 0 && <div className="trade-empty">No trades on this market yet. New ones appear here as they happen.</div>}
      {rows?.map((trade) => (
        <div className={`trade-row ${trade.side}${liveFeed?.fresh.has(trade.id) ? " fresh" : ""}`} key={trade.id}>
          <span className={trade.side === "buy" ? "positive" : "negative"}>
            {formatPrice(trade.price)}
            {trade.pool && <em title="Matched against a liquidity pool">AMM</em>}
          </span>
          <span>{formatAmount(trade.amount)}</span>
          <span title={new Date(trade.time).toLocaleString()}>{simulated ? new Date(trade.time).toLocaleTimeString() : formatAgo(trade.time, now)}</span>
        </div>
      ))}
    </section>
  );
}

function OrdersPanel({ orders, onCancel }: { orders: DemoOrder[]; onCancel: (id: string) => void }) {
  return (
    <section className="panel orders-panel">
      <div className="panel-header">
        <div><h2>Orders</h2><span className="panel-subtitle">Session activity</span></div>
        <span className="order-count">{orders.filter((order) => order.status === "Open" || order.status === "Placed").length} active</span>
      </div>
      <div className="orders-table-wrap">
        <div className="orders-table orders-head"><span>Market</span><span>Side</span><span>Price</span><span>Amount</span><span>Protection</span><span>Status</span><span>Time</span><span /></div>
        {orders.map((order) => (
          <div className="orders-table" key={order.id}>
            <span className="order-market">{order.pair}</span>
            <span className={order.side === "Buy" ? "positive" : "negative"}>{order.side}</span>
            <span>{order.price}</span><span>{order.amount}</span>
            <span className="protection-summary">
              {order.takeProfit && <i className="tp">TP {order.takeProfit}</i>}
              {order.stopLoss && <i className="sl">SL {order.stopLoss}</i>}
              {!order.takeProfit && !order.stopLoss && <i>—</i>}
            </span>
            <span><i className={`status-pill ${order.status.toLowerCase()}`}>{order.status}</i></span>
            <span>{order.time}</span>
            <span>{order.status !== "Filled" && <button type="button" onClick={() => onCancel(order.id)}>Cancel</button>}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export default function App() {
  const [market, setMarket] = useState(markets[0]);
  const [tickers, setTickers] = useState<Record<string, MarketTicker>>({});
  const [address, setAddress] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState<string>();
  const [orders, setOrders] = useState(initialOrders);
  const [toast, setToast] = useState<string>();
  const [mobileMenu, setMobileMenu] = useState(false);

  // Every market with a Stellar DEX feed, its reference values replaced by the live 24-hour ticker.
  const liveMarkets = useMemo<Market[]>(
    () =>
      markets.map((item) => {
        const ticker = tickers[item.id];
        if (!ticker) return item;
        return {
          ...item,
          price: ticker.price,
          change: ticker.change24h,
          high: `${formatPrice(ticker.high24h)} ${item.quote}`,
          low: `${formatPrice(ticker.low24h)} ${item.quote}`,
          volume: formatVolume(ticker.volume24h, item.quote),
        };
      }),
    [tickers],
  );
  const displayMarket = liveMarkets.find((item) => item.id === market.id) ?? market;
  const marketLive = Boolean(tickers[market.id]);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      for (const item of markets) {
        if (!hasLiveData(item.id)) continue;
        void fetchPairTicker(item.id, controller.signal)
          .then((ticker) => setTickers((current) => ({ ...current, [item.id]: ticker })))
          .catch((error: unknown) => {
            if (!controller.signal.aborted) console.warn(error);
          });
      }
    };
    refresh();
    const interval = window.setInterval(refresh, 60_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    initializeWalletKit();
    return watchWalletAddress(setAddress);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const handleConnect = async () => {
    setConnecting(true);
    setWalletError(undefined);
    try {
      setAddress(await connectWallet());
      setToast("Wallet connected on Stellar testnet.");
    } catch (error) {
      const message = walletErrorMessage(error);
      if (!message.toLowerCase().includes("closed")) setWalletError(message);
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    await disconnectWallet();
    setAddress(undefined);
    setToast("Wallet disconnected.");
  };

  const placeOrder = (order: DemoOrder) => {
    setOrders((current) => [order, ...current]);
    setToast(`${order.side} order placed for ${order.amount}.`);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Seltra Stellar home">
          <SeltraMark />
          <span>Seltra</span>
          <i>stellar</i>
        </a>
        <nav className={mobileMenu ? "open" : ""}>
          <a className="active" href="#trade">Trade</a>
          <a href="#orders">Orders</a>
          <a className="external-nav-link" href="https://app.seltra.finance/docs" target="_blank" rel="noreferrer">
            Docs <ExternalLink size={12} />
          </a>
          <a className="external-nav-link avalanche-link" href="https://app.seltra.finance/trade/WAVAX-USDC" target="_blank" rel="noreferrer">
            Avalanche app <ExternalLink size={12} />
          </a>
        </nav>
        <div className="topbar-actions">
          <NetworkBadge />
          <WalletButton address={address} connecting={connecting} onConnect={handleConnect} onDisconnect={handleDisconnect} />
          <button className="mobile-menu-button" type="button" onClick={() => setMobileMenu((value) => !value)} aria-label="Toggle navigation">
            {mobileMenu ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </header>

      <div className="demo-banner" id="top">
        <div><Sparkles size={15} /><strong>Stellar preview</strong><span>Simulated execution environment</span></div>
        <span className="connection-boundary"><ShieldCheck size={14} />Wallet connection live</span>
      </div>

      <main>
        {walletError && <div className="error-banner"><CircleHelp size={16} /><span>{walletError}</span><button type="button" onClick={() => setWalletError(undefined)}><X size={15} /></button></div>}

        <section className="market-strip" id="trade">
          <MarketPicker market={displayMarket} items={liveMarkets} onSelect={setMarket} />
          <div className="market-stat price-stat"><span>{marketLive ? "Live price" : "Reference price"}</span><strong>{formatPrice(displayMarket.price)} {displayMarket.quote}</strong></div>
          <div className="market-stat"><span>24h change</span><strong className={displayMarket.change >= 0 ? "positive" : "negative"}>{displayMarket.change >= 0 ? "+" : ""}{displayMarket.change.toFixed(2)}%</strong></div>
          <div className="market-stat"><span>24h high</span><strong>{displayMarket.high}</strong></div>
          <div className="market-stat"><span>24h low</span><strong>{displayMarket.low}</strong></div>
          <div className="market-stat"><span>24h volume</span><strong>{displayMarket.volume}</strong></div>
        </section>

        <div className="trading-grid">
          <PriceChart market={displayMarket} />
          <OrderBook market={displayMarket} orders={orders} />
          <OrderTicket market={displayMarket} onPlace={placeOrder} />
          <RecentTrades market={displayMarket} />
        </div>

        <div id="orders"><OrdersPanel orders={orders} onCancel={(id) => setOrders((current) => current.filter((order) => order.id !== id))} /></div>

        <section className="poc-explainer" id="about">
          <div className="explainer-icon"><Zap size={23} /></div>
          <div><span className="eyebrow">POC boundary</span><h2>Stellar-native feel, zero trading side effects.</h2><p>This prototype exercises wallet discovery and account connection through Stellar Wallets Kit on testnet. Every trading surface is deterministic presentation data and remains inside this browser session.</p></div>
          <a href="https://stellarwalletskit.dev" target="_blank" rel="noreferrer">Wallet kit docs <ExternalLink size={14} /></a>
        </section>
      </main>

      <footer id="activity">
        <div><SeltraMark /><span>Seltra Stellar visual PoC</span></div>
        <span><Clock3 size={13} />Live XLM reference · simulated execution</span>
        <span>Stellar testnet wallet connection</span>
      </footer>

      {toast && <div className="toast"><Check size={16} /><span>{toast}</span><button type="button" onClick={() => setToast(undefined)}><X size={14} /></button></div>}
    </div>
  );
}

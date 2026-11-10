export type LiveXlmPrice = {
  usd: number;
  change24h: number;
  updatedAt: number;
};

type CoinGeckoResponse = {
  stellar?: {
    usd?: number;
    usd_24h_change?: number;
    last_updated_at?: number;
  };
};

const XLM_PRICE_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true";

export async function fetchLiveXlmPrice(signal?: AbortSignal): Promise<LiveXlmPrice> {
  const response = await fetch(XLM_PRICE_URL, {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal,
  });

  if (!response.ok) {
    throw new Error(`XLM price request failed with ${response.status}`);
  }

  const data = (await response.json()) as CoinGeckoResponse;
  const price = data.stellar?.usd;
  const change = data.stellar?.usd_24h_change;
  const updatedAt = data.stellar?.last_updated_at;

  if (!Number.isFinite(price) || !price || price <= 0) {
    throw new Error("XLM price response did not include a valid USD price");
  }

  return {
    usd: price,
    change24h: Number.isFinite(change) ? Number(change) : 0,
    updatedAt: Number.isFinite(updatedAt) ? Number(updatedAt) * 1000 : Date.now(),
  };
}

export type ChartTimeframe = "1H" | "1D" | "1W" | "1M";

type CoinGeckoChartResponse = { prices?: [number, number][] };

const HISTORY_DAYS: Record<ChartTimeframe, number> = { "1H": 1, "1D": 1, "1W": 7, "1M": 30 };
const HOUR_MS = 60 * 60 * 1000;

/** XLM/USD price history for one chart range, oldest first. */
export async function fetchXlmHistory(timeframe: ChartTimeframe, signal?: AbortSignal): Promise<number[]> {
  const url = `https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=usd&days=${HISTORY_DAYS[timeframe]}`;
  const response = await fetch(url, { headers: { accept: "application/json" }, signal });
  if (!response.ok) throw new Error(`XLM history request failed with ${response.status}`);

  const data = (await response.json()) as CoinGeckoChartResponse;
  let rows = (data.prices ?? []).filter(([time, price]) => Number.isFinite(time) && Number.isFinite(price) && price > 0);
  if (timeframe === "1H" && rows.length > 0) {
    const cutoff = rows[rows.length - 1][0] - HOUR_MS;
    rows = rows.filter(([time]) => time >= cutoff);
  }
  // The SVG path stays light: at most about 120 points per range.
  const stride = Math.max(1, Math.ceil(rows.length / 120));
  const points = rows.filter((_, index) => index % stride === 0 || index === rows.length - 1).map(([, price]) => price);
  if (points.length < 2) throw new Error("XLM history response had too few points");
  return points;
}

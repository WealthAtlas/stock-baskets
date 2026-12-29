// Yahoo Finance: India (RELIANCE.NS), US (AAPL), London (VOD.L), and most other exchanges
const SYMBOL = '__SYMBOL__';

exports.getPrices = async (from, to) => {
  // Up to now, whatever `to` is: Yahoo divides old prices by every later split, and this multiplies them back.
  const start = Date.parse(from) / 1000 - 86400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(SYMBOL)}`;
  const query = `?period1=${start}&period2=${Math.floor(Date.now() / 1000)}&interval=1d&events=split`;
  const answer = await fetch(url + query, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (answer.status === 404) throw new Error(`Yahoo doesn't know ${SYMBOL}`);
  if (!answer.ok) throw new Error(`Yahoo answered ${answer.status}`);
  const { meta, timestamp = [], indicators, events } = (await answer.json()).chart.result[0];

  const format = new Intl.DateTimeFormat('en-CA', { timeZone: meta.exchangeTimezoneName });
  const day = seconds => format.format(new Date(seconds * 1000)); // 2026-12-29, at the exchange
  const splits = {};
  for (const s of Object.values(events?.splits ?? {})) splits[day(s.date)] = s.numerator / s.denominator;

  const pence = meta.currency === 'GBp'; // London is quoted in pence
  const prices = {};
  timestamp.forEach((seconds, i) => {
    const close = indicators.quote[0].close?.[i];
    if (close == null) return;
    let price = pence ? close / 100 : close;
    for (const [on, ratio] of Object.entries(splits)) if (on > day(seconds)) price *= ratio;
    prices[day(seconds)] = Number(price.toPrecision(7)); // Yahoo's own precision: 2470.7, not 2470.699951
  });
  return { name: meta.longName ?? meta.shortName, currency: pence ? 'GBP' : meta.currency, prices, splits };
};


// Prices in the basket's currency, at each day's exchange rate
{
  const TO = '__CURRENCY__';
  const inOwn = exports.getPrices;
  const STRONGEST = ['GBP', 'EUR', 'USD', 'INR']; // Yahoo rounds a rate far below 1, so ask for the pair above 1

  exports.getPrices = async (from, to) => {
    const answer = await inOwn(from, to);
    const own = answer.currency;
    if (own === TO) return answer;
    if (!STRONGEST.includes(own)) throw new Error(`The prices are in ${own}, which can't be converted to ${TO}`);
    const [a, b] = [own, TO].sort((x, y) => STRONGEST.indexOf(x) - STRONGEST.indexOf(y));
    const start = Date.parse(from) / 1000 - 14 * 86400;
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${a}${b}=X?period1=${start}&period2=${Math.floor(Date.now() / 1000)}&interval=1d`;
    const got = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!got.ok) throw new Error(`Yahoo answered ${got.status} for the rate of ${a} to ${b}`);
    const { meta, timestamp = [], indicators } = (await got.json()).chart.result[0];
    const format = new Intl.DateTimeFormat('en-CA', { timeZone: meta.exchangeTimezoneName });
    const rates = [];
    timestamp.forEach((seconds, i) => {
      const rate = indicators.quote[0].close?.[i];
      if (rate) rates.push([format.format(new Date(seconds * 1000)), rate]);
    });

    const prices = {};
    for (const [day, price] of Object.entries(answer.prices)) {
      const last = rates.findLast(([on]) => on <= day); // a holiday has the rate of the day before
      // without a recent rate the price is unknown, not wrong
      if (!last || Date.parse(day) - Date.parse(last[0]) > 7 * 86400_000) continue;
      prices[day] = Number((own === a ? price * last[1] : price / last[1]).toPrecision(7));
    }
    return { ...answer, currency: TO, prices };
  };
}

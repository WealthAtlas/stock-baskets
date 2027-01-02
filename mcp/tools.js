/**
 * The tools. Each one is a call to the open page, which checks everything and works out every figure: there are no rules here. What
 * Claude does with them is in .claude/skills/.
 */
import * as z from 'zod/v4';

export const INSTRUCTIONS =
  "The user's baskets of stocks. Figures are worked out by the app: quote them, never work one out. null is unknown, never 0. Percentages are in percent. No tool places an order: a trade is recorded after the user made it at the broker.";

const market = z.enum(['GBP', 'USD', 'EUR', 'INR']);
const object = z.record(z.string(), z.unknown());
/** Of a stock in a scan. */
const OF_SCAN = [
  'symbol',
  'own',
  'name',
  'sector',
  'score',
  'scores',
  'angles',
  'why_not',
  'opinion',
  'share',
  'share_why',
];

const asset = (basket_id, symbol) => `/baskets/${basket_id}/assets/${encodeURIComponent(symbol)}`;

export function register(server, relay) {
  async function call(method, path, body) {
    const { result, error, missing } = await relay.call({ method, path, body });
    if (error === undefined) return result;
    throw new Error(
      missing === undefined
        ? error
        : `${error}. Missing: ${missing}. Nothing is saved. Ask the user whether to add it as capital, then use add_capital`
    );
  }
  async function assetOf(basket_id, symbol) {
    const b = await call('GET', `/baskets/${basket_id}`);
    return [...b.assets, ...b.others].find(a => a.symbol === symbol);
  }
  const tool = annotations => (name, description, shape, run) =>
    server.registerTool(
      name,
      { description, inputSchema: z.object(shape), annotations },
      async x => ({
        content: [{ type: 'text', text: JSON.stringify(await run(x)) }],
      })
    );
  const reads = tool({ readOnlyHint: true });
  /** Also what only runs code, such as try_script. */
  const changes = tool({ readOnlyHint: false, destructiveHint: true });

  reads(
    'list_baskets',
    `Every basket: bio, value, capital put in, cash free to invest, growth, and the growth of each of its \`indexes\` (what it is compared with; can be none) over the same time.`,
    {},
    async () => ({ baskets: await call('GET', '/baskets') })
  );

  reads(
    'get_basket',
    `One basket in full: assets held with cost, value, growth and share; \`others\` (added but not held); what each asset
contributed (\`gain\` in money, \`points\` of the basket's growth in percent; they add up to it); price problems; the changelog; the \`strategy\` and \`limits\`.
\`track\`: for the basket (symbol "") and each index, growth in 30 and 90 days and since the start, the worst fall, and \`irr\`, in % a year: an index with the same money on the same days; null in the first 180 days.
\`now\` is what to do today, worked out from today's prices: a line for each stock held or followed with
- \`verdict\`: sell (the reason is gone, with a source), trim (over a limit), look (something needs the user), more, buy, wait, hold, skip; reason, quantity and amount.
- \`case\`: Claude's last check, and the prices to act at (\`buy_at\`, \`sell_below\`, \`sell_above\`), \`review\` day, \`wrong_if\` and \`share\` of the basket. \`by\` says who set
  them, \`day\` when. They are in the basket's currency, under \`own\` in the stock's.
- \`in_basket\`: Claude on it beside the others: what it \`adds\`, which have the \`same_risk\`, what looks \`stronger\`.
\`at_risk\`: % of the basket lost if every held stock with a sell price fell to it; \`no_sell_price\` lists those without, \`past_sell_price\` those already under it: neither is in the figure.
A buy needs a check of the last 14 days (\`check_old\`): without one the verdict is look, and \`check_stock\` settles it.
\`whole\`: what Claude last said of all of them side by side, in a scan or an analysis; \`old\` after a week.`,
    { basket_id: z.number().int(), with_chart: z.boolean().default(false) },
    async ({ basket_id, with_chart }) => {
      const b = await call('GET', `/baskets/${basket_id}`);
      if (!with_chart) delete b.chart;
      for (const a of [...b.assets, ...b.others]) delete a.script;
      return b;
    }
  );

  reads(
    'get_prices',
    `Every saved daily price of an asset, the newest first, and its price script.`,
    { basket_id: z.number().int(), symbol: z.string() },
    async ({ basket_id, symbol }) => ({
      script: (await assetOf(basket_id, symbol))?.script ?? null,
      prices: await call('GET', `${asset(basket_id, symbol)}/prices`),
    })
  );

  reads(
    'get_scan',
    `How far a running scan or check is (\`job\`), the fields a filter can use, and the last scan:
- \`stocks\`: those that Claude checked, with score (0 to 100 against comparable stocks), \`opinion\`, the \`share\` of the basket that it gives each and why.
- \`others\`: the best that were not checked. \`why_not\`: how many were left out for each reason.
- \`comparison\`: what Claude says of all of them side by side. \`volatility\`: of the basket, in % a year, now and after all that is to do.
- \`ideas\`: companies that Claude named beside the searches, each with why and source; \`left_out\` says why one was not read.
- \`missing\`: figures that a market's source stopped giving, so that the scores were made without them.
What to do now is not here but in get_basket, under \`now\`. No scan: \`scan\` is null.`,
    { basket_id: z.number().int(), others: z.number().int().default(15) },
    async ({ basket_id, others }) => {
      const f = await call('GET', `/baskets/${basket_id}/find`);
      if (!f.scan) return f;
      const rows = f.scan.stocks.map(x => Object.fromEntries(OF_SCAN.map(k => [k, x[k]])));
      const rest = rows.filter(x => !x.opinion);
      const why_not = {};
      for (const x of rest) {
        const why = x.why_not.split(':')[0];
        why_not[why] = (why_not[why] ?? 0) + 1;
      }
      return {
        ...f,
        scan: {
          ...f.scan,
          stocks: rows.filter(x => x.opinion),
          others: rest.slice(0, others),
          why_not,
        },
      };
    }
  );

  changes(
    'set_strategy',
    `How the basket decides; what isn't given stays as it was. \`text\` says in plain words how valuation, quality, growth, trend and news are weighed, when to
buy, sell and trim, and how long to hold. The four numbers say how much each score counts, 0 (not) to 3 (most). \`stocks\` is how many the basket should
hold; in % of the basket: \`max_share\` the most in one stock, \`max_sector\` in one sector, \`min_cash\` the cash to keep. \`part_shares\`: the broker sells parts of a share.`,
    {
      basket_id: z.number().int(),
      why: z.string(),
      text: z.string().nullish(),
      value: z.number().int().nullish(),
      quality: z.number().int().nullish(),
      growth: z.number().int().nullish(),
      trend: z.number().int().nullish(),
      stocks: z.number().int().nullish(),
      max_share: z.number().nullish(),
      max_sector: z.number().nullish(),
      min_cash: z.number().nullish(),
      part_shares: z.boolean().nullish(),
    },
    ({ basket_id, why, ...given }) =>
      call('POST', `/baskets/${basket_id}/strategy`, {
        ...Object.fromEntries(
          Object.entries(given).filter(([, v]) => v !== undefined && v !== null)
        ),
        note: why,
      })
  );

  changes(
    'set_search',
    `Replaces the searches, which Claude otherwise makes from the bio and strategy, by one of the user's own, until \`from_bio\` is true again.
A filter is {"field": "pe", "min": 5, "max": 25}, with min, max or both; fields, units, sectors and industries are in get_scan. A stock in one of the
sectors or one of the industries passes.`,
    {
      basket_id: z.number().int(),
      from_bio: z.boolean().default(false),
      filters: z.array(object).nullish(),
      sectors: z.array(z.string()).nullish(),
      industries: z.array(z.string()).nullish(),
    },
    ({ basket_id, from_bio, filters, sectors, industries }) => {
      const own = {
        filters: filters ?? [],
        sectors: sectors ?? [],
        industries: industries ?? [],
      };
      if (from_bio && Object.values(own).some(x => x.length))
        throw new Error('Give filters, sectors and industries, or from_bio, not both');
      return call('POST', `/baskets/${basket_id}/find/rules`, {
        from_bio,
        ...(from_bio ? {} : own),
      });
    }
  );

  changes(
    'start_scan',
    `Searches the markets of the basket, checks the best and what is held on the web, and says how much of the basket each deserves and at which prices to act. Its picks
are followed in the basket. It runs in the app for some minutes: see \`job\` in get_scan, then read \`now\` in get_basket.`,
    { basket_id: z.number().int() },
    ({ basket_id }) => call('POST', `/baskets/${basket_id}/find/scan`)
  );

  changes(
    'analyze_basket',
    `Has the app's Claude check all that is held and followed with today's news and prices, and compare them. It searches for no new stocks and adds or takes out
none. It takes some minutes: see \`job\` in get_scan, then read \`now\` and \`whole\` in get_basket.`,
    { basket_id: z.number().int() },
    ({ basket_id }) => call('POST', `/baskets/${basket_id}/analyze`)
  );

  changes(
    'check_stock',
    `Has the app's Claude look at one stock of the basket again, with today's news and price. It takes a minute or two: see \`job\` in get_scan.`,
    { basket_id: z.number().int(), symbol: z.string() },
    ({ basket_id, symbol }) => call('POST', `${asset(basket_id, symbol)}/check`)
  );

  changes(
    'set_case',
    `Sets what the user decided for one stock, in the basket's currency: all of it, so give also what stays. The app's Claude leaves it alone from then on, until
\`let_claude\`.`,
    {
      basket_id: z.number().int(),
      symbol: z.string(),
      buy_at: z.number().nullish(),
      sell_below: z.number().nullish(),
      sell_above: z.number().nullish(),
      review: z.string().nullish(),
      wrong_if: z.string().default(''),
      share: z.number().nullish(),
      let_claude: z.boolean().default(false),
    },
    ({ basket_id, symbol, let_claude, ...x }) =>
      call('POST', `${asset(basket_id, symbol)}/case`, {
        claude: let_claude,
        buy_at: x.buy_at ?? null,
        sell_below: x.sell_below ?? null,
        sell_above: x.sell_above ?? null,
        review: x.review ?? null,
        wrong_if: x.wrong_if,
        share: x.share ?? null,
      })
  );

  changes(
    'add_pick',
    `Adds a stock of the last scan to the basket with its price script, by the scan's symbol. It buys nothing.`,
    { basket_id: z.number().int(), symbol: z.string() },
    ({ basket_id, symbol }) =>
      call('POST', `/baskets/${basket_id}/find/add/${encodeURIComponent(symbol)}`)
  );

  reads(
    'find_stock',
    `Stocks of the markets that a basket buys in, by a part of the name or symbol: the symbol to use everywhere else for this basket. One from
another market than the home one of its currency ends with it: ASME.DE, VOD.US, VOD.L.`,
    { basket_id: z.number().int(), name: z.string() },
    async ({ basket_id, name }) => {
      const b = await call('GET', `/baskets/${basket_id}`);
      const query = new URLSearchParams({
        currency: b.currency,
        markets: b.markets.join(','),
        q: name,
      });
      return { stocks: await call('GET', `/stocks?${query}`) };
    }
  );

  reads(
    'get_figures',
    `Price, valuation, debt, profitability, growth and the next results date of one stock, by its symbol in a basket of
this currency. The figures are in the currency of the stock's own market, which the answer names.`,
    { currency: z.string(), symbol: z.string() },
    ({ currency, symbol }) => call('GET', `/figures?${new URLSearchParams({ currency, symbol })}`)
  );

  changes(
    'create_basket',
    `The bio says in plain words what the basket is after, how long to hold and what to avoid. The currency (INR, USD or GBP) can't be changed
later. \`markets\` is where it buys: GBP is London, USD the US, EUR Germany, INR India; prices are converted to the basket's currency. \`indexes\` is
what it is compared with, up to 5: indexes (^GSPC), stocks or funds (VWRP.L, AAPL.US), [] for none. Left out, both are what the currency starts with.`,
    {
      name: z.string(),
      currency: z.string(),
      bio: z.string(),
      markets: z.array(market).nullish(),
      indexes: z.array(z.string()).nullish(),
    },
    ({ name, currency, bio, markets, indexes }) =>
      call('POST', '/baskets', {
        name,
        currency,
        bio,
        markets: markets ?? [],
        indexes: indexes ?? null,
      })
  );

  changes(
    'edit_basket',
    `Replaces name and bio, and markets and indexes when given (see create_basket): \`indexes\` is the whole new list, [] for none. The earlier bio stays in the changelog, with why it changed. A new
one counts from the basket's first day.`,
    {
      basket_id: z.number().int(),
      name: z.string(),
      bio: z.string(),
      why: z.string(),
      markets: z.array(market).nullish(),
      indexes: z.array(z.string()).nullish(),
    },
    ({ basket_id, name, bio, why, markets, indexes }) =>
      call('POST', `/baskets/${basket_id}`, {
        name,
        bio,
        note: why,
        markets: markets ?? [],
        indexes: indexes ?? null,
      })
  );

  reads(
    'price_scripts',
    `Price scripts to start from, with this exchange symbol filled in. A script is JavaScript that sets
\`exports.getPrices = async (from, to) => ({ prices: {'2026-12-29': 12.5}, splits: {'2026-06-01': 2}, currency, name })\`, prices as traded that
day and in the basket's currency, or \`exports.getValue = async () => 12.5\` for today's price only.`,
    { currency: z.string(), symbol: z.string() },
    async ({ currency, symbol }) => ({
      scripts: await call('GET', `/templates?${new URLSearchParams({ currency, symbol })}`),
    })
  );

  changes(
    'try_script',
    `Runs a price script for the last 10 days and saves nothing.`,
    { currency: z.string(), script: z.string() },
    ({ currency, script }) => call('POST', '/scripts/try', { currency, script })
  );

  changes(
    'add_asset',
    `Adds a stock without buying it, by its symbol from find_stock, and fetches its prices from Yahoo. Give a script only when Yahoo's prices are
not right; an empty one means that the prices are uploaded. A buy adds its stock by itself.`,
    {
      basket_id: z.number().int(),
      symbol: z.string(),
      name: z.string().default(''),
      script: z.string().nullish(),
    },
    ({ basket_id, symbol, name, script }) =>
      call('POST', `/baskets/${basket_id}/assets`, {
        symbol,
        name,
        script: script ?? null,
      })
  );

  changes(
    'edit_asset',
    `Changes only the given ones of: name, script.`,
    { basket_id: z.number().int(), symbol: z.string(), changes: object },
    async ({ basket_id, symbol, changes }) => {
      const unknown = Object.keys(changes).filter(k => k !== 'name' && k !== 'script');
      if (unknown.length)
        throw new Error(`Can't change ${unknown.sort().join(', ')}. There are: name, script`);
      const now = await assetOf(basket_id, symbol);
      if (!now) throw new Error(`${symbol} is not in this basket`);
      return call('POST', asset(basket_id, symbol), {
        name: now.name,
        script: now.script,
        ...changes,
      });
    }
  );

  changes(
    'remove_asset',
    `Only one that was never bought.`,
    { basket_id: z.number().int(), symbol: z.string() },
    ({ basket_id, symbol }) => call('DELETE', asset(basket_id, symbol))
  );

  changes(
    'upload_prices',
    `Saves prices from the user, a line per day: \`2026-12-29, 1234.50\`. They win over the script's. A day with no price after the comma is
taken out. Only prices that the user gave or a source showed, never an estimate.`,
    { basket_id: z.number().int(), symbol: z.string(), lines: z.string() },
    ({ basket_id, symbol, lines }) =>
      call('POST', `${asset(basket_id, symbol)}/prices`, { text: lines })
  );

  changes(
    'fetch_prices_again',
    `Replaces every price that the script ever gave, for when the script was wrong. Uploaded prices stay.`,
    { basket_id: z.number().int(), symbol: z.string() },
    ({ basket_id, symbol }) => call('POST', `${asset(basket_id, symbol)}/fetch-again`)
  );

  changes(
    'record_trade',
    `Records a trade that the user has already made at the broker. \`why\` is what a later review checks the asset against. Money is in the basket's currency:
give price and fees, or for a stock from another market the \`total\` that the broker charged or paid, fees and exchange included. A buy is paid from the basket's cash. When that is not enough it is refused
with the missing amount; \`add_capital\` adds that much capital too, only after the user agreed.`,
    {
      basket_id: z.number().int(),
      kind: z.enum(['buy', 'sell']),
      day: z.string(),
      symbol: z.string(),
      quantity: z.number(),
      why: z.string(),
      price: z.number().nullish(),
      fees: z.number().default(0),
      total: z.number().nullish(),
      add_capital: z.boolean().default(false),
    },
    ({ basket_id, why, price, total, ...x }) =>
      call('POST', `/baskets/${basket_id}/trades`, {
        ...x,
        price: price ?? null,
        total: total ?? null,
        note: why,
      })
  );

  changes(
    'record_money',
    `Capital in or out, a dividend (with symbol), or a split that the script missed (symbol and ratio: 2 when 1 share became 2).`,
    {
      basket_id: z.number().int(),
      kind: z.enum(['capital_added', 'capital_taken_out', 'dividend', 'split']),
      day: z.string(),
      amount: z.number().default(0),
      symbol: z.string().default(''),
      ratio: z.number().default(0),
      why: z.string().default(''),
    },
    ({ basket_id, kind, why, ...x }) =>
      call('POST', `/baskets/${basket_id}/money`, {
        ...x,
        kind: { capital_added: 'money_in', capital_taken_out: 'money_out' }[kind] ?? kind,
        note: why,
      })
  );

  changes(
    'correct_entry',
    `Corrects a mistake in the changelog. Give every value, also those that stay. \`amount\` is the total with fees; for a split \`quantity\` is
the ratio.`,
    {
      basket_id: z.number().int(),
      entry_id: z.number().int(),
      day: z.string(),
      amount: z.number(),
      quantity: z.number().default(0),
      why: z.string().default(''),
      add_capital: z.boolean().default(false),
    },
    ({ basket_id, entry_id, why, ...x }) =>
      call('POST', `/baskets/${basket_id}/events/${entry_id}`, {
        ...x,
        note: why,
      })
  );

  changes(
    'delete_entry',
    `Only for what never happened. A sale is recorded as a sale, not by deleting the buy.`,
    { basket_id: z.number().int(), entry_id: z.number().int() },
    ({ basket_id, entry_id }) => call('DELETE', `/baskets/${basket_id}/events/${entry_id}`)
  );
}

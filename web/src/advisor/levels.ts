/** The part of a check in which Claude says at which prices and on which day to act. business/case.ts refuses what can't be right. */
import type { Shape } from './model';

export const SYSTEM = `

Then set when to act. It is held for weeks to months and looked at once a day at most, so leave room for its usual daily moves (usual_daily_move, in %) and
don't time days. There are no fixed rules or percentages: set each from this stock, its valuation, its results, its news, and where its price has been
(price_levels), and say in levels_why what each rests on. Prices are in the currency of the data. You are setting a level by judgement, not forecasting.
- buy_at: the highest price at which it is worth buying. null when today's is fine, and for one that is held when more may be bought at today's.
- sell_below: at this price the case is probably wrong. Where would the market be saying something you don't know? null only when no price can say it.
- sell_above: where the reason for it has played out, such as a fair valuation reached. null when it should run on.
- review: the day to look again whatever the price does: after the next results, or when what you wait for is known. In the future.
- wrong_if: what would prove the case wrong, as something that can be seen in news or results.
When you say skip or broken, null for the prices is fine.`;

export const FIELDS: Record<string, Shape> = {
  buy_at: {
    type: ['number', 'null'],
    description: "buy at this price or lower; null: today's is fine",
  },
  sell_below: {
    type: ['number', 'null'],
    description: "under today's price, and under buy_at",
  },
  sell_above: {
    type: ['number', 'null'],
    description: "over today's price",
  },
  review: {
    type: 'string',
    description: 'YYYY-MM-DD',
  },
  wrong_if: {
    type: 'string',
    description: 'under 25 words',
  },
  levels_why: {
    type: 'string',
    description: 'what each price and the day rest on, under 50 words',
  },
};

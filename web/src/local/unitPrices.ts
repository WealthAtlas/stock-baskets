/** The last unit price of each basket, kept by the wealth-runner for Wealth Atlas, also when this page is closed. */
import { summary } from '../business/overview';
import { note } from './logs';
import { MARKETS, todayIn } from './markets';
import { runner } from './net';
import * as store from './store';

/** What the runner took since the page was opened. */
const sent = new Map<number, string>();
let failed = '';

/** Only what changed. An unknown one is not sent: the last known stays, with its day. */
export async function sendUnitPrices(): Promise<void> {
  try {
    for (const b of await store.baskets()) {
      const [events, closes] = await Promise.all([store.events(b.id), store.prices(b.id)]);
      const x = summary(events, closes, new Map(), todayIn(MARKETS[b.currency]));
      if (x.unit_price === null || x.as_of === null) continue;
      const now = { basket: b.id, price: x.unit_price, currency: b.currency, as_of: x.as_of };
      const text = JSON.stringify(now);
      if (sent.get(b.id) === text) continue;
      await runner('/unit-price', now);
      sent.set(b.id, text);
    }
    failed = '';
  } catch (e) {
    const { message } = e as Error;
    // tried again at the next look, and said once
    if (message !== failed)
      void note('Prices', `The unit prices for Wealth Atlas were not saved: ${message}`, {
        level: 'WARNING',
      });
    failed = message;
  }
}

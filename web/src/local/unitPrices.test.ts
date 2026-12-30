import 'fake-indexeddb/auto';
import { expect, test, vi } from 'vitest';
import { MARKETS, todayIn } from './markets';
import { NoAnswer, runner } from './net';
import * as store from './store';
import { sendUnitPrices } from './unitPrices';

vi.mock('./net', async original => ({ ...(await original<object>()), runner: vi.fn() }));

test('Wealth Atlas gets a changed unit price once, and never an unknown one', async () => {
  const today = todayIn(MARKETS.GBP);
  const sent = () => vi.mocked(runner).mock.calls.splice(0);
  const x = { name: 'One', currency: 'GBP', bio: 'x', markets: [], indexes: null };
  const id = await store.createBasket(x, today);
  await sendUnitPrices();
  expect(sent()).toEqual([]); // empty

  const buy = { day: today, symbol: 'VOD', quantity: 10, amount: 1000, note: '' };
  const asset = { symbol: 'VOD', name: 'Vodafone', kind: 'Stock', script: '' };
  await store.recordBuy(id, buy, today, true, asset);
  await store.uploadPrices(id, 'VOD', new Map([[today, 110]]), today);
  const price = (price: number) => [
    `/store/unit-price/${id}`,
    { price, currency: 'GBP', as_of: today },
  ];
  vi.mocked(runner).mockRejectedValueOnce(new NoAnswer('not reached'));
  await sendUnitPrices();
  expect(sent()).toEqual([price(110)]);
  await sendUnitPrices();
  await sendUnitPrices();
  expect(sent()).toEqual([price(110)]); // tried again, and then not any more
});

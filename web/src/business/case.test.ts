import { describe, expect, it } from 'vitest';
import { afterSplits, checked, follow, newCase, reached, readCase, setByUser, shown } from './case';

const TODAY = '2026-12-29';
const SOON = '2027-01-28';
const SAID = { buy_at: 95, sell_below: 80, sell_above: 130, review: SOON as unknown };

describe('what Claude set', () => {
  const left = (more: Partial<typeof SAID> | object = {}, price: number | null = 100) => {
    const { good, wrong } = checked({ ...SAID, ...more }, price, TODAY);
    return { ...good, wrong: wrong.length };
  };

  it('is kept when it can be right', () => {
    expect(left()).toEqual({ ...SAID, wrong: 0 });
    expect(left({ buy_at: 120 })).toMatchObject({ buy_at: null, wrong: 0 }); // that is today
  });

  it('is left out when it can not', () => {
    // under today's price, and over the one to buy at
    expect(left({ sell_below: 97 })).toMatchObject({ sell_below: null, wrong: 1 });
    expect(left({ sell_above: 90, buy_at: null })).toMatchObject({ sell_above: null, wrong: 1 });
    expect(left({ sell_below: -1 })).toMatchObject({ sell_below: null, wrong: 1 });
    expect(left({ review: TODAY })).toEqual({ ...SAID, review: null, wrong: 1 });
    expect(left({ review: 'soon' }).wrong).toBe(1);
    const unknown = { buy_at: null, sell_below: null, sell_above: null, review: SOON, wrong: 1 };
    expect(left({}, null)).toEqual(unknown);
  });
});

it('is read as it was saved, also from an earlier version', () => {
  const c = newCase(TODAY, { verdict: 'fits', news: ['a'], sell_below: 80, rate: 0.87 });
  expect(readCase({ ...c, later: 1 })).toEqual(c);
  expect(readCase({ day: TODAY })).toEqual(newCase(TODAY));
  expect(shown(c).own.sell_below).toBeCloseTo(80 / 0.87, 9);
});

it('has its prices divided by a split', () => {
  const c = afterSplits(newCase(TODAY, { buy_at: 90, sell_below: 80, lowered_from: 85 }), 10);
  expect(c).toMatchObject({ buy_at: 9, sell_below: 8, sell_above: null, lowered_from: 8.5 });
});

describe('a new check', () => {
  const old = newCase(TODAY, {
    verdict: 'stands',
    share: 12,
    sell_below: 80,
    review: TODAY,
    found: true,
  });
  const now = newCase(TODAY, { verdict: 'unclear', sell_below: 70, review: SOON });
  const own = { buy_at: null, sell_below: 85, sell_above: null, review: null };
  const mine = setByUser(old, TODAY, { ...own, wrong_if: '', share: 15 });

  it("replaces Claude's own prices, and says when the sell price went down", () => {
    expect(follow(now, old)).toMatchObject({
      verdict: 'unclear',
      sell_below: 70,
      lowered_from: 80,
      share: 12,
      found: true,
    });
    expect(follow({ ...now, sell_below: 90 }, old).lowered_from).toBeNull();
  });

  it("never replaces the user's, but a day that has come needs a new one", () => {
    expect(follow({ ...now, share: 3 }, mine)).toMatchObject({
      verdict: 'unclear',
      sell_below: 85,
      share: 15,
      by: 'you',
      review: null,
    });
    const due = follow(now, { ...mine, review: TODAY });
    expect(due).toMatchObject({ sell_below: 85, review: SOON });
  });

  it('that failed changes nothing', () => {
    const failed = follow(newCase(TODAY, { error: 'limit reached' }), old);
    expect(failed).toMatchObject({ verdict: 'stands', sell_below: 80, error: 'limit reached' });
  });
});

it("refuses the user's prices when they make no sense", () => {
  const none = { buy_at: null, sell_below: null, sell_above: null, review: null, share: null };
  const put = (more: Partial<Record<keyof typeof none, unknown>>) => () =>
    setByUser(null, TODAY, { ...none, wrong_if: '', ...more } as Parameters<typeof setByUser>[2]);
  expect(put({ sell_below: 80, sell_above: 120 })().sell_below).toBe(80);
  expect(put({ sell_below: 0 })).toThrow('over 0');
  expect(put({ sell_below: 120, sell_above: 120 })).toThrow('lower');
  expect(put({ sell_below: 95, buy_at: 90 })).toThrow('lower');
  expect(put({ review: TODAY })).toThrow('future');
  expect(put({ share: 101 })).toThrow('0 to 100');
});

it('says when a price or the day is reached', () => {
  const c = newCase(TODAY, { sell_below: 80, sell_above: 130, review: SOON });
  const causes = (price: number | null, day = TODAY) => reached(c, price, day).map(([x]) => x);
  expect(causes(100)).toEqual([]);
  expect(causes(null)).toEqual([]);
  expect(causes(80)).toEqual(['sell_below']);
  expect(causes(130)).toEqual(['target']);
  expect(causes(null, SOON)).toEqual(['review']);
  expect(causes(79, SOON)).toEqual(['sell_below', 'review']);
});

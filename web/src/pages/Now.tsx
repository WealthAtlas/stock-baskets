import { Alert, Box, Button, Link as MuiLink, Stack, Typography } from '@mui/material';
import { Link } from 'react-router';
import {
  day,
  money,
  pct,
  qty,
  share,
  ticker,
  usePost,
  whole,
  type Basket,
  type Case,
  type NowLine,
  type Verdict,
  VERDICT,
} from '../api';
import { DataTable, Section, signColor, StatRow, type Column } from '../ui';
import { Check } from './Check';
import type { Start } from './dialogs';

const TO_DO: Verdict[] = ['sell', 'trim', 'look', 'more', 'buy'];

/** A price in the basket's currency, and under it in the stock's own, where the broker shows it. */
export function Level({
  c,
  of,
  currency,
}: {
  c: Case | null;
  of: 'buy_at' | 'sell_below' | 'sell_above';
  currency: string;
}) {
  if (c?.[of] == null) return <>—</>;
  return (
    <>
      {money(c[of], currency)}
      {c.currency && c.currency !== currency && (
        <Typography variant="caption" component="div" color="text.secondary">
          {money(c.own[of], c.currency)}
        </Typography>
      )}
    </>
  );
}

/** What is wrong with the prices, before any figure that rests on them. */
function PriceProblems({ b }: { b: Basket }) {
  const unpriced = b.assets.filter(a => a.value == null).map(a => ticker(a.symbol));
  const old = b.assets.filter(a => a.price_old);
  const failed = [...b.assets, ...b.others.filter(a => !a.sold)].filter(a => a.prices_error);
  const late = b.assets.filter(a => a.prices_late && !a.prices_error);
  return (
    <>
      {unpriced.length > 0 && (
        <Alert severity="warning">
          No price for {unpriced.join(', ')}, so the value and growth of the basket are unknown.
        </Alert>
      )}
      {old.length > 0 && (
        <Alert severity="warning">
          Old prices: {old.map(a => `${ticker(a.symbol)} from ${day(a.price_day)}`).join(', ')}.
        </Alert>
      )}
      {failed.length > 0 && (
        <Alert severity="warning">
          Price scripts that failed:{' '}
          {failed.map(a => `${ticker(a.symbol)} (${a.prices_error})`).join(', ')}. Correct the
          script, or upload the prices.
        </Alert>
      )}
      {late.length > 0 && (
        <Alert severity="warning">
          Prices not refreshed in the last hour: {late.map(a => ticker(a.symbol)).join(', ')}.
        </Alert>
      )}
      {b.jumps.map(j => (
        <Alert severity="warning" key={j.symbol + j.day}>
          {ticker(j.symbol)} moved {pct(j.change)} on {day(j.day)}. If that was a split, record it
          under Capital or dividend, or the growth is wrong.
        </Alert>
      ))}
      {b.indexes
        .filter(i => i.error)
        .map(i => (
          <Alert severity="warning" key={i.symbol}>
            No new figures for {i.name}: {i.error}
          </Alert>
        ))}
    </>
  );
}

/** What to do today in this basket, what is held, and what is followed until it is time to buy. */
export default function Now({
  b,
  onTrade,
  onAdd,
  onStrategy,
  onCapital,
}: {
  b: Basket;
  onTrade: (kind: 'buy' | 'sell', start: Start) => void;
  onAdd: () => void;
  onStrategy: () => void;
  onCapital: () => void;
}) {
  const { busy, err, post } = usePost();
  const { lines, at_risk, no_sell_price } = b.now;
  const todo = lines.filter(x => TO_DO.includes(x.verdict));
  const held = lines.filter(x => x.held);
  const followed = lines.filter(x => !x.held);
  const stock: Column<NowLine> = {
    head: 'Stock',
    cell: x => (
      <Box sx={{ minWidth: 144 }}>
        <MuiLink
          component={Link}
          to={`/baskets/${b.id}/stocks/${encodeURIComponent(x.symbol)}`}
          sx={{ fontWeight: 600 }}
        >
          {ticker(x.symbol)}
        </MuiLink>
        <br />
        {x.name}
      </Box>
    ),
  };
  const price: Column<NowLine> = {
    head: 'Price',
    num: true,
    cell: x => money(x.price, b.currency),
  };
  const review: Column<NowLine> = {
    head: 'Look again',
    num: true,
    cell: x => (
      <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
        {day(x.case?.review)}
      </Box>
    ),
  };
  const ask = (x: NowLine) => (
    <Button
      size="small"
      sx={{ whiteSpace: 'nowrap' }}
      disabled={busy}
      onClick={() => post(`/baskets/${b.id}/assets/${encodeURIComponent(x.symbol)}/check`, {})}
    >
      Ask Claude again
    </Button>
  );
  /** The trade as proposed: the user corrects it to what was really paid. */
  const record = (x: NowLine, kind: 'buy' | 'sell') => (
    <Button
      size="small"
      sx={{ whiteSpace: 'nowrap' }}
      onClick={() =>
        onTrade(kind, {
          stock: { symbol: x.symbol, name: x.name, currency: x.case?.currency || undefined },
          quantity: x.quantity == null ? '' : String(x.quantity),
          price: x.price == null ? '' : String(x.price),
          note: [x.reason, x.case?.wrong_if && `Wrong if: ${x.case.wrong_if}`]
            .filter(Boolean)
            .join('. '),
        })
      }
    >
      {kind === 'buy' ? 'Record a buy' : 'Record a sale'}
    </Button>
  );
  return (
    <>
      <PriceProblems b={b} />
      {!b.strategy.text && (
        <Alert
          severity="info"
          action={
            <Button size="small" onClick={onStrategy}>
              Set the strategy
            </Button>
          }
        >
          This basket has no strategy yet. It says how valuation, quality, growth, trend and news
          are weighed, and Claude judges every stock by it.
        </Alert>
      )}
      {err && <Alert severity="error">{err}</Alert>}
      <StatRow
        stats={[
          {
            label: 'Growth',
            value: pct(b.growth),
            color: signColor(b.growth),
            note: b.since ? `since ${day(b.since)}` : 'no capital yet',
          },
          ...b.indexes.map(i => ({ label: `${i.name}, same time`, value: pct(i.growth) })),
          { label: 'Value', value: whole(b.value, b.currency) },
          {
            label: 'Cash to invest',
            value: money(b.cash, b.currency),
            note: b.cash_share == null ? undefined : `${share(b.cash_share)} of the basket`,
          },
          {
            label: 'Lost if all fall to their sell price',
            value: share(at_risk),
            note: no_sell_price.length
              ? `without ${no_sell_price.map(ticker).join(', ')}: no sell price`
              : 'of the basket. A sudden fall can cost more',
          },
        ]}
      />
      <Section title={todo.length ? `To do: ${todo.length}` : 'To do'}>
        <DataTable
          rows={todo}
          rowKey={x => x.symbol}
          empty={
            lines.length
              ? 'Nothing to do today. Prices and review days are looked at all the time.'
              : 'Nothing is held or followed yet. Find stocks for this basket, or add one below.'
          }
          columns={[
            { head: 'Do', bold: true, cell: x => VERDICT[x.verdict] },
            stock,
            {
              head: 'Quantity',
              num: true,
              cell: x => (
                <>
                  <b>{qty(x.quantity)}</b>
                  <br />
                  {x.amount != null && money(x.amount, b.currency)}
                </>
              ),
            },
            { head: 'Why', cell: x => <Box sx={{ minWidth: 200, maxWidth: 360 }}>{x.reason}</Box> },
            {
              head: "Claude's check",
              cell: x => (
                <>
                  <Check o={x.case} error={x.case?.error} />
                  {x.case && (
                    <Typography variant="caption" color="text.secondary">
                      {day(x.case.day)}
                    </Typography>
                  )}
                </>
              ),
            },
            {
              head: 'Next',
              cell: x => (
                <Stack alignItems="flex-start">
                  {x.verdict === 'look' && ask(x)}
                  {x.held && x.verdict !== 'more' && record(x, 'sell')}
                  {(x.verdict === 'buy' || x.verdict === 'more') && record(x, 'buy')}
                </Stack>
              ),
            },
          ]}
        />
      </Section>
      <Section title="Held">
        <DataTable
          rows={held}
          rowKey={x => x.symbol}
          empty="Nothing held. Buy at your broker, then record the buy here."
          columns={[
            stock,
            { head: 'State', bold: true, cell: x => VERDICT[x.verdict] },
            {
              head: 'Growth',
              num: true,
              bold: true,
              color: x => signColor(x.growth),
              cell: x => pct(x.growth),
            },
            price,
            {
              head: 'Sell under',
              num: true,
              cell: x => (
                <>
                  <Level c={x.case} of="sell_below" currency={b.currency} />
                  {x.to_sell_price != null && (
                    <Typography variant="caption" component="div" color="text.secondary">
                      {pct(x.to_sell_price)} from here
                    </Typography>
                  )}
                </>
              ),
            },
            {
              head: 'Target',
              num: true,
              cell: x => <Level c={x.case} of="sell_above" currency={b.currency} />,
            },
            review,
            { head: 'Held for', num: true, cell: x => (x.days == null ? '—' : `${x.days} days`) },
            {
              head: 'Share, wanted',
              num: true,
              cell: x => (
                <>
                  {share(x.share_now)}
                  <br />
                  {share(x.case?.share)}
                </>
              ),
            },
          ]}
        />
      </Section>
      <Section
        title="Followed, not held"
        action={
          <Button size="small" onClick={onAdd}>
            Add a stock
          </Button>
        }
      >
        <DataTable
          rows={followed}
          rowKey={x => x.symbol}
          empty="None. What a scan picks is followed here until its price or its news says buy."
          columns={[
            stock,
            { head: 'State', bold: true, cell: x => VERDICT[x.verdict] },
            { head: 'Why', cell: x => <Box sx={{ minWidth: 200, maxWidth: 400 }}>{x.reason}</Box> },
            price,
            {
              head: 'Buy at or under',
              num: true,
              cell: x =>
                x.case?.verdict && x.case.buy_at == null && x.verdict !== 'skip' ? (
                  "today's"
                ) : (
                  <Level c={x.case} of="buy_at" currency={b.currency} />
                ),
            },
            review,
            { head: 'Share wanted', num: true, cell: x => share(x.case?.share) },
            { head: 'Next', cell: x => (x.verdict === 'buy' ? record(x, 'buy') : ask(x)) },
          ]}
        />
      </Section>
      {b.cash <= 0 && followed.length > 0 && (
        <Alert
          severity="info"
          action={
            <Button size="small" onClick={onCapital}>
              Add capital
            </Button>
          }
        >
          The basket has no cash, so nothing can be bought.
        </Alert>
      )}
    </>
  );
}

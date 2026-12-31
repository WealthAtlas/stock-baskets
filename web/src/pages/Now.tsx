import { Alert, Box, Button, Link as MuiLink, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  against,
  day,
  moment,
  money,
  pct,
  qty,
  score,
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
import { Check, CHECK, SideBySide } from './Check';
import type { Start } from './dialogs';

const SCORES = [
  ['value', 'Value'],
  ['quality', 'Quality'],
  ['growth', 'Company growth'],
  ['trend', 'Trend'],
] as const;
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

/** The day of Claude's check, and whether it is too old to buy on. */
function CheckedOn({ x, next }: { x: NowLine; next?: string }) {
  if (!x.case) return null;
  return (
    <Typography
      variant="caption"
      component="div"
      color={x.check_old ? 'warning.main' : 'text.secondary'}
    >
      {day(x.case.day)}
      {x.check_old && ', too old to buy on'}
      {next && `. Next results ${day(next)}`}
    </Typography>
  );
}

/** When the app looked last, and sales and sell prices as notifications of this Mac: the browser asks only after a click. */
function Looked({ b }: { b: Basket }) {
  const [is, setIs] = useState(() =>
    typeof Notification === 'undefined' ? 'denied' : Notification.permission
  );
  const { at, tells } = b.looked;
  return (
    <Stack
      direction="row"
      alignItems="center"
      flexWrap="wrap"
      columnGap={1}
      sx={{ px: 2, py: 1.5 }}
    >
      <Typography variant="body2" color="text.secondary">
        {at ? `Last look: ${moment(at)}.` : 'Not looked yet.'}
        {tells &&
          {
            granted:
              ' A sale, and a stock under its sell price, are also shown as a notification while the app is open in a tab.',
            default:
              ' A sale, and a stock under its sell price, can also be shown as a notification of this Mac.',
            denied:
              ' This browser blocks notifications of this site. Allow them in its site settings to be told of a sale.',
          }[is]}
      </Typography>
      {tells && is === 'default' && (
        <Button size="small" onClick={() => void Notification.requestPermission().then(setIs)}>
          Allow notifications
        </Button>
      )}
    </Stack>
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
  const { lines, at_risk, no_sell_price, past_sell_price } = b.now;
  const names = (some: string[]) => some.map(ticker).join(', ');
  const leftOut = [
    past_sell_price.length && `${names(past_sell_price)}: already under it`,
    no_sell_price.length && `${names(no_sell_price)}: no sell price`,
  ].filter(Boolean);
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
      {b.looked.late && (
        <Alert severity="warning">
          A look at this basket is overdue, so what is new to do may be missing. See the Logs page.
        </Alert>
      )}
      <PriceProblems b={b} />
      {b.now.no_news.map(x => (
        <Alert severity="warning" key={x.symbol}>
          {ticker(x.symbol)}: {x.text}
        </Alert>
      ))}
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
            {
              head: 'Do',
              cell: x => (
                <>
                  <b>{VERDICT[x.verdict]}</b>
                  {x.since && (
                    <Typography
                      variant="caption"
                      component="div"
                      color={x.since === b.today ? 'primary' : 'text.secondary'}
                      sx={{ whiteSpace: 'nowrap' }}
                    >
                      {x.since === b.today ? 'New today' : `Since ${day(x.since)}`}
                    </Typography>
                  )}
                </>
              ),
            },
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
            {
              head: 'Price',
              num: true,
              cell: x => (
                <>
                  {money(x.price, b.currency)}
                  <Typography
                    variant="caption"
                    component="div"
                    color="text.secondary"
                    sx={{ whiteSpace: 'nowrap' }}
                  >
                    {x.case?.sell_below == null
                      ? 'no sell price'
                      : `sell under ${money(x.case.sell_below, b.currency)}`}
                  </Typography>
                </>
              ),
            },
            {
              head: 'Share',
              num: true,
              cell: x => (
                <Box sx={{ whiteSpace: 'nowrap' }}>
                  {share(x.share_now)}
                  {x.quantity != null && ` → ${share(x.share_after)}`}
                  <Typography variant="caption" component="div" color="text.secondary">
                    wanted {share(x.case?.share)}
                  </Typography>
                </Box>
              ),
            },
            {
              head: "Why, and Claude's check",
              cell: x => (
                <Box sx={{ minWidth: 240 }}>
                  {x.reason !== x.case?.summary && (
                    <Typography variant="body2">{x.reason}</Typography>
                  )}
                  <Check o={x.case} error={x.case?.error} />
                  <CheckedOn
                    x={x}
                    next={x.case?.results && x.case.results >= b.today ? x.case.results : undefined}
                  />
                </Box>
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
        <Looked b={b} />
      </Section>
      <StatRow
        stats={[
          {
            label: 'Growth',
            value: pct(b.growth),
            color: signColor(b.growth),
            note: b.since ? `since ${day(b.since)}` : 'no capital yet',
          },
          ...b.indexes.map(i => ({
            label: `${i.name}, same time`,
            value: pct(i.growth),
            note: against(i.ahead),
          })),
          { label: 'Value', value: whole(b.value, b.currency) },
          {
            label: 'Cash to invest',
            value: money(b.cash, b.currency),
            note: b.cash_share == null ? undefined : `${share(b.cash_share)} of the basket`,
          },
          {
            label: 'Lost if all fall to their sell price',
            value: share(at_risk),
            note: leftOut.length
              ? `without ${leftOut.join('; ')}`
              : 'of the basket. A sudden fall can cost more',
          },
        ]}
      />
      <Section
        title={
          b.whole
            ? `Claude on the whole basket, ${moment(b.whole.at)}`
            : 'Claude on the whole basket'
        }
        action={
          <Stack direction="row">
            <Button
              size="small"
              disabled={busy || b.assets.length === 0}
              onClick={() => post(`/baskets/${b.id}/news`, {})}
            >
              Read the news
            </Button>
            <Button
              size="small"
              disabled={busy || lines.length === 0}
              onClick={() => post(`/baskets/${b.id}/analyze`, {})}
            >
              Analyze
            </Button>
          </Stack>
        }
        padded
      >
        <Stack spacing={1} sx={{ maxWidth: '100ch' }}>
          {b.whole?.old && (
            <Alert severity="info">This is over a week old. Analyze the basket again.</Alert>
          )}
          {b.whole?.comparison && <SideBySide c={b.whole.comparison} />}
          {b.whole?.comparison && (
            <Typography variant="body2" color="text.secondary">
              The basket moves {share(b.whole.volatility.now)} a year,{' '}
              {share(b.whole.volatility.after)} after all that was to do.{' '}
              {b.whole.indexes.map(i => `${i.name}: ${share(i.volatility)}.`).join(' ')}
            </Typography>
          )}
          {b.whole && !b.whole.comparison && (
            <Alert severity="warning">
              Claude did not compare the stocks: {b.whole.comparison_error}. Analyze again.
            </Alert>
          )}
          {b.news_unread.length > 0 && (
            <Typography variant="body2">
              Today&apos;s news was not read yet for {b.news_unread.map(ticker).join(', ')}.
            </Typography>
          )}
          <Typography variant="body2" color="text.secondary">
            Analyze checks what you hold and follow with today&apos;s news and prices, in some
            minutes. For new stocks, use Find stocks.
          </Typography>
        </Stack>
      </Section>
      <Section title="Scorecard: what you hold">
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
            { head: 'Score', num: true, bold: true, cell: x => score(x.case?.score) },
            ...SCORES.map(([k, head]) => ({
              head,
              num: true,
              cell: (x: NowLine) => score(x.case?.scores[k]),
            })),
            {
              head: 'The reason for it',
              cell: x => (
                <>
                  {CHECK[x.case?.verdict ?? ''] || 'Not checked yet'}
                  <CheckedOn x={x} />
                </>
              ),
            },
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
          ]}
        />
        <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1.5 }}>
          {b.whole?.scored_against
            ? `A score is the share of comparable companies that this one beats, among those that Find stocks read on ${moment(b.whole.scored_against)}. `
            : 'Scores need companies to compare with: they come with the first Find stocks. '}
          A low score is no reason to sell by itself. Neither the scores nor Claude&apos;s judgement
          has been tested.
        </Typography>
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

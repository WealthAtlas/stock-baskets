import { Alert, Box, Button, Paper, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import {
  day,
  moment,
  money,
  pct,
  qty,
  share,
  ticker,
  usePoll,
  type Basket,
  type BasketEvent,
  type GoalChange,
  type Holding,
} from '../api';
import { Chart } from '../Chart';
import { DataTable, Loaded, PageHead, Section, signColor, Stat } from '../ui';
import { EventDialog, GoalDialog, MoneyDialog, PlanDialog, TradeDialog } from './dialogs';

type Open =
  | { what: 'buy' | 'sell' | 'money' | 'goal' }
  | { what: 'event'; event: BasketEvent }
  | { what: 'plan'; stock: Holding };

/** What happened, in words. */
export function told(e: BasketEvent | GoalChange, currency: string): string {
  if (e.type === 'goal') return `Goal: ${e.goal || 'none'}`;
  const amount = money(e.amount, currency);
  const s = ticker(e.symbol);
  switch (e.kind) {
    case 'buy':
      return `Bought ${qty(e.quantity)} ${s} for ${amount}`;
    case 'sell':
      return `Sold ${qty(e.quantity)} ${s} for ${amount}`;
    case 'money_in':
      return `Money in, ${amount}`;
    case 'money_out':
      return `Money out, ${amount}`;
    case 'dividend':
      return `Dividend from ${s}, ${amount}`;
    case 'split':
      return `${s} split: 1 share became ${qty(e.quantity)}`;
  }
}

/** The line to type into Wealth Atlas, where this basket is one asset. Null when it isn't about money in or out. */
export function atlasLine(e: BasketEvent | GoalChange, currency: string): string | null {
  if (e.type === 'goal' || e.units === undefined) return null;
  if (e.units === null) return 'Wealth Atlas: units unknown until every stock has a price';
  const line = `Wealth Atlas: ${e.units < 0 ? 'Sell' : 'Buy'} ${qty(Math.abs(e.units))} units, ${money(e.amount, currency)}`;
  return e.final ? line : `${line}. The units can still change until the market has closed`;
}

const sellAt = (s: Holding, currency: string) =>
  [
    s.sell_below != null && `below ${money(s.sell_below, currency)}`,
    s.sell_above != null && `above ${money(s.sell_above, currency)}`,
    s.sell_condition,
  ]
    .filter(Boolean)
    .join(', ');

function Page({ b, reload }: { b: Basket; reload: () => void }) {
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const props = {
    basket: b,
    onClose: close,
    onSaved: () => {
      close();
      reload();
    },
  };
  const unpriced = b.stocks.filter(s => s.value == null).map(s => ticker(s.symbol));
  const old = b.stocks.filter(s => s.price_day && b.index_day && s.price_day < b.index_day);
  return (
    <Stack spacing={3}>
      <Box>
        <Button component={Link} to="/" size="small" sx={{ ml: -0.5 }}>
          All baskets
        </Button>
        <PageHead title={b.name} note={`${b.country_label}, ${b.currency}`}>
          <Button variant="contained" onClick={() => setOpen({ what: 'buy' })}>
            Record a buy
          </Button>
          <Button
            variant="outlined"
            disabled={b.stocks.length === 0}
            onClick={() => setOpen({ what: 'sell' })}
          >
            Sell
          </Button>
          <Button onClick={() => setOpen({ what: 'money' })}>Money or dividend</Button>
        </PageHead>
      </Box>
      <Stack direction="row" spacing={1} alignItems="baseline">
        <Typography variant="body2" sx={{ maxWidth: '80ch', whiteSpace: 'pre-wrap' }}>
          <b>Goal:</b> {b.goal || 'none yet'}
        </Typography>
        <Button size="small" onClick={() => setOpen({ what: 'goal' })}>
          Edit
        </Button>
      </Stack>
      {unpriced.length > 0 && (
        <Alert severity="warning">
          No price for {unpriced.join(', ')}, so the value and growth of the basket are unknown.
        </Alert>
      )}
      {old.length > 0 && (
        <Alert severity="warning">
          Old prices: {old.map(s => `${ticker(s.symbol)} from ${day(s.price_day)}`).join(', ')}.
        </Alert>
      )}
      {b.prices_late && (
        <Alert severity="warning">
          Yahoo has not answered for some prices.{' '}
          {b.prices_at ? `The oldest came in on ${moment(b.prices_at)}.` : 'None have come in yet.'}
        </Alert>
      )}
      {b.since && (
        <Paper sx={{ p: 2 }}>
          <Stack
            direction="row"
            columnGap={4}
            rowGap={2}
            flexWrap="wrap"
            alignItems="flex-end"
            sx={{ mb: 2 }}
          >
            <Stat
              label="Growth"
              size="h3"
              value={pct(b.growth)}
              color={signColor(b.growth)}
              note={`since ${day(b.since)}`}
            />
            <Stat label={`${b.index_label}, same time`} value={pct(b.index_growth)} />
            <Stat label="Value" value={money(b.value, b.currency)} />
            <Stat
              label="Unit price"
              value={money(b.unit_price, b.currency)}
              note={`${qty(b.units)} units`}
            />
          </Stack>
          <Chart points={b.chart} name={b.name} indexName={b.index_label} />
          <Typography variant="caption" color="text.secondary">
            Both start at 100. The index leaves out dividends; the basket has those you record.
          </Typography>
        </Paper>
      )}
      <Section title="Stocks">
        <DataTable
          rows={b.stocks}
          rowKey={s => s.symbol}
          empty="No stocks held. Record a buy after you made it at your broker."
          columns={[
            {
              head: 'Stock',
              cell: s => (
                <>
                  <b>{ticker(s.symbol)}</b>
                  <br />
                  {s.name}
                </>
              ),
            },
            { head: 'Share', num: true, cell: s => share(s.share) },
            { head: 'Quantity', num: true, cell: s => qty(s.quantity) },
            { head: 'Cost', num: true, cell: s => money(s.cost, b.currency) },
            { head: 'Value', num: true, cell: s => money(s.value, b.currency) },
            {
              head: 'Growth',
              num: true,
              bold: true,
              color: s => signColor(s.growth),
              cell: s => pct(s.growth),
            },
            { head: 'Why', cell: s => s.reason },
            { head: 'Sell', cell: s => sellAt(s, b.currency) },
            { head: 'Review', cell: s => (s.review_date ? day(s.review_date) : '') },
            {
              head: 'Plan',
              cell: s => (
                <Button
                  size="small"
                  aria-label={`Edit the plan for ${ticker(s.symbol)}`}
                  onClick={() => setOpen({ what: 'plan', stock: s })}
                >
                  Edit
                </Button>
              ),
            },
          ]}
        />
        {b.since && (
          <Typography variant="body2" sx={{ px: 2, py: 1.5 }}>
            Cash {money(b.cash.value, b.currency)}
            {b.cash.share != null && `, ${share(b.cash.share)} of the basket`}
          </Typography>
        )}
      </Section>
      <Section title="Changelog">
        <DataTable
          rows={b.changelog}
          rowKey={e => `${e.type}${e.id}`}
          empty="Nothing yet."
          columns={[
            {
              head: 'Day',
              cell: e => (
                <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
                  {day(e.day)}
                </Box>
              ),
            },
            {
              head: 'What',
              cell: e => {
                const line = atlasLine(e, b.currency);
                return (
                  <>
                    {told(e, b.currency)}
                    {line && (
                      <Typography variant="caption" component="div" color="text.secondary">
                        {line}
                      </Typography>
                    )}
                  </>
                );
              },
            },
            { head: 'Why', cell: e => e.note },
            {
              head: 'Correct',
              cell: e =>
                e.type === 'event' &&
                e.kind !== 'split' && (
                  <Button
                    size="small"
                    aria-label={`Correct: ${told(e, b.currency)}`}
                    onClick={() => setOpen({ what: 'event', event: e })}
                  >
                    Edit
                  </Button>
                ),
            },
          ]}
        />
      </Section>
      {(open?.what === 'buy' || open?.what === 'sell') && (
        <TradeDialog {...props} kind={open.what} />
      )}
      {open?.what === 'money' && <MoneyDialog {...props} />}
      {open?.what === 'goal' && <GoalDialog {...props} />}
      {open?.what === 'event' && <EventDialog {...props} event={open.event} />}
      {open?.what === 'plan' && <PlanDialog {...props} stock={open.stock} />}
    </Stack>
  );
}

export default function BasketPage() {
  const { id } = useParams();
  const { data, error, reload } = usePoll<Basket>(`/baskets/${id}`, 60_000);
  return (
    <Loaded data={data} error={error}>
      {b => <Page b={b} reload={() => void reload()} />}
    </Loaded>
  );
}

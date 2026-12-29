import { Alert, Button, Grid, Stack } from '@mui/material';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import {
  day,
  money,
  pct,
  points,
  qty,
  share,
  ticker,
  usePoll,
  whole,
  type Basket,
  type StockDay,
} from '../api';
import { Lines, MoneyLines } from '../Chart';
import { Empty, Loaded, PageHead, Section, signColor, StatRow, type Figure } from '../ui';
import { Changelog } from './Changelog';
import { PricesDialog, StockDialog, TradeDialog } from './dialogs';

function Page({ b, symbol, reload }: { b: Basket; symbol: string; reload: () => void }) {
  const [open, setOpen] = useState<'buy' | 'sell' | 'edit' | 'prices' | null>(null);
  const chart = usePoll<StockDay[]>(
    `/baskets/${b.id}/assets/${encodeURIComponent(symbol)}/chart`,
    60_000
  );
  const held = b.assets.find(a => a.symbol === symbol);
  const a = held ?? b.others.find(x => x.symbol === symbol);
  const parent = { label: b.name, to: `/baskets/${b.id}` };
  if (!a)
    return (
      <Empty
        title={`${ticker(symbol)} is not in this basket`}
        action={
          <Button variant="contained" component={Link} to={parent.to}>
            Back to {b.name}
          </Button>
        }
      >
        It may have been removed.
      </Empty>
    );
  const did = b.contributions.find(c => c.symbol === symbol);
  const props = {
    basket: b,
    onClose: () => setOpen(null),
    onSaved: () => {
      setOpen(null);
      reload();
      void chart.reload();
    },
  };
  const price: Figure = {
    label: 'Price',
    value: money(a.price, b.currency),
    note: a.price_day ? `on ${day(a.price_day)}` : 'none yet',
  };
  const gain: Figure[] = did
    ? [
        {
          label: 'Gain, with dividends and sales',
          value: whole(did.gain, b.currency),
          color: signColor(did.gain),
        },
        {
          label: 'Points of growth',
          value: points(did.points),
          color: signColor(did.points),
          note: `of the basket's ${pct(b.growth)}`,
        },
      ]
    : [];
  return (
    <Stack spacing={3}>
      <PageHead title={a.name || ticker(symbol)} note={ticker(symbol)} parent={parent}>
        <Button variant="contained" onClick={() => setOpen('buy')}>
          Record a buy
        </Button>
        {held && (
          <Button variant="outlined" onClick={() => setOpen('sell')}>
            Record a sale
          </Button>
        )}
        <Button onClick={() => setOpen('prices')}>Prices</Button>
        <Button onClick={() => setOpen('edit')}>Edit</Button>
      </PageHead>
      {a.prices_error && (
        <Alert severity="warning">
          The price script failed: {a.prices_error}. Correct it under Edit, or upload the prices.
        </Alert>
      )}
      <StatRow
        stats={
          held
            ? [
                {
                  label: 'Value',
                  value: whole(held.value, b.currency),
                  note: `${share(held.share)} of the basket`,
                },
                { label: 'Growth', value: pct(held.growth), color: signColor(held.growth) },
                { label: 'Cost', value: whole(held.cost, b.currency) },
                ...gain,
                { label: 'Quantity', value: qty(held.quantity) },
                { label: 'Average cost', value: money(held.average_cost, b.currency) },
                price,
              ]
            : [price, { label: 'Status', value: did ? 'Sold' : 'Not bought yet' }, ...gain]
        }
      />
      <Loaded data={chart.data} error={chart.error}>
        {rows => (
          <Grid container spacing={3}>
            <Grid size={{ xs: 12, lg: did ? 6 : 12 }}>
              <Section title="Price, in today's shares" padded>
                <Lines
                  rows={rows}
                  lines={[{ label: 'Price', of: r => r.price }]}
                  axis={x => qty(x)}
                  format={x => money(x, b.currency)}
                />
              </Section>
            </Grid>
            {did && (
              <Grid size={{ xs: 12, lg: 6 }}>
                <Section title="Cost and value of what was held" padded>
                  <MoneyLines
                    rows={rows.filter(r => r.cost != null)}
                    against={r => r.cost}
                    label="Cost"
                    currency={b.currency}
                  />
                </Section>
              </Grid>
            )}
          </Grid>
        )}
      </Loaded>
      <Changelog
        title="Trades and dividends"
        b={b}
        rows={b.changelog.filter(e => e.type === 'event' && e.symbol === symbol)}
        onSaved={props.onSaved}
      />
      {(open === 'buy' || open === 'sell') && (
        <TradeDialog
          {...props}
          kind={open}
          start={{ stock: { symbol, name: a.name, currency: a.currency } }}
        />
      )}
      {open === 'edit' && <StockDialog {...props} asset={a} />}
      {open === 'prices' && <PricesDialog {...props} asset={a} />}
    </Stack>
  );
}

export default function StockPage() {
  const { id, symbol = '' } = useParams();
  const { data, error, reload } = usePoll<Basket>(`/baskets/${id}`, 60_000);
  return (
    <Loaded data={data} error={error}>
      {b => <Page key={`${b.id}/${symbol}`} b={b} symbol={symbol} reload={() => void reload()} />}
    </Loaded>
  );
}

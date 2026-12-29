import { Alert, Button, Grid, Link as MuiLink, Stack, Tab, Tabs, Typography } from '@mui/material';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { day, money, pct, points, qty, share, ticker, usePoll, whole, type Basket } from '../api';
import { Lines, MoneyLines, Pie } from '../Chart';
import { DataTable, Loaded, PageHead, Section, signColor, StatRow } from '../ui';
import { Changelog } from './Changelog';
import { AddDialog, BioDialog, MoneyDialog, TradeDialog, type Start } from './dialogs';
import Find from './Find';

type Open = { what: 'buy' | 'sell'; start?: Start } | { what: 'money' | 'bio' | 'add' };

const TABS = { overview: 'Overview', find: 'Find stocks', changelog: 'Changelog' };
type TabName = keyof typeof TABS;

function Page({ b, tab, reload }: { b: Basket; tab: TabName; reload: () => void }) {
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
  const unpriced = b.assets.filter(a => a.value == null).map(a => ticker(a.symbol));
  const old = b.assets.filter(a => a.price_old);
  const failed = [...b.assets, ...b.others.filter(a => !a.sold)].filter(a => a.prices_error);
  const late = b.assets.filter(a => a.prices_late && !a.prices_error);
  const named = (a: { symbol: string; name: string }) => (
    <>
      <MuiLink
        component={Link}
        to={`/baskets/${b.id}/stocks/${encodeURIComponent(a.symbol)}`}
        sx={{ fontWeight: 600 }}
      >
        {ticker(a.symbol)}
      </MuiLink>
      <br />
      {a.name}
    </>
  );
  return (
    <Stack spacing={3}>
      <PageHead
        title={b.name}
        parent={{ label: 'Baskets', to: '/baskets' }}
        note={`${b.currency}. Cash to invest: ${money(b.cash, b.currency)}`}
      >
        <Button
          variant={tab === 'find' ? 'outlined' : 'contained'}
          onClick={() => setOpen({ what: 'buy' })}
        >
          Record a buy
        </Button>
        <Button
          variant="outlined"
          disabled={b.assets.length === 0}
          onClick={() => setOpen({ what: 'sell' })}
        >
          Record a sale
        </Button>
        <Button onClick={() => setOpen({ what: 'money' })}>Capital or dividend</Button>
      </PageHead>
      <Stack direction="row" spacing={1} alignItems="baseline">
        <Typography variant="body2" sx={{ maxWidth: '80ch', whiteSpace: 'pre-wrap' }}>
          <b>Bio:</b> {b.bio || 'none yet'}
        </Typography>
        <Button size="small" onClick={() => setOpen({ what: 'bio' })}>
          Edit
        </Button>
      </Stack>
      <Tabs value={tab} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        {Object.entries(TABS).map(([k, label]) => (
          <Tab
            key={k}
            value={k}
            label={label}
            component={Link}
            to={`/baskets/${b.id}${k === 'overview' ? '' : `/${k}`}`}
          />
        ))}
      </Tabs>
      {tab === 'find' && (
        <Find
          b={b}
          onBuy={start => setOpen({ what: 'buy', start })}
          onBio={() => setOpen({ what: 'bio' })}
          onCapital={() => setOpen({ what: 'money' })}
          onAdded={reload}
        />
      )}
      {tab === 'overview' && (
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
              {ticker(j.symbol)} moved {pct(j.change)} on {day(j.day)}. If that was a split, record
              it under Capital or dividend, or the growth is wrong.
            </Alert>
          ))}
          {b.index_error && (
            <Alert severity="warning">
              No new figures for {b.index_label}: {b.index_error}
            </Alert>
          )}
          {b.since && (
            <>
              <StatRow
                stats={[
                  {
                    label: 'Growth',
                    value: pct(b.growth),
                    color: signColor(b.growth),
                    note: `since ${day(b.since)}`,
                  },
                  { label: `${b.index_label}, same time`, value: pct(b.index_growth) },
                  { label: 'Value', value: whole(b.value, b.currency) },
                  { label: 'Gain', value: whole(b.gain, b.currency), color: signColor(b.gain) },
                  { label: 'Capital put in', value: whole(b.capital, b.currency) },
                  {
                    label: 'Cash to invest',
                    value: whole(b.cash, b.currency),
                    note: b.cash_share == null ? undefined : `${share(b.cash_share)} of the basket`,
                  },
                  {
                    label: 'Unit price',
                    value: money(b.unit_price, b.currency),
                    note: `${qty(b.units)} units`,
                  },
                ]}
              />
              <Grid container spacing={3}>
                <Grid size={{ xs: 12, lg: 8 }}>
                  <Section title={`Growth against ${b.index_label}`} padded>
                    <Lines
                      rows={b.chart}
                      lines={[
                        { key: 'basket', label: b.name },
                        { key: 'index', label: b.index_label },
                      ]}
                      axis={String}
                      format={x => (x == null ? '—' : pct(x - 100))}
                    />
                    <Typography variant="caption" color="text.secondary">
                      Both start at 100. An index leaves out dividends, a fund that reinvests them
                      (VWRP) has them in, and the basket has those you record.
                    </Typography>
                  </Section>
                </Grid>
                <Grid size={{ xs: 12, lg: 4 }}>
                  <Section title="Allocation" padded>
                    <Pie
                      slices={b.allocation}
                      currency={b.currency}
                      empty="Appears once the basket has capital."
                    />
                  </Section>
                </Grid>
                <Grid size={12}>
                  <Section title="Capital and value" padded>
                    <MoneyLines
                      rows={b.chart}
                      against="capital"
                      label="Capital"
                      currency={b.currency}
                    />
                  </Section>
                </Grid>
              </Grid>
            </>
          )}
          <Section title="Stocks">
            <DataTable
              rows={b.assets}
              rowKey={s => s.symbol}
              empty="Nothing held. Find stocks for this basket, buy at your broker, then record the buy here."
              columns={[
                {
                  head: 'Stock',
                  cell: named,
                },
                { head: 'Share', num: true, cell: s => share(s.share) },
                { head: 'Quantity', num: true, cell: s => qty(s.quantity) },
                { head: 'Price', num: true, cell: s => money(s.price, b.currency) },
                { head: 'Cost', num: true, cell: s => money(s.cost, b.currency) },
                { head: 'Value', num: true, cell: s => money(s.value, b.currency) },
                {
                  head: 'Growth',
                  num: true,
                  bold: true,
                  color: s => signColor(s.growth),
                  cell: s => pct(s.growth),
                },
              ]}
            />
          </Section>
          {b.contributions.length > 0 && (
            <Section title="What each stock contributed">
              <DataTable
                rows={b.contributions}
                rowKey={c => c.symbol}
                empty=""
                columns={[
                  { head: 'Stock', cell: named },
                  {
                    head: 'Gain',
                    num: true,
                    color: c => signColor(c.gain),
                    cell: c => money(c.gain, b.currency),
                  },
                  {
                    head: 'Points of growth',
                    num: true,
                    bold: true,
                    color: c => signColor(c.points),
                    cell: c => points(c.points),
                  },
                  { head: 'Now', cell: c => (c.held ? 'Held' : 'Sold') },
                ]}
              />
              <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1.5 }}>
                With dividends, fees and what was sold. The points add up to the growth of{' '}
                {pct(b.growth)}.
              </Typography>
            </Section>
          )}
          <Section title="Not held">
            <DataTable
              rows={b.others}
              rowKey={a => a.symbol}
              empty="None. Add a stock here to follow its price before you buy."
              columns={[
                { head: 'Stock', cell: named },
                { head: 'Status', cell: a => (a.sold ? 'Sold' : 'Not bought yet') },
                { head: 'Price', num: true, cell: a => money(a.price, b.currency) },
              ]}
            />
            <Button size="small" sx={{ mx: 2, mb: 1 }} onClick={() => setOpen({ what: 'add' })}>
              Add a stock
            </Button>
          </Section>
        </>
      )}
      {tab === 'changelog' && (
        <Changelog title="Changelog" b={b} rows={b.changelog} onSaved={reload} />
      )}
      {(open?.what === 'buy' || open?.what === 'sell') && (
        <TradeDialog {...props} kind={open.what} start={open.start} />
      )}
      {open?.what === 'money' && <MoneyDialog {...props} />}
      {open?.what === 'bio' && <BioDialog {...props} />}
      {open?.what === 'add' && <AddDialog {...props} />}
    </Stack>
  );
}

export default function BasketPage({ tab }: { tab: TabName }) {
  const { id } = useParams();
  const { data, error, reload } = usePoll<Basket>(`/baskets/${id}`, 60_000);
  return (
    <Loaded data={data} error={error}>
      {b => <Page key={b.id} b={b} tab={tab} reload={() => void reload()} />}
    </Loaded>
  );
}

import { Button, Grid, Link as MuiLink, Typography } from '@mui/material';
import { Link } from 'react-router';
import { against, money, pct, points, qty, ticker, whole, type Basket, type Track } from '../api';
import { GrowthLines, MoneyLines, Pie } from '../Chart';
import { DataTable, Empty, Section, signColor, StatStrip } from '../ui';

/** How the basket did, and what did it. */
export default function Results({ b, onCapital }: { b: Basket; onCapital: () => void }) {
  if (!b.since)
    return (
      <Empty title="No results yet" action={<Button onClick={onCapital}>Add capital</Button>}>
        They start with the first capital in this basket.
      </Empty>
    );
  return (
    <>
      <StatStrip
        stats={[
          { label: 'Growth', value: pct(b.growth), color: signColor(b.growth) },
          { label: 'Gain', value: money(b.gain, b.currency), color: signColor(b.gain) },
          { label: 'Capital put in', value: whole(b.capital, b.currency) },
          {
            label: 'Unit price',
            value: money(b.unit_price, b.currency),
            note: `${qty(b.units)} units, for Wealth Atlas`,
          },
        ]}
      />
      <Grid container spacing={3}>
        <Grid size={{ xs: 12, lg: 8 }}>
          <Section
            title={b.indexes.length === 1 ? `Growth against ${b.indexes[0].name}` : 'Growth'}
            padded
          >
            <GrowthLines b={b} />
            {b.indexes.length > 0 && (
              <Typography variant="caption" color="text.secondary">
                All start at 100. An index leaves out dividends, a fund that reinvests them (VWRP)
                has them in, and the basket has those you record.
              </Typography>
            )}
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
              against={r => r.capital}
              label="Capital"
              currency={b.currency}
            />
          </Section>
        </Grid>
      </Grid>
      <Section title="Lately, a year, and the worst fall">
        <DataTable
          rows={b.track}
          rowKey={t => t.symbol}
          empty="Appears with the first capital."
          columns={[
            {
              head: 'Growth',
              bold: true,
              cell: t => b.indexes.find(i => i.symbol === t.symbol)?.name ?? b.name,
            },
            ...['Last 30 days', 'Last 90 days', 'Since the start'].map((head, i) => ({
              head,
              num: true,
              cell: (t: Track) => (
                <>
                  {pct(t.growth[i])}
                  <Typography variant="caption" component="div" color="text.secondary">
                    {against(t.ahead[i])}
                  </Typography>
                </>
              ),
            })),
            { head: 'IRR, a year', num: true, bold: true, cell: t => pct(t.irr) },
            { head: 'Worst fall', num: true, cell: t => pct(t.worst_fall) },
          ]}
        />
        <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1.5 }}>
          The IRR is the return of a year, by when your money came and went; an index is given the
          same money on the same days. It shows after 180 days: before that, a few good weeks would
          look like a fortune. The worst fall is from the highest close to the lowest after it,
          since the start. Cash in the basket makes it smaller, and growth too.
        </Typography>
      </Section>
      <Grid container spacing={3}>
        {(
          [
            ['By sector', b.by_sector],
            ['By currency of the market', b.by_currency],
          ] as const
        ).map(([title, slices]) => (
          <Grid key={title} size={{ xs: 12, md: 6 }}>
            <Section title={title} padded>
              <Pie
                slices={slices}
                currency={b.currency}
                empty="Appears once the basket has capital."
              />
            </Section>
          </Grid>
        ))}
      </Grid>
      <Section title="What each stock contributed">
        <DataTable
          rows={b.contributions}
          rowKey={c => c.symbol}
          empty="Nothing was bought yet."
          columns={[
            {
              head: 'Stock',
              cell: c => (
                <>
                  <MuiLink
                    component={Link}
                    to={`/baskets/${b.id}/stocks/${encodeURIComponent(c.symbol)}`}
                    sx={{ fontWeight: 600 }}
                  >
                    {ticker(c.symbol)}
                  </MuiLink>
                  <br />
                  {c.name}
                </>
              ),
            },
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
          With dividends, fees and what was sold. The points add up to the growth of {pct(b.growth)}
          .
        </Typography>
      </Section>
    </>
  );
}

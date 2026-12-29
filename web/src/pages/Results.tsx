import { Button, Grid, Link as MuiLink, Typography } from '@mui/material';
import { Link } from 'react-router';
import { money, pct, points, qty, ticker, whole, type Basket } from '../api';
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

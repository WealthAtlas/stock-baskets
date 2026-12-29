import { Typography, useTheme } from '@mui/material';
import { LineChart, PieChart } from '@mui/x-charts';
import { compact, day, share, tick, whole, type Slice } from './api';
import { chartColors } from './theme';

/** Lines over time. A day with an unknown value is a gap, never 0. */
export function Lines<T extends { day: string }>({
  rows,
  lines,
  axis,
  format,
}: {
  rows: T[];
  /** the first is the one that matters */
  lines: { key: keyof T & string; label: string }[];
  /** the numbers beside the chart; the tooltip has `format` */
  axis: (x: number) => string;
  format: (x: number | null) => string;
}) {
  const { palette } = useTheme();
  const colors = [palette.primary.main, palette.secondary.main];
  if (rows.length < 2)
    return (
      <Typography variant="body2" color="text.secondary">
        The chart starts on the second day with a price.
      </Typography>
    );
  return (
    <LineChart
      height={300}
      hideLegend={lines.length === 1}
      margin={{ right: 24 }}
      grid={{ horizontal: true }}
      xAxis={[
        {
          data: rows.map(r => new Date(`${r.day}T00:00:00Z`)),
          scaleType: 'utc',
          height: 32, // the default is too low for Manrope, and every label vanishes
          tickNumber: 6,
          valueFormatter: (d: Date, { location }) =>
            location === 'tick' ? tick(d.toISOString()) : day(d.toISOString()),
        },
      ]}
      yAxis={[{ width: 64, valueFormatter: axis, domainLimit: 'nice' }]}
      series={lines.map((l, i) => ({
        data: rows.map(r => r[l.key] as number | null),
        label: l.label,
        color: colors[i],
        showMark: false,
        curve: 'linear' as const,
        valueFormatter: format,
      }))}
    />
  );
}

/** Capital against value: a basket, all of them, or one stock at its cost. */
export function MoneyLines<T extends { day: string; value: number | null }>({
  rows,
  against,
  label,
  currency,
}: {
  rows: T[];
  against: keyof T & string;
  label: string;
  currency: string;
}) {
  return (
    <Lines
      rows={rows}
      lines={[
        { key: 'value', label: 'Value' },
        { key: against, label },
      ]}
      axis={x => compact(x, currency)}
      format={x => whole(x, currency)}
    />
  );
}

/** Parts of a whole. Null: a value is unknown, so that no share is known. */
export function Pie({
  slices,
  currency,
  empty,
}: {
  slices: Slice[] | null;
  currency: string;
  empty: string;
}) {
  const colors = chartColors(useTheme());
  if (!slices?.length)
    return (
      <Typography variant="body2" color="text.secondary">
        {slices ? empty : 'Unknown until every stock has a price.'}
      </Typography>
    );
  return (
    <PieChart
      height={300}
      colors={colors}
      series={[
        {
          innerRadius: 56,
          outerRadius: 96,
          paddingAngle: 1,
          cornerRadius: 4,
          data: slices.map(s => ({
            id: s.name,
            value: s.value,
            label: at => (at === 'legend' ? `${s.name} ${share(s.share)}` : s.name),
          })),
          valueFormatter: (_, { dataIndex }) =>
            `${whole(slices[dataIndex].value, currency)}, ${share(slices[dataIndex].share)}`,
        },
      ]}
      slotProps={{
        legend: { direction: 'horizontal', position: { vertical: 'bottom', horizontal: 'center' } },
      }}
    />
  );
}

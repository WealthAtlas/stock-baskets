import { Button, Grid, Link as MuiLink, Stack } from '@mui/material';
import { Link } from 'react-router';
import { day, pct, usePoll, whole, type OnDashboard } from '../api';
import { Lines } from '../Chart';
import { Empty, Loaded, PageHead, Section, signColor, Stat } from '../ui';

function BasketCard({ b }: { b: OnDashboard }) {
  return (
    <Section
      title={
        <MuiLink component={Link} to={`/baskets/${b.id}`}>
          {b.name}
        </MuiLink>
      }
      padded
    >
      <Stack spacing={2}>
        <Stack direction="row" columnGap={4} rowGap={2} flexWrap="wrap" alignItems="flex-end">
          <Stat
            size="h2"
            label="Growth"
            value={pct(b.growth)}
            color={signColor(b.growth)}
            note={b.since ? `since ${day(b.since)}` : 'no capital yet'}
          />
          <Stat label={`${b.index_label}, same time`} value={pct(b.index_growth)} />
        </Stack>
        <Stack direction="row" columnGap={4} rowGap={2} flexWrap="wrap">
          <Stat
            label="Value"
            value={whole(b.value, b.currency)}
            note={b.value == null ? 'a stock has no price' : undefined}
          />
          <Stat label="Gain" value={whole(b.gain, b.currency)} color={signColor(b.gain)} />
          <Stat label="Cash to invest" value={whole(b.cash, b.currency)} />
        </Stack>
        <Lines
          rows={b.chart}
          lines={[
            { key: 'basket', label: b.name },
            { key: 'index', label: b.index_label },
          ]}
          axis={String}
          format={x => (x == null ? '—' : pct(x - 100))}
        />
      </Stack>
    </Section>
  );
}

/** Each basket against its own index. They are never added up: the user judges baskets, not a total. */
export default function Dashboard() {
  const { data, error } = usePoll<OnDashboard[]>('/dashboard', 60_000);
  return (
    <Stack spacing={3}>
      <PageHead title="Dashboard" />
      <Loaded data={data} error={error}>
        {baskets =>
          baskets.length ? (
            <Grid container spacing={3}>
              {baskets.map(b => (
                <Grid key={b.id} size={{ xs: 12, lg: 6 }}>
                  <BasketCard b={b} />
                </Grid>
              ))}
            </Grid>
          ) : (
            <Empty
              title="No baskets yet"
              action={
                <Button variant="contained" component={Link} to="/baskets">
                  Go to baskets
                </Button>
              }
            >
              Create one with a bio, and its growth against its index appears here.
            </Empty>
          )
        }
      </Loaded>
    </Stack>
  );
}

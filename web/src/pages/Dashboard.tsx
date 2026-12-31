import { Alert, Button, Grid, Link as MuiLink, Stack } from '@mui/material';
import { Link } from 'react-router';
import { against, day, pct, usePoll, whole, type OnDashboard } from '../api';
import { GrowthLines } from '../Chart';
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
        {b.late && (
          <Alert severity="warning">
            A look at this basket is overdue, so alerts may be missing. See the Logs page.
          </Alert>
        )}
        <Stack direction="row" columnGap={4} rowGap={2} flexWrap="wrap" alignItems="flex-end">
          <Stat
            size="h2"
            label="Growth"
            value={pct(b.growth)}
            color={signColor(b.growth)}
            note={b.since ? `since ${day(b.since)}` : 'no capital yet'}
          />
          {b.indexes.map(i => (
            <Stat
              key={i.symbol}
              label={`${i.name}, same time`}
              value={pct(i.growth)}
              note={against(i.ahead)}
            />
          ))}
        </Stack>
        <Stack direction="row" columnGap={4} rowGap={2} flexWrap="wrap">
          <Stat
            label="Value"
            value={whole(b.value, b.currency)}
            note={b.value == null ? 'a stock has no price' : undefined}
          />
          <Stat label="Gain" value={whole(b.gain, b.currency)} color={signColor(b.gain)} />
          <Stat label="Cash to invest" value={whole(b.cash, b.currency)} />
          <Stat
            label="To do"
            value={
              <MuiLink component={Link} to={`/baskets/${b.id}`}>
                {b.to_do || 'Nothing'}
              </MuiLink>
            }
          />
          <Stat
            label="Alerts"
            value={
              <MuiLink component={Link} to={`/baskets/${b.id}/alerts`}>
                {b.alerts || 'None'}
              </MuiLink>
            }
          />
        </Stack>
        <GrowthLines b={b} />
      </Stack>
    </Section>
  );
}

/** Each basket against its own indexes. They are never added up: the user judges baskets, not a total. */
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
              Create one with a bio, and its growth appears here.
            </Empty>
          )
        }
      </Loaded>
    </Stack>
  );
}

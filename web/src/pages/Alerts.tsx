import { Alert, Box, Card, Link as MuiLink, Stack, Typography } from '@mui/material';
import { Link } from 'react-router';
import { day, moment, usePoll, VERDICT, type AlertRow, type Alerts as Data } from '../api';
import { DataTable, Empty, Loaded, PageHead, type Column } from '../ui';

/** on one line: the reason takes the room that is left */
const line = (text: string) => (
  <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
    {text}
  </Box>
);

const COLUMNS: Column<AlertRow>[] = [
  { head: 'When', cell: a => line(moment(a.at)) },
  { head: 'Do', bold: true, cell: a => line(VERDICT[a.verdict]) },
  {
    head: 'Stock',
    cell: a => (
      <>
        <MuiLink
          component={Link}
          to={`/baskets/${a.basket_id}/stocks/${encodeURIComponent(a.symbol)}`}
        >
          {a.symbol}
        </MuiLink>
        <br />
        {a.name}
      </>
    ),
  },
  {
    head: 'Basket',
    cell: a => (
      <MuiLink component={Link} to={`/baskets/${a.basket_id}`}>
        {a.basket}
      </MuiLink>
    ),
  },
  { head: 'Why', cell: a => <Box sx={{ minWidth: 240 }}>{a.text}</Box> },
  { head: 'State', cell: a => line(a.gone ? `Over since ${day(a.gone)}` : 'To do') },
  { head: 'To your phone', cell: a => line(a.sent ? moment(a.sent) : 'Not sent') },
];

/** Everything the app told the user, once for each cause. */
export default function Alerts() {
  const { data, error } = usePoll<Data>('/alerts', 60_000);
  return (
    <Stack spacing={3}>
      <PageHead
        title="Alerts"
        note="What was new under To do of a basket. Each cause is told once, until it is over."
      />
      <Loaded data={data} error={error}>
        {d => (
          <>
            {d.late && (
              <Alert severity="warning">
                A look at your baskets is overdue, so alerts may be missing. See the Logs page.
              </Alert>
            )}
            {!d.phone && (
              <Alert severity="info">
                Alerts are shown only here. <Link to="/settings">Turn them on for your phone</Link>
              </Alert>
            )}
            <Typography variant="body2" color="text.secondary">
              {d.checked ? `Last look: ${moment(d.checked)}` : 'Not looked yet'}
            </Typography>
            {d.rows.length ? (
              <Card sx={{ overflowX: 'auto' }}>
                <DataTable columns={COLUMNS} rows={d.rows} rowKey={a => a.id} empty="" />
              </Card>
            ) : (
              <Empty title="No alerts yet">
                One appears here when a stock is to be sold, trimmed, looked at or bought.
              </Empty>
            )}
          </>
        )}
      </Loaded>
    </Stack>
  );
}

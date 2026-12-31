import { Alert, Box, Button, Card, Link as MuiLink, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { Link } from 'react-router';
import { day, moment, usePoll, VERDICT, type AlertRow, type Alerts as Data } from '../api';
import { DataTable, Empty, Loaded, type Column } from '../ui';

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
  { head: 'Why', cell: a => <Box sx={{ minWidth: 240 }}>{a.text}</Box> },
  { head: 'State', cell: a => line(a.gone ? `Over since ${day(a.gone)}` : 'To do') },
];

/** Sales and sell prices as notifications of this Mac. The browser asks only after a click. */
function Notifications() {
  const [is, setIs] = useState(() =>
    typeof Notification === 'undefined' ? 'denied' : Notification.permission
  );
  if (is === 'granted')
    return (
      <Typography variant="body2" color="text.secondary">
        A sale, and a stock under its sell price, are also shown as a notification while the app is
        open in a tab.
      </Typography>
    );
  return (
    <Alert
      severity="info"
      action={
        is === 'default' && (
          <Button size="small" onClick={() => void Notification.requestPermission().then(setIs)}>
            Allow notifications
          </Button>
        )
      }
    >
      {is === 'default'
        ? 'A sale, and a stock under its sell price, can also be shown as a notification of this Mac.'
        : 'This browser blocks notifications of this site, so alerts are only shown here. Allow them in its site settings.'}
    </Alert>
  );
}

/** Everything the app told the user about a basket, once for each cause. */
export default function Alerts({ id }: { id: number }) {
  const { data, error } = usePoll<Data>(`/baskets/${id}/alerts`, 60_000);
  return (
    <Loaded data={data} error={error}>
      {d => (
        <Stack spacing={3}>
          {d.late && (
            <Alert severity="warning">
              A look at this basket is overdue, so alerts may be missing. See the Logs page.
            </Alert>
          )}
          {d.tells && <Notifications />}
          <Typography variant="body2" color="text.secondary">
            What was new under What to do. Each cause is told once, until it is over.{' '}
            {d.checked ? `Last look: ${moment(d.checked)}.` : 'Not looked yet.'}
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
        </Stack>
      )}
    </Loaded>
  );
}

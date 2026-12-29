import { Button, Link as MuiLink, MenuItem, Paper, Stack } from '@mui/material';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { day, money, pct, usePoll, usePost, type Country, type Summary } from '../api';
import { DataTable, Field, FormDialog, Loaded, PageHead, signColor } from '../ui';

function NewBasket({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const { data: countries } = usePoll<Country[]>('/countries', 3_600_000);
  const { busy, err, post } = usePost();
  const [x, setX] = useState({ name: '', country: '', goal: '' });
  const set = (k: keyof typeof x) => (e: { target: { value: string } }) =>
    setX({ ...x, [k]: e.target.value });
  const save = async () => {
    const made = await post<{ id: number }>('/baskets', x);
    if (made) void nav(`/baskets/${made.id}`);
  };
  return (
    <FormDialog
      title="New basket"
      action="Create basket"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
    >
      <Field label="Name" value={x.name} onChange={set('name')} required autoFocus />
      <Field
        select
        label="Country"
        value={x.country}
        onChange={set('country')}
        required
        helperText="It sets the exchange, the currency and the index to compare with. It can't be changed later."
      >
        {(countries ?? []).map(c => (
          <MenuItem key={c.code} value={c.code}>
            {c.label}, {c.currency}
          </MenuItem>
        ))}
      </Field>
      <Field
        label="Goal"
        value={x.goal}
        onChange={set('goal')}
        multiline
        minRows={3}
        helperText="What it is after, how long to hold, what to avoid."
      />
    </FormDialog>
  );
}

export default function Baskets() {
  const { data, error } = usePoll<Summary[]>('/baskets', 60_000);
  const [adding, setAdding] = useState(false);
  return (
    <Stack spacing={3}>
      <PageHead title="Baskets">
        <Button variant="contained" onClick={() => setAdding(true)}>
          New basket
        </Button>
      </PageHead>
      <Loaded data={data} error={error}>
        {baskets => (
          <Paper sx={{ overflowX: 'auto' }}>
            <DataTable
              rows={baskets}
              rowKey={b => b.id}
              empty="No baskets yet. Create one, then record what you bought."
              columns={[
                {
                  head: 'Basket',
                  bold: true,
                  cell: b => (
                    <MuiLink component={Link} to={`/baskets/${b.id}`}>
                      {b.name}
                    </MuiLink>
                  ),
                },
                { head: 'Country', cell: b => b.country_label },
                { head: 'Value', num: true, cell: b => money(b.value, b.currency) },
                {
                  head: 'Growth',
                  num: true,
                  bold: true,
                  color: b => signColor(b.growth),
                  cell: b => pct(b.growth),
                },
                {
                  head: 'Index, same time',
                  num: true,
                  cell: b => `${b.index_label} ${pct(b.index_growth)}`,
                },
                { head: 'Since', num: true, cell: b => day(b.since) },
              ]}
            />
          </Paper>
        )}
      </Loaded>
      {adding && <NewBasket onClose={() => setAdding(false)} />}
    </Stack>
  );
}

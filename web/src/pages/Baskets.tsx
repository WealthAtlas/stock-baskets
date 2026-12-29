import { Button, Card, Link as MuiLink, MenuItem, Stack } from '@mui/material';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { day, money, pct, usePoll, usePost, type Currency, type Summary } from '../api';
import { DataTable, Field, FormDialog, Loaded, PageHead, signColor } from '../ui';

function NewBasket({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const { data: currencies } = usePoll<Currency[]>('/currencies', 3_600_000);
  const { busy, err, post } = usePost();
  const [x, setX] = useState({ name: '', currency: '', bio: '' });
  const set = (k: keyof typeof x) => (e: { target: { value: string } }) =>
    setX({ ...x, [k]: e.target.value });
  const save = async () => {
    const made = await post<{ id: number }>('/baskets', x);
    // with a bio, the next step is to find stocks for it
    if (made) void nav(`/baskets/${made.id}${x.bio.trim() ? '/find' : ''}`);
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
        label="Currency"
        value={x.currency}
        onChange={set('currency')}
        required
        helperText="It also sets the market to search and the index to compare with. It can't be changed later."
      >
        {(currencies ?? []).map(c => (
          <MenuItem key={c.code} value={c.code}>
            {c.code}, {c.label}
          </MenuItem>
        ))}
      </Field>
      <Field
        label="Bio"
        value={x.bio}
        onChange={set('bio')}
        multiline
        minRows={3}
        helperText="What it is after, how long to hold, what to avoid. Claude finds the stocks from this."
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
          <Card sx={{ overflowX: 'auto' }}>
            <DataTable
              rows={baskets}
              rowKey={b => b.id}
              empty="No baskets yet. Create one with a bio, and the app finds stocks for it."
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
                { head: 'Currency', cell: b => b.currency },
                { head: 'Capital', num: true, cell: b => money(b.capital, b.currency) },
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
          </Card>
        )}
      </Loaded>
      {adding && <NewBasket onClose={() => setAdding(false)} />}
    </Stack>
  );
}

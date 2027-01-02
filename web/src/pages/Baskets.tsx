import { Button, Card, Link as MuiLink, MenuItem, Stack } from '@mui/material';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { day, money, pct, usePoll, usePost, type Currency, type Found, type Summary } from '../api';
import { MarketsAndIndex } from '../MarketsAndIndex';
import { DataTable, Field, FormDialog, Loaded, PageHead, signColor } from '../ui';

function NewBasket({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const { data: currencies } = usePoll<Currency[]>('/currencies', 3_600_000);
  const { busy, err, post } = usePost();
  const [x, setX] = useState({ name: '', currency: '', bio: '' });
  const [markets, setMarkets] = useState<string[]>([]);
  const [indexes, setIndexes] = useState<Found[]>([]);
  const set = (k: keyof typeof x) => (e: { target: { value: string } }) =>
    setX({ ...x, [k]: e.target.value });
  const save = async () => {
    const made = await post<{ id: number }>('/baskets', {
      ...x,
      markets,
      indexes: indexes.map(i => i.symbol),
    });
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
        onChange={e => {
          const code = e.target.value;
          setX({ ...x, currency: code });
          const start = currencies?.find(c => c.code === code);
          setMarkets(start?.markets ?? []);
          setIndexes(start ? [start.index] : []);
        }}
        required
        helperText="Of the money you invest. It can't be changed later."
      >
        {(currencies ?? []).map(c => (
          <MenuItem key={c.code} value={c.code}>
            {c.code}, {c.label}
          </MenuItem>
        ))}
      </Field>
      {x.currency && (
        <MarketsAndIndex
          currency={x.currency}
          markets={markets}
          onMarkets={setMarkets}
          indexes={indexes}
          onIndexes={setIndexes}
        />
      )}
      <Field
        label="Bio"
        value={x.bio}
        onChange={set('bio')}
        multiline
        minRows={3}
        helperText="What it is after, how long to hold, what to avoid, and how much you could stand to lose. Claude finds the stocks from this, and aims for the highest return that the risk allows."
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
                { head: 'To do', num: true, bold: true, cell: b => b.to_do || 'nothing' },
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
                  head: 'Compared with, same time',
                  num: true,
                  cell: b =>
                    b.indexes.length
                      ? b.indexes.map(i => (
                          <div key={i.symbol}>
                            {i.name} {pct(i.growth)}
                          </div>
                        ))
                      : '—',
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

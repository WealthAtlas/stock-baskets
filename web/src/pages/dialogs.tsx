import {
  Alert,
  Button,
  Checkbox,
  FormControlLabel,
  MenuItem,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  api,
  day,
  money,
  num,
  qty,
  ticker,
  usePost,
  type Asset,
  type Basket,
  type BasketEvent,
  type Found,
} from '../api';
import { MarketsAndIndex } from '../MarketsAndIndex';
import { StockPicker } from '../StockPicker';
import { Field, FormDialog, NUMBER, SELECT } from '../ui';

interface Props {
  basket: Basket;
  /** after saving: read the basket again */
  onSaved: () => void;
  onClose: () => void;
}

type Change = { target: { value: string } };

/** Every stock of the basket, held or not. */
const all = (b: Basket): Asset[] => [...b.assets, ...b.others];

/** Shown when a buy costs more than the cash in the basket. */
function AddCapital({
  missing,
  currency,
  checked,
  onChange,
}: {
  missing: number | null;
  currency: string;
  checked: boolean;
  onChange: (yes: boolean) => void;
}) {
  if (missing == null && !checked) return null;
  return (
    <FormControlLabel
      control={<Checkbox checked={checked} onChange={(_, yes) => onChange(yes)} />}
      label={
        missing == null
          ? 'Also add the missing capital'
          : `Also add the missing ${money(missing, currency)} as capital`
      }
    />
  );
}

/** What a trade starts with, to be corrected to what was really paid. */
export interface Start {
  stock: Found;
  quantity?: string;
  price?: string;
  note?: string;
}

/** Records a buy or a sale that was made at the broker. A stock that is new to the basket is added with its first buy. */
export function TradeDialog({
  basket: b,
  kind,
  start,
  onSaved,
  onClose,
}: Props & { kind: 'buy' | 'sell'; start?: Start }) {
  const { busy, err, missing, post } = usePost();
  const buy = kind === 'buy';
  const [stock, setStock] = useState<Found | null>(start?.stock ?? null);
  const [x, setX] = useState({
    day: b.today,
    quantity: start?.quantity ?? '',
    price: start?.price ?? '',
    fees: '',
    total: '',
  });
  /** the broker charges it in the basket's currency, at its own rate */
  const foreign = Boolean(stock?.currency && stock.currency !== b.currency);
  const [note, setNote] = useState(start?.note ?? '');
  const [add, setAdd] = useState(false);
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: Change) => setX({ ...x, [k]: e.target.value }),
  });
  const save = async () => {
    const saved = await post(`/baskets/${b.id}/trades`, {
      day: x.day,
      symbol: stock?.symbol ?? '',
      kind,
      note,
      quantity: num(x.quantity),
      ...(foreign ? { total: num(x.total) } : { price: num(x.price), fees: num(x.fees) ?? 0 }),
      add_capital: buy && add,
    });
    if (saved) onSaved();
  };
  return (
    <FormDialog
      title={buy ? 'Record a buy' : 'Record a sale'}
      action={buy ? 'Save buy' : 'Save sale'}
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
    >
      {buy && <Typography variant="body2">Cash to invest: {money(b.cash, b.currency)}</Typography>}
      <Stack direction="row" spacing={2}>
        {buy ? (
          <StockPicker
            currency={b.currency}
            markets={b.markets}
            value={stock}
            onChange={setStock}
            known={all(b)}
            autoFocus={!start}
          />
        ) : (
          <Field
            select
            label="Stock"
            required
            slotProps={SELECT}
            value={stock?.symbol ?? ''}
            onChange={e => setStock(b.assets.find(a => a.symbol === e.target.value) ?? null)}
          >
            <option value="">Choose</option>
            {b.assets.map(a => (
              <option key={a.symbol} value={a.symbol}>
                {ticker(a.symbol)}, {qty(a.quantity)} held
              </option>
            ))}
          </Field>
        )}
        <Field label="Day" type="date" required {...field('day')} />
      </Stack>
      <Stack direction="row" spacing={2}>
        <Field label="Quantity" required slotProps={NUMBER} {...field('quantity')} />
        {foreign ? (
          <Field
            label={`Total ${buy ? 'paid' : 'received'} (${b.currency})`}
            required
            slotProps={NUMBER}
            helperText="What the broker shows, with fees and currency exchange"
            {...field('total')}
          />
        ) : (
          <>
            <Field
              label={`Price each (${b.currency})`}
              required
              slotProps={NUMBER}
              {...field('price')}
            />
            <Field label={`Fees (${b.currency})`} slotProps={NUMBER} {...field('fees')} />
          </>
        )}
      </Stack>
      <Field
        label="Why"
        value={note}
        onChange={e => setNote(e.target.value)}
        multiline
        helperText="Stays in the changelog. Claude reads it at each scan and searches the web on it, so leave out quantities and amounts."
      />
      <AddCapital missing={missing} currency={b.currency} checked={add} onChange={setAdd} />
    </FormDialog>
  );
}

const MONEY = {
  money_in: 'Add capital',
  money_out: 'Take out',
  dividend: 'Dividend',
  split: 'Split',
};

export function MoneyDialog({ basket: b, onSaved, onClose }: Props) {
  const { busy, err, post } = usePost();
  const [kind, setKind] = useState<keyof typeof MONEY>('money_in');
  const [x, setX] = useState({ day: b.today, amount: '', ratio: '', symbol: '', note: '' });
  const split = kind === 'split';
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: Change) => setX({ ...x, [k]: e.target.value }),
  });
  const save = async () => {
    const body = split
      ? { ...x, kind, amount: 0, ratio: num(x.ratio) }
      : { ...x, kind, amount: num(x.amount), ratio: 0 };
    if (await post(`/baskets/${b.id}/money`, body)) onSaved();
  };
  return (
    <FormDialog
      title="Capital, dividend or split"
      action={kind === 'money_in' || kind === 'money_out' ? 'Save capital' : `Save ${kind}`}
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
    >
      <ToggleButtonGroup
        exclusive
        size="small"
        value={kind}
        aria-label="What happened"
        onChange={(_, k: keyof typeof MONEY | null) => k && setKind(k)}
      >
        {Object.entries(MONEY).map(([k, label]) => (
          <ToggleButton key={k} value={k}>
            {label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {kind === 'money_out' && (
        <Typography variant="body2">
          Cash you can take out: {money(b.cash, b.currency)}. Record a sale first to take out more.
        </Typography>
      )}
      {split && (
        <Typography variant="body2">
          Only for a split that the price script did not report. The changelog shows those it did.
        </Typography>
      )}
      {(kind === 'dividend' || split) && (
        <Field
          select
          label={split ? 'Stock' : 'Paid by'}
          required
          slotProps={SELECT}
          {...field('symbol')}
        >
          <option value="">Choose</option>
          {all(b).map(a => (
            <option key={a.symbol} value={a.symbol}>
              {ticker(a.symbol)}
            </option>
          ))}
        </Field>
      )}
      <Stack direction="row" spacing={2}>
        {split ? (
          <Field label="Each share became" required slotProps={NUMBER} {...field('ratio')} />
        ) : (
          <Field
            label={`Amount (${b.currency})`}
            required
            slotProps={NUMBER}
            {...field('amount')}
          />
        )}
        <Field label="Day" type="date" required {...field('day')} />
      </Stack>
      <Field label="Why" multiline {...field('note')} />
    </FormDialog>
  );
}

/** Corrects a mistake in the changelog, or takes the entry out. */
export function EventDialog({
  basket: b,
  event: e,
  onSaved,
  onClose,
}: Props & { event: BasketEvent }) {
  const { busy, err, missing, post } = usePost();
  const [add, setAdd] = useState(false);
  const [x, setX] = useState({
    day: e.day,
    quantity: String(e.quantity),
    amount: String(e.amount),
    note: e.note,
  });
  const [sure, setSure] = useState(false);
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (c: Change) => setX({ ...x, [k]: c.target.value }),
  });
  const path = `/baskets/${b.id}/events/${e.id}`;
  const trade = e.kind === 'buy' || e.kind === 'sell';
  const split = e.kind === 'split';
  const save = async () => {
    const body = { ...x, quantity: num(x.quantity) ?? 0, amount: num(x.amount), add_capital: add };
    if (await post(path, body)) onSaved();
  };
  const remove = async () => {
    if (!sure) return setSure(true);
    if (await post(path, undefined, 'DELETE')) onSaved();
  };
  return (
    <FormDialog
      title={`Correct this entry${e.symbol && `: ${ticker(e.symbol)}`}`}
      action="Save correction"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
      extra={
        <Button color="error" onClick={remove} disabled={busy}>
          {sure ? 'Yes, delete it' : 'Delete entry'}
        </Button>
      }
    >
      {sure && (
        <Alert severity="warning">
          Delete only what never happened. A sale is recorded with Sell, not by deleting the buy.
        </Alert>
      )}
      <Stack direction="row" spacing={2}>
        <Field label="Day" type="date" required {...field('day')} />
        {(trade || split) && (
          <Field
            label={split ? 'Each share became' : 'Quantity'}
            required
            slotProps={NUMBER}
            {...field('quantity')}
          />
        )}
        {!split && (
          <Field
            label={trade ? `Total with fees (${b.currency})` : `Amount (${b.currency})`}
            required
            slotProps={NUMBER}
            {...field('amount')}
          />
        )}
      </Stack>
      <Field label="Why" multiline {...field('note')} />
      <AddCapital missing={missing} currency={b.currency} checked={add} onChange={setAdd} />
    </FormDialog>
  );
}

/** Name, bio, markets and indexes; or deletes the whole basket. */
export function BioDialog({ basket: b, onSaved, onClose }: Props) {
  const nav = useNavigate();
  const [sure, setSure] = useState(false);
  const { busy, err, post } = usePost();
  const [x, setX] = useState({ name: b.name, bio: b.bio, note: '' });
  const [markets, setMarkets] = useState(b.markets);
  const [indexes, setIndexes] = useState<Found[]>(b.indexes);
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: Change) => setX({ ...x, [k]: e.target.value }),
  });
  const save = async () => {
    const body = { ...x, markets, indexes: indexes.map(i => i.symbol) };
    if (await post(`/baskets/${b.id}`, body)) onSaved();
  };
  const remove = async () => {
    if (!sure) return setSure(true);
    if (await post(`/baskets/${b.id}`, undefined, 'DELETE')) void nav('/');
  };
  return (
    <FormDialog
      title="Edit the basket"
      action="Save basket"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
      extra={
        <Button color="error" onClick={remove} disabled={busy}>
          {sure ? 'Yes, delete it' : 'Delete basket'}
        </Button>
      }
    >
      {sure && (
        <Alert severity="warning">
          This deletes {b.name} with its stocks, trades, changelog and scans. It can&apos;t be
          undone.
        </Alert>
      )}
      <Field label="Name" required {...field('name')} />
      <Field
        label="Bio"
        multiline
        minRows={3}
        {...field('bio')}
        helperText="Say how much you could stand to lose: Claude aims for the highest return that this allows."
      />
      {x.bio.trim() !== b.bio && <Field label="Why the bio changed" multiline {...field('note')} />}
      <MarketsAndIndex
        currency={b.currency}
        markets={markets}
        onMarkets={setMarkets}
        indexes={indexes}
        onIndexes={setIndexes}
      />
    </FormDialog>
  );
}

interface Tried {
  name: string;
  prices: Record<string, number>;
}

/** Adds a stock without buying it. */
export function AddDialog({ basket: b, onSaved, onClose }: Props) {
  const { busy, err, post } = usePost();
  const [stock, setStock] = useState<Found | null>(null);
  const save = async () => {
    if (await post(`/baskets/${b.id}/assets`, { symbol: stock?.symbol, name: stock?.name }))
      onSaved();
  };
  return (
    <FormDialog
      title="Add a stock"
      action="Add stock"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
    >
      <Typography variant="body2">
        To follow its price before you buy. Record a buy adds its stock by itself.
      </Typography>
      <StockPicker
        currency={b.currency}
        markets={b.markets}
        value={stock}
        onChange={setStock}
        autoFocus
      />
    </FormDialog>
  );
}

/** The name of a stock and where its price comes from; or takes out one that was never bought. */
export function StockDialog({ basket: b, asset, onSaved, onClose }: Props & { asset: Asset }) {
  const { busy, err, post } = usePost();
  const [x, setX] = useState({ name: asset.name, script: asset.script });
  const [templates, setTemplates] = useState<{ name: string; about: string; script: string }[]>([]);
  const [template, setTemplate] = useState(asset.script ? 'own' : 'none');
  const [tried, setTried] = useState<{ ok?: Tried; error?: string } | null>(null);
  const [trying, setTrying] = useState(false);
  const symbol = asset.symbol;
  const path = `/baskets/${b.id}/assets/${encodeURIComponent(symbol)}`;
  const bought = b.changelog.some(e => e.type === 'event' && e.symbol === symbol);
  useEffect(() => {
    let current = true; // a late answer for an earlier symbol is dropped
    const query = `currency=${b.currency}&symbol=${encodeURIComponent(symbol)}`;
    api<typeof templates>(`/templates?${query}`).then(
      found => {
        if (!current) return;
        setTemplates(found);
        const now = found.find(t => t.script.trim() === asset.script.trim());
        if (now) setTemplate(now.name);
      },
      () => undefined // without templates a script can still be typed
    );
    return () => {
      current = false;
    };
  }, [b.currency, symbol, asset.script]);
  const chosen = templates.find(t => t.name === template);
  const script = chosen ? chosen.script : template === 'none' ? '' : x.script;
  const attempt = async () => {
    setTrying(true);
    setTried(null);
    try {
      const ok = await api<Tried>('/scripts/try', { script, currency: b.currency });
      setTried({ ok });
    } catch (e) {
      setTried({ error: (e as Error).message });
    } finally {
      setTrying(false);
    }
  };
  const last = Object.entries(tried?.ok?.prices ?? {})
    .sort()
    .at(-1);
  const save = async () => {
    if (await post(path, { name: x.name, script })) onSaved();
  };
  const remove = async () => {
    if (await post(path, undefined, 'DELETE')) onSaved();
  };
  return (
    <FormDialog
      title={`Edit ${ticker(symbol)}`}
      action="Save stock"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
      extra={
        !bought && (
          <Button color="error" onClick={remove} disabled={busy}>
            Remove from basket
          </Button>
        )
      }
    >
      <Field label="Name" value={x.name} onChange={e => setX({ ...x, name: e.target.value })} />
      <Field
        select
        label="Price from"
        value={template}
        onChange={e => {
          if (e.target.value === 'own') setX({ ...x, script });
          setTemplate(e.target.value);
          setTried(null);
        }}
      >
        {templates.map(t => (
          <MenuItem key={t.name} value={t.name} sx={{ whiteSpace: 'normal' }}>
            {t.about}
          </MenuItem>
        ))}
        <MenuItem value="own">My own script</MenuItem>
        <MenuItem value="none">No script, I upload prices</MenuItem>
      </Field>
      {template === 'own' && (
        <>
          <Field
            label="Price script (JavaScript)"
            multiline
            minRows={4}
            maxRows={12}
            value={script}
            onChange={e => {
              setTemplate('own');
              setTried(null);
              setX({ ...x, script: e.target.value });
            }}
            slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: 'monospace' } } }}
          />
          <Stack direction="row" spacing={2} alignItems="center">
            <Button variant="outlined" onClick={attempt} loading={trying} disabled={!script}>
              Try script
            </Button>
            {last && (
              <Typography variant="body2">
                {tried?.ok?.name} {money(last[1], b.currency)} on {day(last[0])}
              </Typography>
            )}
          </Stack>
          {tried?.error && <Alert severity="error">{tried.error}</Alert>}
        </>
      )}
    </FormDialog>
  );
}

/** The saved prices of an asset, and uploading those that a script can't give. */
export function PricesDialog({ basket: b, asset, onSaved, onClose }: Props & { asset: Asset }) {
  const { busy, err, post } = usePost();
  const [lines, setLines] = useState('');
  const [saved, setSaved] = useState<{ day: string; price: number }[] | null>(null);
  const path = `/baskets/${b.id}/assets/${encodeURIComponent(asset.symbol)}`;
  useEffect(() => {
    api<{ day: string; price: number }[]>(`${path}/prices`).then(setSaved, () => setSaved(null));
  }, [path]);
  const save = async () => {
    if (await post(`${path}/prices`, { text: lines })) onSaved();
  };
  const again = async () => {
    if (await post(`${path}/fetch-again`, {})) onSaved();
  };
  return (
    <FormDialog
      title={`Prices of ${ticker(asset.symbol)}`}
      action="Save prices"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
      extra={
        asset.script && (
          <Button onClick={again} disabled={busy}>
            Fetch all again
          </Button>
        )
      }
    >
      {asset.prices_error && (
        <Alert severity="warning">The price script failed: {asset.prices_error}</Alert>
      )}
      <Typography variant="body2">
        {saved?.length
          ? `${saved.length} days saved, from ${day(saved.at(-1)?.day)} to ${day(saved[0].day)}. The last: ${saved
              .slice(0, 5)
              .map(p => `${money(p.price, b.currency)} on ${day(p.day)}`)
              .join(', ')}.`
          : 'No prices saved yet.'}
      </Typography>
      <Field
        label="Prices to add"
        multiline
        minRows={5}
        maxRows={12}
        value={lines}
        onChange={e => setLines(e.target.value)}
        placeholder={'2026-12-24, 1234.50\n2026-12-23, 1220'}
        slotProps={{ inputLabel: { shrink: true } }}
        helperText={`A day and a price in ${b.currency} on each line, as traded that day. They win over the script's. Leave the price out to remove a day.`}
      />
      <Button component="label" variant="outlined" sx={{ alignSelf: 'flex-start' }}>
        Choose a CSV file
        <input
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          hidden
          onChange={async e => {
            const file = e.target.files?.[0];
            if (file) setLines(await file.text());
          }}
        />
      </Button>
    </FormDialog>
  );
}

import { Alert, Button, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useState } from 'react';
import {
  api,
  ticker,
  usePost,
  type Basket,
  type BasketEvent,
  type Holding,
  type Plan,
} from '../api';
import { Field, FormDialog } from '../ui';

interface Props {
  basket: Basket;
  /** after saving: read the basket again */
  onSaved: () => void;
  onClose: () => void;
}

type Change = { target: { value: string } };
const NUMBER = { htmlInput: { inputMode: 'decimal' } } as const;

/** What was typed, as a number for the server. It refuses what is not one; an empty optional field is null. */
const num = (x: string) => (x.trim() === '' ? null : x.trim().replace(/,/g, ''));

const EMPTY = { reason: '', sell_condition: '', sell_below: '', sell_above: '', review_date: '' };
type PlanText = typeof EMPTY;
const planBody = (p: PlanText) => ({
  ...p,
  sell_below: num(p.sell_below),
  sell_above: num(p.sell_above),
  review_date: p.review_date || null,
});

function PlanFields({
  plan,
  setPlan,
  currency,
}: {
  plan: PlanText;
  setPlan: (p: PlanText) => void;
  currency: string;
}) {
  const field = (k: keyof PlanText) => ({
    value: plan[k],
    onChange: (e: Change) => setPlan({ ...plan, [k]: e.target.value }),
  });
  return (
    <>
      <Field label="Reason to own it" multiline {...field('reason')} />
      <Field label="What would make you sell" multiline {...field('sell_condition')} />
      <Stack direction="row" spacing={2}>
        <Field label={`Sell below (${currency})`} slotProps={NUMBER} {...field('sell_below')} />
        <Field label={`Sell above (${currency})`} slotProps={NUMBER} {...field('sell_above')} />
        <Field label="Review date" type="date" {...field('review_date')} />
      </Stack>
    </>
  );
}

/** Records a buy or a sale that was made at the broker. */
export function TradeDialog({
  basket: b,
  kind,
  onSaved,
  onClose,
}: Props & { kind: 'buy' | 'sell' }) {
  const { busy, err, post } = usePost();
  const [x, setX] = useState({ day: b.today, symbol: '', quantity: '', price: '', fees: '' });
  const [note, setNote] = useState('');
  const [plan, setPlan] = useState(EMPTY);
  const [found, setFound] = useState<{ for: string; name?: string; error?: string } | null>(null);
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: Change) => setX({ ...x, [k]: e.target.value }),
  });
  const known = b.known.find(s =>
    [s.symbol, ticker(s.symbol)].includes(x.symbol.trim().toUpperCase())
  );
  const look = async () => {
    const typed = x.symbol.trim();
    if (kind === 'sell' || !typed || known || found?.for === typed) return;
    setFound(null);
    try {
      const { name } = await api<{ name: string }>(
        `/baskets/${b.id}/lookup?symbol=${encodeURIComponent(typed)}`
      );
      setFound({ for: typed, name });
    } catch (e) {
      setFound({ for: typed, error: (e as Error).message });
    }
  };
  const answer = found?.for === x.symbol.trim() ? found : null;
  const save = async () => {
    const saved = await post(`/baskets/${b.id}/trades`, {
      ...x,
      kind,
      note,
      quantity: num(x.quantity),
      price: num(x.price),
      fees: num(x.fees) ?? 0,
      plan: kind === 'buy' && !known ? planBody(plan) : null,
    });
    if (saved) onSaved();
  };
  return (
    <FormDialog
      title={kind === 'buy' ? 'Record a buy' : 'Record a sale'}
      action={kind === 'buy' ? 'Save buy' : 'Save sale'}
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
    >
      <Stack direction="row" spacing={2}>
        {kind === 'buy' ? (
          <Field
            label="Stock symbol"
            required
            autoFocus
            {...field('symbol')}
            onBlur={look}
            error={!!answer?.error}
            helperText={known?.name ?? answer?.error ?? answer?.name ?? 'As on the exchange'}
          />
        ) : (
          <Field
            select
            label="Stock"
            required
            slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
            {...field('symbol')}
          >
            <option value="">Choose</option>
            {b.stocks.map(s => (
              <option key={s.symbol} value={s.symbol}>
                {ticker(s.symbol)}, {s.quantity} held
              </option>
            ))}
          </Field>
        )}
        <Field label="Day" type="date" required {...field('day')} />
      </Stack>
      <Stack direction="row" spacing={2}>
        <Field label="Quantity" required slotProps={NUMBER} {...field('quantity')} />
        <Field
          label={`Price per share (${b.currency})`}
          required
          slotProps={NUMBER}
          {...field('price')}
        />
        <Field label={`Fees (${b.currency})`} slotProps={NUMBER} {...field('fees')} />
      </Stack>
      <Field label="Why" value={note} onChange={e => setNote(e.target.value)} multiline />
      {kind === 'buy' && !known && (
        <>
          <Typography variant="subtitle1">Plan for this stock</Typography>
          <PlanFields plan={plan} setPlan={setPlan} currency={b.currency} />
        </>
      )}
    </FormDialog>
  );
}

const MONEY = { money_in: 'Money in', money_out: 'Money out', dividend: 'Dividend' };

export function MoneyDialog({ basket: b, onSaved, onClose }: Props) {
  const { busy, err, post } = usePost();
  const [kind, setKind] = useState<keyof typeof MONEY>('money_out');
  const [x, setX] = useState({ day: b.today, amount: '', symbol: '', note: '' });
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: Change) => setX({ ...x, [k]: e.target.value }),
  });
  const save = async () => {
    if (await post(`/baskets/${b.id}/money`, { ...x, kind, amount: num(x.amount) })) onSaved();
  };
  return (
    <FormDialog
      title="Record money"
      action={`Save ${MONEY[kind].toLowerCase()}`}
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
      {kind === 'dividend' && (
        <Field
          select
          label="Paid by"
          required
          slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
          {...field('symbol')}
        >
          <option value="">Choose</option>
          {b.known.map(s => (
            <option key={s.symbol} value={s.symbol}>
              {ticker(s.symbol)}
            </option>
          ))}
        </Field>
      )}
      <Stack direction="row" spacing={2}>
        <Field label={`Amount (${b.currency})`} required slotProps={NUMBER} {...field('amount')} />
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
  const { busy, err, post } = usePost();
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
  const save = async () => {
    if (await post(path, { ...x, quantity: num(x.quantity) ?? 0, amount: num(x.amount) }))
      onSaved();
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
        {trade && <Field label="Quantity" required slotProps={NUMBER} {...field('quantity')} />}
        <Field
          label={trade ? `Total with fees (${b.currency})` : `Amount (${b.currency})`}
          required
          slotProps={NUMBER}
          {...field('amount')}
        />
      </Stack>
      <Field label="Why" multiline {...field('note')} />
    </FormDialog>
  );
}

export function GoalDialog({ basket: b, onSaved, onClose }: Props) {
  const { busy, err, post } = usePost();
  const [x, setX] = useState({ name: b.name, goal: b.goal, note: '' });
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: Change) => setX({ ...x, [k]: e.target.value }),
  });
  const save = async () => {
    if (await post(`/baskets/${b.id}`, x)) onSaved();
  };
  return (
    <FormDialog
      title="Edit the basket"
      action="Save basket"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
    >
      <Field label="Name" required {...field('name')} />
      <Field label="Goal" multiline minRows={3} {...field('goal')} />
      {x.goal.trim() !== b.goal && (
        <Field label="Why the goal changed" multiline {...field('note')} />
      )}
    </FormDialog>
  );
}

const text = (p: Plan): PlanText => ({
  reason: p.reason,
  sell_condition: p.sell_condition,
  sell_below: p.sell_below?.toString() ?? '',
  sell_above: p.sell_above?.toString() ?? '',
  review_date: p.review_date ?? '',
});

export function PlanDialog({ basket: b, stock, onSaved, onClose }: Props & { stock: Holding }) {
  const { busy, err, post } = usePost();
  const [plan, setPlan] = useState(() => text(stock));
  const save = async () => {
    const path = `/baskets/${b.id}/stocks/${encodeURIComponent(stock.symbol)}`;
    if (await post(path, planBody(plan))) onSaved();
  };
  return (
    <FormDialog
      title={`Plan for ${ticker(stock.symbol)}`}
      action="Save plan"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
    >
      <PlanFields plan={plan} setPlan={setPlan} currency={b.currency} />
    </FormDialog>
  );
}

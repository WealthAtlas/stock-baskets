import { Button, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { num, ticker, usePost, type Basket, type Case } from '../api';
import { Field, FormDialog, NUMBER } from '../ui';

const typed = (x: number | null | undefined) =>
  x == null ? '' : String(Math.round(x * 1e4) / 1e4);

/** The user's own prices, day and share for one stock. Claude leaves them alone until it is told to set them again. */
export function CaseDialog({
  basket: b,
  symbol,
  now,
  onSaved,
  onClose,
}: {
  basket: Basket;
  symbol: string;
  now: Case | null;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { busy, err, post } = usePost();
  const [x, setX] = useState({
    buy_at: typed(now?.buy_at),
    sell_below: typed(now?.sell_below),
    sell_above: typed(now?.sell_above),
    share: typed(now?.share),
    review: now?.review ?? '',
    wrong_if: now?.wrong_if ?? '',
  });
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: { target: { value: string } }) => setX({ ...x, [k]: e.target.value }),
  });
  const path = `/baskets/${b.id}/assets/${encodeURIComponent(symbol)}/case`;
  const save = async () => {
    const body = {
      buy_at: num(x.buy_at),
      sell_below: num(x.sell_below),
      sell_above: num(x.sell_above),
      share: num(x.share),
      review: x.review || null,
      wrong_if: x.wrong_if,
    };
    if (await post(path, body)) onSaved();
  };
  const giveBack = async () => {
    if (await post(path, { claude: true })) onSaved();
  };
  return (
    <FormDialog
      title={`When to act on ${ticker(symbol)}`}
      action="Save prices"
      busy={busy}
      err={err}
      onSave={save}
      onClose={onClose}
      extra={
        now?.by === 'you' && (
          <Button onClick={giveBack} disabled={busy}>
            Let Claude set them
          </Button>
        )
      }
    >
      <Typography variant="body2">
        Once you save, these are yours: Claude still checks the stock and its news, and leaves the
        prices and the share alone. When one is reached, the stock is listed under To do. Nothing is
        sold by itself.
      </Typography>
      <Stack direction="row" spacing={2}>
        <Field
          label={`Buy at or under (${b.currency})`}
          slotProps={NUMBER}
          helperText="Empty: at today's price"
          {...field('buy_at')}
        />
        <Field label="Share of the basket (%)" slotProps={NUMBER} {...field('share')} />
      </Stack>
      <Stack direction="row" spacing={2}>
        <Field label={`Sell under (${b.currency})`} slotProps={NUMBER} {...field('sell_below')} />
        <Field label={`Target (${b.currency})`} slotProps={NUMBER} {...field('sell_above')} />
      </Stack>
      <Field label="Look again on" type="date" {...field('review')} />
      <Field label="It is wrong if" multiline {...field('wrong_if')} />
    </FormDialog>
  );
}

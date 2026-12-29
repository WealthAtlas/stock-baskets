import {
  Alert,
  Button,
  FormControlLabel,
  Stack,
  Switch,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import { num, usePost, type Basket, type Strategy } from '../api';
import { Field, FormDialog, NUMBER } from '../ui';

const COUNTS = {
  value: 'Value: P/E, price to book, cash',
  quality: 'Quality: return, margin, debt',
  growth: 'Growth: sales and profit',
  trend: 'Trend: price over 6 and 12 months',
} as const;
type Count = keyof typeof COUNTS;
const LEVELS = ['Not used', 'A little', 'Counts', 'Most'];
const LIMITS = {
  stocks: 'Stocks to hold',
  max_share: 'Most in one stock (%)',
  max_sector: 'Most in one sector (%)',
  min_cash: 'Cash to keep (%)',
} as const;
type LimitName = keyof typeof LIMITS;

/** How the basket decides, and its limits. Claude can draft the first part; the user saves it. */
export function StrategyDialog({
  basket: b,
  onSaved,
  onClose,
}: {
  basket: Basket;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { busy, err, post } = usePost();
  const draft = usePost();
  const [x, setX] = useState<Strategy>(b.strategy);
  const [note, setNote] = useState('');
  const [unclear, setUnclear] = useState('');
  const [parts, setParts] = useState(b.limits.part_shares);
  const [limits, setLimits] = useState(
    () =>
      Object.fromEntries(Object.keys(LIMITS).map(k => [k, String(b.limits[k as LimitName])])) as {
        [k in LimitName]: string;
      }
  );
  const ask = async () => {
    const said = await draft.post<Strategy & { unclear: string }>(
      `/baskets/${b.id}/strategy/draft`,
      {}
    );
    if (!said) return;
    const { text, value, quality, growth, trend } = said;
    setX({ text, value, quality, growth, trend });
    setUnclear(said.unclear);
  };
  const save = async () => {
    const body = {
      ...x,
      note,
      part_shares: parts,
      ...Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, num(v)])),
    };
    if (await post(`/baskets/${b.id}/strategy`, body)) onSaved();
  };
  return (
    <FormDialog
      title="Strategy"
      action="Save strategy"
      busy={busy || draft.busy}
      err={err}
      onSave={save}
      onClose={onClose}
      extra={
        <Button onClick={ask} loading={draft.busy} disabled={!b.bio}>
          Draft it from the bio
        </Button>
      }
    >
      <Field
        label="How this basket decides"
        multiline
        minRows={5}
        maxRows={14}
        value={x.text}
        onChange={e => setX({ ...x, text: e.target.value })}
        helperText="What makes a stock worth buying, how you weigh valuation, quality, growth, trend and news, when to sell, how long to hold. Claude judges every stock by this and sets its prices."
      />
      {draft.err && <Alert severity="error">Claude did not answer: {draft.err}</Alert>}
      {unclear && <Alert severity="info">{unclear}</Alert>}
      <Typography variant="body2">How much each score counts when stocks are ranked:</Typography>
      {(Object.keys(COUNTS) as Count[]).map(k => (
        <Stack
          key={k}
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          alignItems={{ sm: 'center' }}
          justifyContent="space-between"
        >
          <Typography variant="body2">{COUNTS[k]}</Typography>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={x[k]}
            aria-label={COUNTS[k]}
            onChange={(_, v: number | null) => v != null && setX({ ...x, [k]: v })}
          >
            {LEVELS.map((label, i) => (
              <ToggleButton key={label} value={i}>
                {label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Stack>
      ))}
      <Typography variant="body2">Your limits. Claude can&apos;t go past them:</Typography>
      <Stack direction="row" gap={2} flexWrap="wrap">
        {(Object.keys(LIMITS) as LimitName[]).map(k => (
          <Field
            key={k}
            label={LIMITS[k]}
            fullWidth={false}
            sx={{ width: 176 }}
            value={limits[k]}
            slotProps={NUMBER}
            onChange={e => setLimits({ ...limits, [k]: e.target.value })}
          />
        ))}
      </Stack>
      <FormControlLabel
        control={<Switch checked={parts} onChange={(_, yes) => setParts(yes)} />}
        label="My broker sells parts of a share"
      />
      <Field
        label="Why it changed"
        multiline
        value={note}
        onChange={e => setNote(e.target.value)}
      />
    </FormDialog>
  );
}

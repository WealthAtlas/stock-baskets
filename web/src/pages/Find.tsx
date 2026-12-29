import {
  Alert,
  Autocomplete,
  Box,
  Button,
  LinearProgress,
  Link as MuiLink,
  Card,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import {
  moment,
  money,
  num,
  qty,
  score,
  share,
  ticker,
  usePoll,
  usePost,
  type Basket,
  type Finder,
  type Rules,
  type Scan,
  type Scanned,
} from '../api';
import { DataTable, Field, Loaded, NUMBER, Section, SELECT, Stat } from '../ui';
import type { Start } from './dialogs';

const SCORES = ['value', 'quality', 'growth', 'trend'] as const;
const VERDICT = { fits: 'Nothing against it', wait: 'Wait', skip: 'Skip' };

/** The user's own filters as typed: numbers stay text until they are sent. */
interface Draft {
  filters: { field: string; min: string; max: string }[];
  sectors: string[];
  industries: string[];
}
/** With commas, so that a market cap can be read. */
const typed = (x: number | null) => (x == null ? '' : qty(x));
const draftOf = (r: Rules): Draft => ({
  filters: r.filters.map(f => ({ field: f.field, min: typed(f.min), max: typed(f.max) })),
  sectors: r.sectors,
  industries: r.industries,
});
const named = (field: string) => field.replaceAll('_', ' ');

/** The filters of a scan, in words. */
export function filterLines(r: Pick<Rules, 'filters' | 'sectors' | 'industries'>): string[] {
  const lines = r.filters.map(f => {
    const limits = [
      f.min != null && `at least ${qty(f.min)}`,
      f.max != null && `at most ${qty(f.max)}`,
    ].filter(Boolean);
    return `${named(f.field)} ${limits.join(' and ')}${f.why ? ` (${f.why})` : ''}`;
  });
  const where = [...r.sectors, ...(r.industries ?? [])];
  return where.length ? [`in ${where.join(', ')}`, ...lines] : lines;
}

function OwnFilters({ f, x, setX }: { f: Finder; x: Draft; setX: (x: Draft) => void }) {
  const setFilter = (i: number, change: object) =>
    setX({ ...x, filters: x.filters.map((y, j) => (i === j ? { ...y, ...change } : y)) });
  return (
    <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
        {(['industries', 'sectors'] as const).map(k => (
          <Autocomplete
            key={k}
            multiple
            fullWidth
            size="small"
            options={f[k]}
            value={x[k]}
            onChange={(_, chosen) => setX({ ...x, [k]: chosen })}
            renderInput={p => (
              <TextField {...p} label={k === 'sectors' ? 'Whole sectors' : 'Industries'} />
            )}
          />
        ))}
      </Stack>
      {x.filters.map((y, i) => (
        <Stack key={i} direction="row" spacing={1} sx={{ maxWidth: 720 }}>
          <Field
            select
            label="Figure"
            value={y.field}
            slotProps={SELECT}
            onChange={e => setFilter(i, { field: e.target.value })}
            helperText={f.fields[y.field]}
          >
            {Object.keys(f.fields).map(k => (
              <option key={k} value={k}>
                {named(k)}
              </option>
            ))}
          </Field>
          <Field
            label="At least"
            value={y.min}
            slotProps={NUMBER}
            onChange={e => setFilter(i, { min: e.target.value })}
          />
          <Field
            label="At most"
            value={y.max}
            slotProps={NUMBER}
            onChange={e => setFilter(i, { max: e.target.value })}
          />
          <Button
            aria-label={`Remove the filter on ${named(y.field)}`}
            onClick={() => setX({ ...x, filters: x.filters.filter((_, j) => j !== i) })}
          >
            Remove
          </Button>
        </Stack>
      ))}
      <Button
        size="small"
        sx={{ alignSelf: 'flex-start' }}
        onClick={() =>
          setX({ ...x, filters: [...x.filters, { field: 'market_cap', min: '', max: '' }] })
        }
      >
        Add a filter
      </Button>
    </>
  );
}

function Search({
  b,
  f,
  reload,
  onBio,
}: {
  b: Basket;
  f: Finder;
  reload: () => void;
  onBio: () => void;
}) {
  // null: Claude sets the filters from the bio
  const [own, setOwn] = useState(() => (f.rules.from_bio ? null : draftOf(f.rules)));
  const [stocks, setStocks] = useState(String(f.rules.stocks));
  const [most, setMost] = useState(String(f.rules.max_share));
  const { busy, err, post } = usePost();
  const start = async () => {
    const rules = {
      from_bio: !own,
      stocks: num(stocks),
      max_share: num(most),
      ...(own && {
        ...own,
        filters: own.filters.map(y => ({ ...y, min: num(y.min), max: num(y.max) })),
      }),
    };
    const path = `/baskets/${b.id}/find`;
    if ((await post(`${path}/rules`, rules)) && (await post(`${path}/scan`, {}))) reload();
  };
  return (
    <Card sx={{ p: 2 }}>
      <Stack spacing={2}>
        <Typography variant="body2" sx={{ maxWidth: '80ch' }}>
          {own
            ? 'The market is screened by your own filters. '
            : 'Claude reads the bio and the stocks you hold, and screens the market for what fits. '}
          The app scores what is left and picks. Claude then checks the news on each pick. It takes
          a few minutes, and you can leave this page.
        </Typography>
        {!own && !b.bio && (
          <Alert
            severity="info"
            action={
              <Button size="small" onClick={onBio}>
                Write the bio
              </Button>
            }
          >
            This basket has no bio yet, so there is nothing to search for.
          </Alert>
        )}
        {own && <OwnFilters f={f} x={own} setX={setOwn} />}
        {own && (
          <Stack direction="row" spacing={2}>
            <Field
              label="Stocks to hold"
              sx={{ maxWidth: 160 }}
              value={stocks}
              slotProps={NUMBER}
              onChange={e => setStocks(e.target.value)}
            />
            <Field
              label="Most in one stock (%)"
              sx={{ maxWidth: 160 }}
              value={most}
              slotProps={NUMBER}
              onChange={e => setMost(e.target.value)}
            />
          </Stack>
        )}
        {err && <Alert severity="error">{err}</Alert>}
        {f.job.error && <Alert severity="error">The last scan failed: {f.job.error}</Alert>}
        {f.job.running ? (
          <Box role="status">
            <Typography variant="body2" sx={{ mb: 1 }}>
              {f.job.step}
            </Typography>
            <LinearProgress aria-label="Scanning" />
          </Box>
        ) : (
          <Stack direction="row" spacing={1}>
            <Button variant="contained" onClick={start} loading={busy} disabled={!own && !b.bio}>
              {f.scan ? 'Find stocks again' : 'Find stocks'}
            </Button>
            <Button onClick={() => setOwn(own ? null : draftOf(f.rules))}>
              {own ? 'Let Claude set the filters' : 'Set the filters myself'}
            </Button>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

function Checked({ x, running }: { x: Scanned; running: boolean }) {
  if (!x.opinion)
    return <>{x.opinion_error ? `Not checked: ${x.opinion_error}` : running ? 'Checking' : '—'}</>;
  const o = x.opinion;
  return (
    <Box sx={{ minWidth: 280, maxWidth: 420 }}>
      <b>{VERDICT[o.verdict]}.</b> {o.summary}
      <details>
        <summary>News and reasons</summary>
        {[
          ...o.news,
          ...o.for_it.map(t => `For: ${t}`),
          ...o.against_it.map(t => `Against: ${t}`),
        ].map(t => (
          <div key={t}>{t}</div>
        ))}
        {o.sources
          .filter(s => /^https?:\/\//.test(s))
          .map(s => (
            <div key={s}>
              <MuiLink href={s} target="_blank" rel="noreferrer">
                {new URL(s).hostname}
              </MuiLink>
            </div>
          ))}
      </details>
    </Box>
  );
}

const stockCell = (x: Scanned) => (
  <>
    <b>{ticker(x.symbol)}</b>
    <br />
    {x.name}
    {x.sector && (
      <Typography variant="caption" component="div" color="text.secondary">
        {x.sector}
      </Typography>
    )}
  </>
);
const scores = SCORES.map(k => ({
  head: k[0].toUpperCase() + k.slice(1),
  num: true,
  cell: (x: Scanned) => score(x.scores[k] ?? null),
}));

/** The buy that a pick proposes. The user corrects it to what was really paid. */
export const buyOf = (x: Scanned, s: Scan): Start => ({
  stock: { symbol: x.symbol, name: x.name },
  quantity: x.quantity ? String(x.quantity) : '',
  price: x.price == null ? '' : String(x.price),
  note: `Picked by the scan of ${moment(s.at)}, score ${score(x.score)}.${x.opinion ? ` ${x.opinion.summary}` : ''}`,
});

function Results({
  b,
  f,
  s,
  reload,
  onBuy,
  onCapital,
}: {
  b: Basket;
  f: Finder;
  s: Scan;
  reload: () => void;
  onBuy: (start: Start) => void;
  onCapital: () => void;
}) {
  const { busy, err, post } = usePost();
  const picks = s.stocks.filter(x => x.picked);
  const rest = s.stocks.filter(x => !x.picked && x.score != null);
  const out = s.stocks.filter(x => !x.picked && x.score == null);
  const lines = filterLines(s.rules);
  const missed = s.rules.not_covered ?? []; // scans saved before 29 December 2026 lack it
  const add = async (x: Scanned) => {
    if (await post(`/baskets/${b.id}/find/add/${encodeURIComponent(x.symbol)}`, {})) reload();
  };
  return (
    <>
      <Stack direction="row" columnGap={4} rowGap={2} flexWrap="wrap">
        <Stat
          label="Passed the filters"
          value={qty(s.passed)}
          note={`${qty(s.read)} read in full`}
        />
        <Stat
          label="Picked"
          value={picks.length}
          note={`${qty(s.checked)} checked by Claude, ${moment(s.at)}`}
        />
        <Stat
          label="To invest"
          value={money(s.invested, b.currency)}
          note={`of ${money(s.cash, b.currency)} cash then`}
        />
      </Stack>
      <Typography variant="body2" sx={{ maxWidth: '100ch' }}>
        <b>{s.rules.from_bio ? 'Claude looked for stocks' : 'Your filters: stocks'}</b>{' '}
        {lines.join('; ') || 'of every kind'}.
        {missed.length > 0 && ` No filter can check: ${missed.join('; ')}.`}
      </Typography>
      {s.bio_error && (
        <Alert severity="warning">
          Not all companies were compared with the bio: {s.bio_error}. Some may not belong here.
        </Alert>
      )}
      {s.passed > s.read && s.passed > 250 && (
        <Alert severity="info">
          {qty(s.passed)} stocks passed and only the 250 largest were read. Tighten a filter to
          reach the smaller ones.
        </Alert>
      )}
      {picks.length > 0 && s.invested === 0 && (
        <Alert
          severity="info"
          action={
            <Button size="small" onClick={onCapital}>
              Add capital
            </Button>
          }
        >
          The basket had {money(s.cash, b.currency)} cash, too little for a share of these, so they
          have no amounts. Add capital and find stocks again.
        </Alert>
      )}
      {s.not_compared.length > 0 && (
        <Alert severity="warning">
          Not compared with what you hold in {s.not_compared.join(', ')}: Yahoo has no data for it.
        </Alert>
      )}
      {err && <Alert severity="error">{err}</Alert>}
      <Section title="Picks">
        <DataTable
          rows={picks}
          rowKey={x => x.symbol}
          empty="Nothing was picked. The tables below say why for each stock."
          columns={[
            { head: 'Stock', cell: stockCell },
            { head: 'Score', num: true, bold: true, cell: x => score(x.score) },
            ...scores,
            { head: 'Price', num: true, cell: x => money(x.price, b.currency) },
            { head: 'Buy', num: true, bold: true, cell: x => qty(x.quantity) },
            {
              head: 'Amount',
              num: true,
              cell: x => (
                <>
                  {money(x.amount, b.currency)}
                  <br />
                  {share(x.share)} of the cash
                </>
              ),
            },
            { head: "Claude's check", cell: x => <Checked x={x} running={f.job.running} /> },
            {
              head: 'Next',
              cell: x => (
                <Stack alignItems="flex-start">
                  <Button size="small" onClick={() => onBuy(buyOf(x, s))}>
                    Record a buy
                  </Button>
                  {f.added.includes(x.symbol) ? (
                    'In the basket'
                  ) : (
                    <Button size="small" disabled={busy} onClick={() => add(x)}>
                      Add to follow
                    </Button>
                  )}
                </Stack>
              ),
            },
          ]}
        />
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ px: 2, py: 1.5, maxWidth: '100ch' }}
        >
          A score is the share of comparable stocks that this one beats: value, quality and growth
          within its sector, trend among all that passed. It has not been tested on past data, so it
          orders the stocks and promises nothing. A stock that Claude says to skip gives its place
          to the next best. Less money goes to stocks that move more.
        </Typography>
      </Section>
      <Section title="Held or not picked">
        <DataTable
          rows={rest.slice(0, 40)}
          rowKey={x => x.symbol}
          empty="Every stock with a score was picked."
          columns={[
            { head: 'Stock', cell: stockCell },
            { head: 'Score', num: true, bold: true, cell: x => score(x.score) },
            ...scores,
            { head: 'Why', cell: x => x.why_not },
          ]}
        />
        {rest.length > 40 && (
          <Typography variant="body2" sx={{ px: 2, py: 1.5 }}>
            And {rest.length - 40} with a lower score.
          </Typography>
        )}
      </Section>
      <Section title={`Left out before scoring: ${out.length}`}>
        <DataTable
          rows={out.slice(0, 40)}
          rowKey={x => x.symbol}
          empty="None."
          columns={[
            { head: 'Stock', cell: stockCell },
            { head: 'Why', cell: x => x.why_not },
          ]}
        />
      </Section>
    </>
  );
}

export default function Find({
  b,
  onBuy,
  onBio,
  onCapital,
  onAdded,
}: {
  b: Basket;
  onBuy: (start: Start) => void;
  onBio: () => void;
  onCapital: () => void;
  onAdded: () => void;
}) {
  const finder = usePoll<Finder>(`/baskets/${b.id}/find`, 3_000);
  const reload = () => void finder.reload();
  return (
    <Loaded data={finder.data} error={finder.error}>
      {f => (
        <Stack spacing={3}>
          <Search b={b} f={f} reload={reload} onBio={onBio} />
          {f.scan && (
            <Results
              b={b}
              f={f}
              s={f.scan}
              reload={() => {
                reload();
                onAdded();
              }}
              onBuy={onBuy}
              onCapital={onCapital}
            />
          )}
        </Stack>
      )}
    </Loaded>
  );
}

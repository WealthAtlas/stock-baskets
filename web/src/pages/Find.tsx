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
  pct,
  type Angle,
  type Basket,
  type Comparison,
  type Finder,
  type PlanLine,
  type Rules,
  type Scan,
  type Scanned,
  type Stability,
  type Verdict,
} from '../api';
import {
  DataTable,
  Field,
  Loaded,
  NUMBER,
  Section,
  SELECT,
  signColor,
  StatStrip,
  type Column,
} from '../ui';
import type { Start } from './dialogs';

const SCORES = ['value', 'quality', 'growth', 'trend'] as const;
const CHECK = {
  fits: 'Nothing against it',
  wait: 'Wait',
  skip: 'Skip',
  stands: 'The reason stands',
  unclear: 'Not clear',
  broken: 'The reason is gone',
};
const VERDICT: Record<Verdict, string> = {
  sell: 'Sell',
  trim: 'Trim',
  look: 'Look closer',
  more: 'Buy more',
  buy: 'Buy',
  hold: 'Hold',
};
const LIMITS = {
  stocks: 'Stocks to hold',
  max_share: 'Most in one stock (%)',
  max_sector: 'Most in one sector (%)',
  min_cash: 'Cash to keep (%)',
} as const;
type LimitName = keyof typeof LIMITS;

/** The user's own filters as typed: numbers stay text until they are sent. */
interface Draft {
  filters: { field: string; min: string; max: string }[];
  sectors: string[];
  industries: string[];
}
/** With commas, so that a market cap can be read. */
const typed = (x: number | null) => (x == null ? '' : qty(x));
const draftOf = ({ angles: [a] }: Rules): Draft => ({
  filters: (a?.filters ?? []).map(f => ({
    field: f.field,
    min: typed(f.min),
    max: typed(f.max),
  })),
  sectors: a?.sectors ?? [],
  industries: a?.industries ?? [],
});
const named = (field: string) => field.replaceAll('_', ' ');

/** The filters of a search, in words. */
function filterLines(r: Angle): string[] {
  const lines = r.filters.map(f => {
    const limits = [
      f.min != null && `at least ${qty(f.min)}`,
      f.max != null && `at most ${qty(f.max)}`,
    ].filter(Boolean);
    return `${named(f.field)} ${limits.join(' and ')}${f.why ? ` (${f.why})` : ''}`;
  });
  const where = [...r.sectors, ...r.industries];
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
  const [limits, setLimits] = useState(
    () =>
      Object.fromEntries(Object.keys(LIMITS).map(k => [k, String(f.rules[k as LimitName])])) as {
        [k in LimitName]: string;
      }
  );
  const { busy, err, post } = usePost();
  const start = async () => {
    const rules = {
      from_bio: !own,
      ...Object.fromEntries(Object.entries(limits).map(([k, x]) => [k, num(x)])),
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
            : 'Claude reads the bio and the stocks you hold, and searches the market from a few angles. '}
          The app scores what it finds together with the stocks in the basket. Claude checks the
          best and what you hold on the web, and the app makes a plan for the whole basket. It takes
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
        <Stack direction="row" gap={2} flexWrap="wrap">
          {(Object.keys(LIMITS) as LimitName[]).map(k => (
            <Field
              key={k}
              label={LIMITS[k]}
              sx={{ maxWidth: 176 }}
              value={limits[k]}
              slotProps={NUMBER}
              onChange={e => setLimits({ ...limits, [k]: e.target.value })}
            />
          ))}
        </Stack>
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

function Checked({ x }: { x: PlanLine | Scanned }) {
  if (!x.opinion) return <>{x.opinion_error ? `Not checked: ${x.opinion_error}` : '—'}</>;
  const o = x.opinion;
  return (
    <Box sx={{ minWidth: 280, maxWidth: 420 }}>
      <b>{CHECK[o.verdict]}.</b> {o.summary}
      <details>
        <summary>News and reasons</summary>
        {[
          ...o.news,
          ...(o.for_it ?? []).map(t => `For: ${t}`),
          ...(o.against_it ?? []).map(t => `Against: ${t}`),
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

const stockCell = (x: PlanLine | Scanned) => (
  <Box sx={{ minWidth: 176 }}>
    <b>{ticker(x.symbol)}</b>
    <br />
    {x.name}
    {[x.sector, x.angles.length > 0 && `Found by: ${x.angles.join(', ')}`]
      .filter(Boolean)
      .map(t => (
        <Typography key={String(t)} variant="caption" component="div" color="text.secondary">
          {t}
        </Typography>
      ))}
  </Box>
);
const scores = SCORES.map(k => ({
  head: k[0].toUpperCase() + k.slice(1),
  num: true,
  cell: (x: Scanned) => score(x.scores[k] ?? null),
}));

/** The trade that the plan proposes. The user corrects it to what was really paid. */
const tradeOf = (x: PlanLine, s: Scan): Start => ({
  stock: { symbol: x.held_as || x.symbol, name: x.name },
  quantity: x.quantity == null ? '' : String(x.quantity),
  price: x.price == null ? '' : String(x.price),
  note:
    x.verdict === 'buy'
      ? `Picked by the scan of ${moment(s.at)}, score ${score(x.score)}.${x.opinion ? ` ${x.opinion.summary}` : ''}`
      : `${VERDICT[x.verdict]}, by the scan of ${moment(s.at)}. ${x.reason}`,
});

/** How stable the basket is now and after the plan. */
function StabilityStrip({ s }: { s: Scan }) {
  const both = (label: string, of: (x: Stability) => string, note?: string) => ({
    label,
    value: of(s.after),
    note: [`now ${of(s.now)}`, note].filter(Boolean).join('. '),
  });
  return (
    <StatStrip
      stats={[
        both(
          'Moves in a year, after the plan',
          x => share(x.volatility),
          s.indexes.map(i => `${i.name} ${share(i.volatility)}`).join(', ')
        ),
        both('Largest stock', x => share(x.stock_share), ticker(s.after.stock)),
        both('Largest sector', x => share(x.sector_share), s.after.sector),
        both('Invested', x => share(x.invested)),
        both('Cash', x => share(x.cash)),
      ]}
    />
  );
}

function Compared({ c, s }: { c: Comparison; s: Scan }) {
  const parts: [string, string[]][] = [
    ['Strongest', c.strongest.map(x => `${ticker(x.symbol)}: ${x.why}`)],
    [
      'Held, and weaker than a new one',
      c.weaker.map(x => `${ticker(x.held)} against ${ticker(x.new)}: ${x.why}`),
    ],
    ['Bring the same risk', c.overlaps],
    ['Where Claude sees it differently than the plan', c.disagrees],
  ];
  return (
    <Section title="Claude compares them" padded>
      <Stack spacing={2} sx={{ maxWidth: '100ch' }}>
        <Typography variant="body2">{c.summary}</Typography>
        {parts
          .filter(([, lines]) => lines.length > 0)
          .map(([title, lines]) => (
            <Box key={title}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {title}
              </Typography>
              {lines.map(t => (
                <Typography key={t} variant="body2">
                  {t}
                </Typography>
              ))}
            </Box>
          ))}
        <Typography variant="body2" color="text.secondary">
          Advice of {moment(s.at)}, from the scores and checks of this scan. It changed nothing in
          the plan.
        </Typography>
      </Stack>
    </Section>
  );
}

type OnTrade = (kind: 'buy' | 'sell', start: Start) => void;

function Results({
  b,
  f,
  s,
  reload,
  onTrade,
  onCapital,
}: {
  b: Basket;
  f: Finder;
  s: Scan;
  reload: () => void;
  onTrade: OnTrade;
  onCapital: () => void;
}) {
  const { busy, err, post } = usePost();
  const planned = new Set(s.plan.map(x => x.symbol));
  const others = s.stocks.filter(x => !planned.has(x.symbol));
  const rest = others.filter(x => x.score != null);
  const out = others.filter(x => x.score == null);
  const buys = s.plan.filter(x => x.verdict === 'buy');
  const wanted = s.rules.stocks - s.plan.filter(x => x.held_as && x.verdict !== 'sell').length;
  const add = async (x: PlanLine) => {
    if (await post(`/baskets/${b.id}/find/add/${encodeURIComponent(x.symbol)}`, {})) reload();
  };
  const next = (x: PlanLine) => {
    if (x.verdict === 'hold' || x.verdict === 'look') return null;
    const sale = x.verdict === 'sell' || x.verdict === 'trim';
    return (
      <Stack alignItems="flex-start">
        <Button size="small" onClick={() => onTrade(sale ? 'sell' : 'buy', tradeOf(x, s))}>
          {sale ? 'Record a sale' : 'Record a buy'}
        </Button>
        {x.verdict === 'buy' && !f.added.includes(x.symbol) && (
          <Button size="small" disabled={busy} onClick={() => add(x)}>
            Add to follow
          </Button>
        )}
      </Stack>
    );
  };
  const columns: Column<PlanLine>[] = [
    { head: 'Do', bold: true, cell: x => VERDICT[x.verdict] },
    { head: 'Stock', cell: stockCell },
    {
      head: 'Quantity',
      num: true,
      bold: true,
      cell: x => (
        <>
          {qty(x.quantity)}
          <br />
          {x.amount != null && money(x.amount, b.currency)}
        </>
      ),
    },
    {
      head: 'Share now, after',
      num: true,
      cell: x => (
        <>
          {share(x.share_now)}
          <br />
          {share(x.share_after)}
        </>
      ),
    },
    {
      head: 'Growth',
      num: true,
      color: x => signColor(x.growth),
      cell: x => pct(x.growth),
    },
    { head: 'Score', num: true, cell: x => score(x.score) },
    { head: 'Why', cell: x => <Box sx={{ minWidth: 200, maxWidth: 320 }}>{x.reason}</Box> },
    { head: "Claude's check", cell: x => <Checked x={x} /> },
    { head: 'Next', cell: next },
  ];
  return (
    <>
      {f.stale && (
        <Alert severity="warning">
          The basket changed since this scan, so the plan is out of date. Find stocks again.
        </Alert>
      )}
      {s.unpriced.length > 0 && (
        <Alert severity="warning">
          No price for {s.unpriced.map(ticker).join(', ')}, so the value of the basket is unknown
          and the plan has no amounts.
        </Alert>
      )}
      <StabilityStrip s={s} />
      {s.bio_error && (
        <Alert severity="warning">
          Not all of the best were compared with the bio: {s.bio_error}. Some may not belong here.
        </Alert>
      )}
      {buys.length > 0 && s.to_buy === 0 && s.unpriced.length === 0 && (
        <Alert
          severity="info"
          action={
            <Button size="small" onClick={onCapital}>
              Add capital
            </Button>
          }
        >
          The basket had {money(s.cash, b.currency)} cash, too little for these, so they have no
          amounts. Add capital and find stocks again.
        </Alert>
      )}
      {buys.length < wanted && (
        <Alert severity="info">
          {buys.length} of {wanted} free places are filled: the others that were checked did not fit
          or were skipped. The rest stays cash.
        </Alert>
      )}
      {s.not_compared.length > 0 && (
        <Alert severity="warning">
          Not scored: {s.not_compared.map(ticker).join(', ')}. Yahoo's screener has no data for it
          in the home market.
        </Alert>
      )}
      {err && <Alert severity="error">{err}</Alert>}
      <Section title={`Plan of ${moment(s.at)}`}>
        <DataTable
          rows={s.plan}
          rowKey={x => x.symbol}
          empty="Nothing is held, and nothing was picked. The tables below say why for each stock."
          columns={columns}
        />
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ px: 2, py: 1.5, maxWidth: '100ch' }}
        >
          Buys: {money(s.to_buy, b.currency)}, with {money(s.cash, b.currency)} cash before any
          sale. A score is the share of comparable stocks that this one beats: value, quality and
          growth within its sector, trend among all that were read. It has not been tested on past
          data, so it orders the stocks and promises nothing, and a weak one alone never says sell.
          Less money goes to stocks that move more.
        </Typography>
      </Section>
      {s.comparison && <Compared c={s.comparison} s={s} />}
      {!s.comparison && !f.job.running && (
        <Alert severity="warning">Claude did not compare them: {s.comparison_error}</Alert>
      )}
      <Section title={s.rules.from_bio ? "Claude's searches" : 'Your search'} padded>
        <Stack spacing={1} sx={{ maxWidth: '100ch' }}>
          {s.angles.map(a => (
            <Typography key={a.name} variant="body2">
              <b>{a.name}:</b> {qty(a.passed)} passed. {a.why && `${a.why}. `}
              {filterLines(a).join('; ') || 'Every kind of stock'}.
            </Typography>
          ))}
          <Typography variant="body2" color="text.secondary">
            {qty(s.read)} companies were read in full, shared by the searches, the largest first.
            Claude checked {qty(s.checked)} stocks on the web.
            {s.rules.not_covered.length > 0 &&
              ` No filter can check: ${s.rules.not_covered.join('; ')}.`}
          </Typography>
        </Stack>
      </Section>
      <Section title="Not in the plan">
        <DataTable
          rows={rest.slice(0, 40)}
          rowKey={x => x.symbol}
          empty="Every stock with a score is in the plan."
          columns={[
            { head: 'Stock', cell: stockCell },
            { head: 'Score', num: true, bold: true, cell: x => score(x.score) },
            ...scores,
            { head: 'Why', cell: x => x.why_not },
            { head: "Claude's check", cell: x => <Checked x={x} /> },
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
  onTrade,
  onBio,
  onCapital,
  onAdded,
}: {
  b: Basket;
  onTrade: OnTrade;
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
              onTrade={onTrade}
              onCapital={onCapital}
            />
          )}
        </Stack>
      )}
    </Loaded>
  );
}

import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  Link as MuiLink,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import { Link } from 'react-router';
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
  type Angle,
  type Basket,
  type Finder,
  type Idea,
  type JobCheck,
  type Rules,
  type Scan,
  type Scanned,
} from '../api';
import { DataTable, Field, Loaded, NUMBER, Section, SELECT, type Column } from '../ui';
import { Asking, Check } from './Check';

const SCORES = ['value', 'quality', 'growth', 'trend'] as const;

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
  onStrategy,
}: {
  b: Basket;
  f: Finder;
  reload: () => void;
  onBio: () => void;
  onStrategy: () => void;
}) {
  // null: Claude sets the filters from the bio
  const [own, setOwn] = useState(() => (f.rules.from_bio ? null : draftOf(f.rules)));
  const { busy, err, post } = usePost();
  const start = async () => {
    const rules = {
      from_bio: !own,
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
            ? 'Your own filters screen every market of this basket. '
            : 'Claude turns the bio and the strategy into a few searches of every market of this basket. '}
          {b.bio && 'It also names companies that such searches miss, each with a source. '}
          The app scores what passes. Claude checks the best on the web and compares them with what
          you hold, so that a pick adds something new. The picks are then followed under What to do,
          with prices to buy and sell at. It takes some minutes.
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
        {err && <Alert severity="error">{err}</Alert>}
        <Stack direction="row" gap={1} flexWrap="wrap">
          <Button
            variant="contained"
            onClick={start}
            loading={busy || f.job.running}
            disabled={!own && !b.bio}
          >
            {f.scan ? 'Find stocks again' : 'Find stocks'}
          </Button>
          <Button onClick={onStrategy}>Strategy and limits</Button>
          <Button onClick={() => setOwn(own ? null : draftOf(f.rules))}>
            {own ? 'Let Claude set the filters' : 'Set the filters myself'}
          </Button>
        </Stack>
      </Stack>
    </Card>
  );
}

/** Why Claude named it, with the page that shows it. */
const Why = ({ x }: { x: Idea }) => (
  <Typography variant="caption" component="div" color="text.secondary" sx={{ maxWidth: 320 }}>
    Claude named it: {x.why}{' '}
    <MuiLink href={x.source} target="_blank" rel="noreferrer">
      Source
    </MuiLink>
  </Typography>
);

function Results({ b, f, s, reload }: { b: Basket; f: Finder; s: Scan; reload: () => void }) {
  const { busy, err, post } = usePost();
  const added = new Set(f.added);
  // what was held then is judged under What to do
  const found = s.stocks.filter(x => !x.held);
  const bought = new Set(b.assets.map(a => a.symbol));
  const looked = found
    .filter(x => x.opinion || x.opinion_error)
    .sort((x, y) => (y.share ?? -1) - (x.share ?? -1));
  const rest = found.filter(x => !looked.includes(x));
  const scored = rest.filter(x => x.score != null);
  const out = rest.filter(x => x.score == null);
  const add = async (x: Scanned) => {
    if (await post(`/baskets/${b.id}/find/add/${encodeURIComponent(x.symbol)}`, {})) reload();
  };
  const ideas = new Map(s.ideas?.map(x => [x.symbol, x]));
  const lost = s.ideas?.filter(x => x.left_out) ?? [];
  const stock: Column<Scanned> = {
    head: 'Stock',
    cell: x => (
      <Box sx={{ minWidth: 176 }}>
        {x.own && added.has(x.symbol) ? (
          <MuiLink
            component={Link}
            to={`/baskets/${b.id}/stocks/${encodeURIComponent(x.own)}`}
            sx={{ fontWeight: 600 }}
          >
            {ticker(x.own)}
          </MuiLink>
        ) : (
          <b>{ticker(x.symbol)}</b>
        )}
        <br />
        {x.name}
        {[
          [x.sector, x.industry].filter(Boolean).join(', '),
          x.angles.length > 0 && `Found by: ${x.angles.join(', ')}`,
        ]
          .filter(Boolean)
          .map(t => (
            <Typography key={String(t)} variant="caption" component="div" color="text.secondary">
              {t}
            </Typography>
          ))}
        {ideas.has(x.symbol) && <Why x={ideas.get(x.symbol)!} />}
      </Box>
    ),
  };
  const scores: Column<Scanned>[] = [
    { head: 'Score', num: true, bold: true, cell: x => score(x.score) },
    ...SCORES.map(k => ({
      head: k[0].toUpperCase() + k.slice(1),
      num: true,
      cell: (x: Scanned) => score(x.scores[k]),
    })),
  ];
  const state = (x: Scanned) => {
    if (bought.has(x.own)) return 'Bought';
    if (x.picked) return 'Picked';
    return added.has(x.symbol) ? 'Followed' : 'Not picked';
  };
  return (
    <>
      {s.missing?.map(x => (
        <Alert key={x} severity="warning">
          {x}. The scores were made without that, so they can't be compared with those of earlier
          scans.
        </Alert>
      ))}
      {s.bio_error && (
        <Alert severity="warning">
          Not all of the best were compared with the bio: {s.bio_error}. Some may not belong here.
        </Alert>
      )}
      {!s.comparison && (
        <Alert severity="warning">
          Claude did not say how much of the basket each deserves: {s.comparison_error}. Find stocks
          again.
        </Alert>
      )}
      {err && <Alert severity="error">{err}</Alert>}
      <Section title={`${looked.length} new stocks checked by Claude, ${moment(s.at)}`}>
        <DataTable
          rows={looked}
          rowKey={x => x.symbol}
          empty="None: nothing passed the searches and the score."
          columns={[
            { head: 'State', bold: true, cell: state },
            stock,
            {
              head: 'Share of the basket',
              num: true,
              bold: true,
              cell: x => share(x.share),
            },
            {
              head: 'Why',
              cell: x => (
                <Box sx={{ minWidth: 200, maxWidth: 320 }}>
                  {(!x.picked && x.why_not) || x.share_why}
                </Box>
              ),
            },
            {
              head: "Claude's check",
              cell: x => <Check o={x.opinion} error={x.opinion_error} />,
            },
            { head: 'Price', num: true, cell: x => money(x.price, x.currency) },
            { head: 'Score', num: true, cell: x => score(x.score) },
            {
              head: 'Next',
              cell: x =>
                !added.has(x.symbol) && (
                  <Button size="small" disabled={busy} onClick={() => add(x)}>
                    Follow it
                  </Button>
                ),
            },
          ]}
        />
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ px: 2, py: 1.5, maxWidth: '100ch' }}
        >
          A score is the share of comparable stocks that this one beats, weighed by your strategy.
          It only decides which stocks Claude looks at. Neither the scores nor Claude&apos;s
          judgement have been tested on past data. What to buy, and how many, is under What to do.
        </Typography>
      </Section>
      <Section title={s.rules.from_bio ? "Claude's searches" : 'Your search'} padded>
        <Stack spacing={1} sx={{ maxWidth: '100ch' }}>
          {s.angles.map(a => (
            <Typography key={a.name} variant="body2">
              <b>{a.name}:</b> {qty(a.passed)} passed. {a.why && `${a.why}. `}
              {filterLines(a).join('; ') || 'Every kind of stock'}.
            </Typography>
          ))}
          {lost.map(x => (
            <Typography key={x.name} variant="body2">
              <b>Claude named {x.name}, left out:</b> {x.left_out}.
            </Typography>
          ))}
          {s.ideas_error && (
            <Typography variant="body2">
              Claude could name no companies itself: {s.ideas_error}
            </Typography>
          )}
          <Typography variant="body2" color="text.secondary">
            {qty(s.read)} companies were read in full, shared by the searches and the markets, the
            largest first.
            {s.rules.not_covered.length > 0 &&
              ` No filter can check: ${s.rules.not_covered.join('; ')}.`}
          </Typography>
        </Stack>
      </Section>
      <details>
        <summary>Not checked: {rest.length} stocks</summary>
        <Stack spacing={3} sx={{ mt: 2 }}>
          <Section title="With a score">
            <DataTable
              rows={scored.slice(0, 40)}
              rowKey={x => x.symbol}
              empty="None."
              columns={[stock, ...scores, { head: 'Why not', cell: x => x.why_not }]}
            />
            {scored.length > 40 && (
              <Typography variant="body2" sx={{ px: 2, py: 1.5 }}>
                And {scored.length - 40} with a lower score.
              </Typography>
            )}
          </Section>
          <Section title={`Left out before scoring: ${out.length}`}>
            <DataTable
              rows={out.slice(0, 40)}
              rowKey={x => x.symbol}
              empty="None."
              columns={[stock, { head: 'Why', cell: x => x.why_not }]}
            />
          </Section>
        </Stack>
      </details>
    </>
  );
}

/** The new stocks of a scan, as Claude gets to them. */
function Coming({ b, checks }: { b: Basket; checks: JobCheck[] }) {
  const mine = new Set([...b.assets, ...b.others].map(a => a.symbol));
  const fresh = checks.filter(x => !mine.has(x.symbol));
  if (!fresh.length) return null;
  return (
    <Section title={`Claude is checking ${fresh.length} new stocks`}>
      <DataTable
        rows={fresh}
        rowKey={x => x.symbol}
        empty=""
        columns={[
          {
            head: 'Stock',
            cell: x => (
              <Box sx={{ minWidth: 176 }}>
                <b>{ticker(x.symbol)}</b>
                <br />
                {x.name}
              </Box>
            ),
          },
          { head: "Claude's check", cell: x => <Asking x={x} /> },
        ]}
      />
      <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1.5 }}>
        Which are picked, and how much of each, follows when all are checked and compared.
      </Typography>
    </Section>
  );
}

export default function Find({
  b,
  checks,
  onBio,
  onStrategy,
}: {
  b: Basket;
  /** of the stocks that Claude looks at now */
  checks: JobCheck[];
  onBio: () => void;
  onStrategy: () => void;
}) {
  const finder = usePoll<Finder>(`/baskets/${b.id}/find`, 3_000);
  const reload = () => void finder.reload();
  return (
    <Loaded data={finder.data} error={finder.error}>
      {f => (
        <Stack spacing={3}>
          <Search b={b} f={f} reload={reload} onBio={onBio} onStrategy={onStrategy} />
          <Coming b={b} checks={checks} />
          {f.scan && <Results b={b} f={f} s={f.scan} reload={reload} />}
        </Stack>
      )}
    </Loaded>
  );
}

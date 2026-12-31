import { Alert, Box, LinearProgress, Link as MuiLink, Typography } from '@mui/material';
import { useEffect, useRef } from 'react';
import {
  day,
  ticker,
  usePoll,
  type Comparison,
  type Job,
  type JobCheck,
  type NowLine,
  type Opinion,
} from '../api';

export const CHECK = {
  fits: 'Nothing against it',
  wait: 'Wait',
  skip: 'Skip',
  stands: 'The reason stands',
  unclear: 'Not clear',
  broken: 'The reason is gone',
  '': '',
};

/** What Claude found on the web: the verdict, and folded what it rests on. */
export function Check({ o, error }: { o: Opinion | null; error?: string }) {
  if (!o?.verdict)
    return (
      <Typography variant="body2">{error ? `Not checked: ${error}` : 'Not checked yet'}</Typography>
    );
  return (
    <Typography variant="body2" component="div" sx={{ minWidth: 240, maxWidth: 560 }}>
      <b>{CHECK[o.verdict]}.</b> {o.summary}
      {o.price_view && (
        <div>
          <b>The price:</b> {o.price_view}
        </div>
      )}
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
    </Typography>
  );
}

/** What Claude says of all the stocks together. What it says of one is on its row. */
export function SideBySide({ c }: { c: Comparison }) {
  return (
    <>
      <Typography variant="body2">{c.summary}</Typography>
      {c.overlaps
        .filter(t => typeof t === 'string')
        .map(t => (
          <Typography key={t} variant="body2">
            <b>The same risk:</b> {t}
          </Typography>
        ))}
    </>
  );
}

const names = (some: string[]) => some.map(ticker).join(', ');

/** How far Claude is with one stock, and what it found, before all is saved. */
export function Asking({ x }: { x: JobCheck }) {
  if (!x.done)
    return (
      <Typography variant="body2" color="text.secondary">
        Claude is looking at it…
      </Typography>
    );
  return (
    <Typography variant="body2" sx={{ maxWidth: '100ch' }}>
      {x.error ? (
        <>
          <b>Not answered:</b> {x.error}
        </>
      ) : x.verdict ? (
        <>
          <b>Claude, just now: {CHECK[x.verdict]}.</b> {x.summary}
        </>
      ) : (
        'Claude has read it.'
      )}
    </Typography>
  );
}

/** What Claude says of one stock, under its figures in a list: its check, and the stock beside the others. */
export function Said({ x, asking }: { x: NowLine; asking?: JobCheck }) {
  if (asking) return <Asking x={asking} />;
  const c = x.case;
  if (!c?.verdict)
    return (
      <Typography variant="body2" color="text.secondary">
        {c?.error ? `Claude could not check it: ${c.error}` : 'Claude has not checked it yet.'}
      </Typography>
    );
  const { adds = '', same_risk = [], stronger = [] } = x.in_basket ?? {};
  // a reason of the app, such as a price that was reached, is not Claude's: it comes first
  const own = x.reason !== c.summary && x.reason !== c.share_why ? x.reason : '';
  const summary = own.includes(c.summary) ? '' : c.summary; // never twice
  const place = adds || (own.includes(c.share_why) ? '' : c.share_why);
  return (
    <Typography variant="body2" component="div" sx={{ maxWidth: '100ch' }}>
      {own && <div>{own.replace(/\.$/, '')}.</div>}
      <div>
        <b>
          Claude, {day(c.day)}
          {x.check_old && ' (too old to buy on)'}:
        </b>{' '}
        {CHECK[c.verdict]}. {summary}
      </div>
      {place && (
        <div>
          <b>In this basket:</b> {place}
        </div>
      )}
      {stronger.map(o => (
        <div key={o.symbol}>
          <b>{ticker(o.symbol)} looks stronger:</b> {o.why}
        </div>
      ))}
      {same_risk.map(o => (
        <div key={o.why}>
          <b>Same risk as {names(o.symbols)}:</b> {o.why}
        </div>
      ))}
    </Typography>
  );
}

/** How far Claude is with this basket. `onDone`: so that the page reads again. */
export function useJob(id: number, onDone: () => void): Job | null {
  const { data: job } = usePoll<Job>(`/baskets/${id}/job`, 3_000);
  const was = useRef(false);
  const running = job?.running ?? false;
  useEffect(() => {
    if (was.current && !running) onDone();
    was.current = running;
  }, [running, onDone]);
  return job;
}

export function Working({ job }: { job: Job | null }) {
  if (job?.running)
    return (
      <Box role="status">
        <Typography variant="body2" sx={{ mb: 1 }}>
          {job.step}. Leave the app open in a tab. Closed, it goes on when you open it again.
        </Typography>
        <LinearProgress aria-label="Claude is working" />
      </Box>
    );
  return job?.error ? <Alert severity="error">Claude did not finish: {job.error}</Alert> : null;
}

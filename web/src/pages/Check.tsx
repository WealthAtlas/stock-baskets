import { Alert, Box, LinearProgress, Link as MuiLink, Typography } from '@mui/material';
import { useEffect, useRef } from 'react';
import { LOCAL, ticker, usePoll, type Comparison, type Job, type Opinion } from '../api';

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

/** What Claude says of all the stocks together. */
export function SideBySide({ c }: { c: Comparison }) {
  return (
    <>
      <Typography variant="body2">{c.summary}</Typography>
      {c.weaker.map(x => (
        <Typography key={x.held + x.new} variant="body2">
          <b>
            {ticker(x.held)} looks weaker than {ticker(x.new)}:
          </b>{' '}
          {x.why}
        </Typography>
      ))}
      {c.overlaps.map(t => (
        <Typography key={t} variant="body2">
          <b>The same risk:</b> {t}
        </Typography>
      ))}
    </>
  );
}

/** How far Claude is with this basket. Tells when it is done, so that the page reads again. */
export function Working({ id, onDone }: { id: number; onDone: () => void }) {
  const { data: job } = usePoll<Job>(`/baskets/${id}/job`, 3_000);
  const was = useRef(false);
  const running = job?.running ?? false;
  useEffect(() => {
    if (was.current && !running) onDone();
    was.current = running;
  }, [running, onDone]);
  if (running)
    return (
      <Box role="status">
        <Typography variant="body2" sx={{ mb: 1 }}>
          {job?.step}.{' '}
          {LOCAL
            ? 'Leave the app open in a tab. Closed, it goes on when you open it again.'
            : 'You can leave this page.'}
        </Typography>
        <LinearProgress aria-label="Claude is working" />
      </Box>
    );
  return job?.error ? <Alert severity="error">Claude did not finish: {job.error}</Alert> : null;
}

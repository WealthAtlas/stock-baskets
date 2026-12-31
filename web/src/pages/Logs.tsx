import {
  Box,
  Button,
  ButtonBase,
  Card,
  FormControlLabel,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { Fragment, useState } from 'react';
import { api, usePoll } from '../api';
import { Loaded, PageHead } from '../ui';

interface Row {
  id: number;
  at: string;
  level: string;
  source: string;
  text: string;
  ms: number | null;
  /** it has a request or a response to open */
  more: boolean;
}

interface Data {
  sources: string[];
  rows: Row[];
}

const levelColor = (level: string) =>
  level === 'WARNING' ? 'warning.main' : level === 'ERROR' ? 'error.main' : undefined;

const took = (ms: number | null) =>
  // eslint-disable-next-line no-restricted-properties -- seconds: no shared format has them
  ms == null ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

/** JSON over several lines; anything else, and JSON that was cut short, as it is. */
function pretty(x: string) {
  try {
    return JSON.stringify(JSON.parse(x), null, 2);
  } catch {
    return x;
  }
}

function Body({ title, text }: { title: string; text: string | null }) {
  if (!text) return null;
  return (
    <Box sx={{ mt: 1 }}>
      <Typography variant="body2" color="text.secondary">
        {title}
      </Typography>
      <Box
        component="pre"
        tabIndex={0}
        aria-label={title}
        sx={{
          m: 0,
          maxHeight: 360,
          overflow: 'auto',
          fontSize: 12,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {pretty(text)}
      </Box>
    </Box>
  );
}

function Details({ id }: { id: number }) {
  const { data, error } = usePoll<{ request: string | null; response: string | null }>(
    `/logs/${id}`,
    3_600_000 // a row never changes
  );
  return (
    <Loaded data={data} error={error}>
      {d => (
        <>
          <Body title="Request" text={d.request} />
          <Body title="Response" text={d.response} />
        </>
      )}
    </Loaded>
  );
}

export default function Logs() {
  const [source, setSource] = useState('');
  const [problems, setProblems] = useState(false);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const query = new URLSearchParams({ source, problems: String(problems), q });
  const { data, error, reload } = usePoll<Data>(`/logs?${query}`, 1000);
  return (
    <Stack spacing={3}>
      <PageHead
        title="Logs"
        note="What the app did in this tab, newest first. Nothing is saved: a reload starts again. The background work is in the tab that was opened first."
      >
        <Button onClick={() => void api('/logs/clear', {}).then(reload)}>Clear</Button>
      </PageHead>
      <Stack direction="row" spacing={2} useFlexGap flexWrap="wrap" alignItems="center">
        <ToggleButtonGroup
          size="small"
          exclusive
          value={source}
          onChange={(_, x: string | null) => setSource(x ?? '')}
          aria-label="Source"
        >
          <ToggleButton value="">All</ToggleButton>
          {data?.sources.map(s => (
            <ToggleButton key={s} value={s}>
              {s}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <TextField
          size="small"
          type="search"
          label="Search"
          value={q}
          onChange={e => setQ(e.target.value)}
        />
        <FormControlLabel
          control={<Switch checked={problems} onChange={e => setProblems(e.target.checked)} />}
          label="Problems only"
        />
      </Stack>
      <Loaded data={data} error={error}>
        {data => (
          <>
            <Card sx={{ overflowX: 'auto' }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Your time</TableCell>
                    <TableCell>Source</TableCell>
                    <TableCell>What</TableCell>
                    <TableCell align="right">Took</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.rows.map(r => (
                    <Fragment key={r.id}>
                      <TableRow hover={r.more}>
                        <TableCell sx={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>
                          {new Date(r.at).toLocaleTimeString('en-GB')}
                        </TableCell>
                        <TableCell sx={{ verticalAlign: 'top' }}>{r.source}</TableCell>
                        <TableCell
                          sx={{
                            width: '100%',
                            color: levelColor(r.level),
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {r.more ? (
                            <ButtonBase
                              aria-expanded={open === r.id}
                              onClick={() => setOpen(open === r.id ? null : r.id)}
                              sx={{
                                font: 'inherit',
                                textAlign: 'left',
                                width: '100%',
                                display: 'block',
                              }}
                            >
                              {open === r.id ? '▾' : '▸'} {r.text}
                            </ButtonBase>
                          ) : (
                            r.text
                          )}
                        </TableCell>
                        <TableCell
                          align="right"
                          sx={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}
                        >
                          {took(r.ms)}
                        </TableCell>
                      </TableRow>
                      {open === r.id && (
                        <TableRow>
                          <TableCell colSpan={4}>
                            <Details id={r.id} />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  ))}
                </TableBody>
              </Table>
              {data.rows.length === 0 && (
                <Typography sx={{ p: 2 }} color="text.secondary">
                  Nothing logged that fits.
                </Typography>
              )}
            </Card>
          </>
        )}
      </Loaded>
    </Stack>
  );
}

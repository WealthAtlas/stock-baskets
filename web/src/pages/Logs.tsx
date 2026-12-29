import {
  Box,
  Button,
  ButtonBase,
  Card,
  FormControlLabel,
  MenuItem,
  Select,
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
import { day as dayText, usePoll } from '../api';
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
  days: string[];
  sources: string[];
  total: number;
  rows: Row[];
}

const PAGE = 500;
const levelColor = (level: string) =>
  level === 'WARNING'
    ? 'warning.main'
    : level === 'ERROR' || level === 'CRITICAL'
      ? 'error.main'
      : undefined;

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

function Details({ day, id }: { day: string; id: number }) {
  const { data, error } = usePoll<{ request: string | null; response: string | null }>(
    `/logs/${day}/${id}`,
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
  const [picked, setPicked] = useState(''); // '' = today, also after midnight
  const [source, setSource] = useState('');
  const [problems, setProblems] = useState(false);
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<number | null>(null);
  const query = new URLSearchParams({ source, problems: String(problems), q, limit: `${limit}` });
  if (picked) query.set('day', picked);
  const { data, error } = usePoll<Data>(`/logs?${query}`, 3000);
  const day = picked || data?.days[0] || '';
  return (
    <Stack spacing={3}>
      <PageHead
        title="Logs"
        note="What the pages, the scans, the price scripts, Yahoo and Claude did, newest first. Click a line with ▸ for its request and response. Kept for 14 days."
      />
      <Stack direction="row" spacing={2} useFlexGap flexWrap="wrap" alignItems="center">
        <Select
          size="small"
          value={picked}
          displayEmpty
          onChange={e => {
            setPicked(e.target.value);
            setOpen(null);
          }}
          inputProps={{ 'aria-label': 'Day' }}
        >
          <MenuItem value="">Today</MenuItem>
          {data?.days.slice(1).map(d => (
            <MenuItem key={d} value={d}>
              {dayText(d)}
            </MenuItem>
          ))}
        </Select>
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
                            <Details day={day} id={r.id} />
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
            {data.total > data.rows.length && (
              <Button onClick={() => setLimit(limit + PAGE)}>
                Load older ({data.total - data.rows.length} more)
              </Button>
            )}
          </>
        )}
      </Loaded>
    </Stack>
  );
}

import { ArrowBack } from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
  type TextFieldProps,
} from '@mui/material';
import { Fragment, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { glass } from './theme';

/** Colour of a gain or loss, for `sx`; zero and unknown stay plain. */
export const signColor = (x: number | null | undefined) =>
  !x ? undefined : x > 0 ? 'success.main' : 'error.main';

/** What `usePoll` returned: a loading bar at first, then the data. When a refresh fails, the last data stays on screen. */
export function Loaded<T>({
  data,
  error,
  children,
}: {
  data: T | null;
  error: string | null;
  children: (data: T) => ReactNode;
}) {
  if (data == null)
    return error ? (
      <Alert severity="error">{error}</Alert>
    ) : (
      <LinearProgress aria-label="Loading" />
    );
  return (
    <>
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          Not up to date, this is the last answer: {error}
        </Alert>
      )}
      {children(data)}
    </>
  );
}

export interface Column<T> {
  head: string;
  cell: (row: T) => ReactNode;
  /** a number: on the right */
  num?: boolean;
  bold?: boolean;
  color?: (row: T) => string | undefined;
}

/** A table to read. Put it in a `Section` or a `Paper` that scrolls sideways. */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty,
  below,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  empty: string;
  /** text on a row, under its figures and as wide as all of them */
  below?: (row: T) => ReactNode;
}) {
  if (rows.length === 0)
    return (
      <Typography sx={{ px: 2, pt: 1, pb: 2 }} color="text.secondary">
        {empty}
      </Typography>
    );
  return (
    <Table size="small">
      <TableHead>
        <TableRow>
          {columns.map(c => (
            <TableCell key={c.head} align={c.num ? 'right' : undefined}>
              {c.head}
            </TableCell>
          ))}
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map(r => (
          <Fragment key={rowKey(r)}>
            <TableRow>
              {columns.map(c => (
                <TableCell
                  key={c.head}
                  align={c.num ? 'right' : undefined}
                  sx={{
                    color: c.color?.(r),
                    fontWeight: c.bold ? 600 : undefined,
                    borderBottom: below && 0,
                  }}
                >
                  {c.cell(r)}
                </TableCell>
              ))}
            </TableRow>
            {below && (
              <TableRow>
                <TableCell colSpan={columns.length} sx={{ pt: 0, pb: 2 }}>
                  {below(r)}
                </TableCell>
              </TableRow>
            )}
          </Fragment>
        ))}
      </TableBody>
    </Table>
  );
}

export function PageHead({
  title,
  note,
  parent,
  children,
}: {
  title: string;
  note?: ReactNode;
  /** the page it was opened from */
  parent?: { label: string; to: string };
  children?: ReactNode;
}) {
  return (
    <Stack direction="row" spacing={1} alignItems="flex-start" flexWrap="wrap" useFlexGap>
      <Box sx={{ flex: 1, minWidth: 260 }}>
        {parent && (
          <Button
            component={Link}
            to={parent.to}
            size="small"
            startIcon={<ArrowBack />}
            sx={{ ml: -0.5, mb: 0.5, color: 'text.secondary' }}
          >
            {parent.label}
          </Button>
        )}
        <Typography variant="h4" component="h1" sx={{ overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        {note && (
          <Typography variant="body2" color="text.secondary">
            {note}
          </Typography>
        )}
      </Box>
      {children}
    </Stack>
  );
}

/** A titled card. `padded` for anything but a table, which runs to the edges. */
export function Section({
  title,
  action,
  padded,
  children,
}: {
  title: ReactNode;
  /** beside the title */
  action?: ReactNode;
  padded?: boolean;
  children: ReactNode;
}) {
  const side = padded ? { xs: 2, sm: 3 } : 2; // a table's cells keep 2 of their own
  return (
    <Card sx={{ height: '100%', overflowX: 'auto' }}>
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        sx={{ px: side, pt: side, pb: padded ? 2 : 1 }}
      >
        <Typography component="h2" variant="subtitle1">
          {title}
        </Typography>
        {action}
      </Stack>
      {padded ? <Box sx={{ px: side, pb: side }}>{children}</Box> : children}
    </Card>
  );
}

/** Whether something works, beside the title of its `Section`. `stopped`: it needs the user. */
export const Status = ({ label, is }: { label: string; is: 'on' | 'off' | 'stopped' }) => (
  <Chip
    size="small"
    label={label}
    color={({ on: 'primary', off: 'default', stopped: 'warning' } as const)[is]}
  />
);

/** What is here could not be backed up before it is replaced: the user stops, or goes on without. */
export const Unsaved = (p: { why: string | null; busy: boolean; onAnyway: () => void }) => (
  <Alert severity="error" sx={{ mt: 1 }}>
    {p.why}
    <Box sx={{ mt: 1 }}>
      <Button variant="outlined" loading={p.busy} onClick={p.onAnyway}>
        Replace it anyway
      </Button>
    </Box>
  </Alert>
);

export interface Figure {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  color?: string;
}

/** The figures that support a page's main one, on one sheet of glass. */
export function StatStrip({ stats }: { stats: Figure[] }) {
  return (
    <Card sx={[{ overflow: 'hidden' }, glass]}>
      <Box
        sx={{
          // each cell rules its top and left; the outer ones are pushed out of the card
          mt: '-1px',
          ml: '-1px',
          display: 'grid',
          gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(auto-fit, minmax(152px, 1fr))' },
          '& > div': { px: 2, py: 2, borderTop: 1, borderLeft: 1, borderColor: 'divider' },
        }}
      >
        {stats.map(s => (
          <Stat key={s.label} {...s} />
        ))}
      </Box>
    </Card>
  );
}

/** A page's figures: the first leads, large on the open ground, and the rest support it. */
export function StatRow({ stats: [lead, ...rest] }: { stats: Figure[] }) {
  return (
    <Stack spacing={2}>
      <Stat {...lead} size="h2" />
      <StatStrip stats={rest} />
    </Stack>
  );
}

/** Nothing here yet: what is missing, and the action that fills it. */
export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Stack
      alignItems="center"
      spacing={2}
      sx={{
        textAlign: 'center',
        px: 2,
        py: 6,
        border: '1px dashed',
        borderColor: 'divider',
        borderRadius: 2,
      }}
    >
      <Typography variant="h5" component="p">
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 440 }}>
        {children}
      </Typography>
      {action}
    </Stack>
  );
}

export function Stat({
  label,
  value,
  note,
  color,
  size = 'h5',
}: Figure & {
  /** h2 for the main figure of a page or a card */
  size?: 'h5' | 'h2';
}) {
  return (
    <Box>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography variant={size} component="div" sx={{ color, overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
      {note && (
        <Typography variant="body2" color="text.secondary">
          {note}
        </Typography>
      )}
    </Box>
  );
}

/** For a field that takes a number. */
export const NUMBER = { htmlInput: { inputMode: 'decimal' } } as const;

/** For a list of the browser's own, so that it opens at once and can be typed into. */
export const SELECT = { select: { native: true }, inputLabel: { shrink: true } } as const;

/** A field of a form, full width. */
export const Field = (p: TextFieldProps) => (
  <TextField
    size="small"
    fullWidth
    slotProps={p.type === 'date' ? { inputLabel: { shrink: true } } : undefined}
    {...p}
  />
);

/** A question with fields and one button that saves. It stays open, with the reason, when saving failed. */
export function FormDialog({
  title,
  action,
  busy,
  err,
  onSave,
  onClose,
  extra,
  children,
}: {
  title: string;
  action: string;
  busy: boolean;
  err: string | null;
  onSave: () => void;
  onClose: () => void;
  /** a second button, on the left */
  extra?: ReactNode;
  children: ReactNode;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave();
  };
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm">
      <form onSubmit={submit}>
        <DialogTitle>{title}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {children}
            {err && <Alert severity="error">Not saved: {err}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          {extra}
          <Box sx={{ flex: 1 }} />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" loading={busy}>
            {action}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

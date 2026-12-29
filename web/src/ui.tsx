import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Paper,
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
import type { FormEvent, ReactNode } from 'react';

// Set per theme in App.tsx. Green and red mean gain and loss only.
export const GREEN = 'var(--gain)';
export const RED = 'var(--loss)';

/** Side margins and width of a page's content. */
export const PAGE = {
  width: '100%',
  maxWidth: 1280,
  mx: 'auto',
  px: { xs: 2, md: 3, lg: 4 },
} as const;

/** Colour of a gain or loss; zero and unknown stay plain. */
export const signColor = (x: number | null | undefined) => (!x ? undefined : x > 0 ? GREEN : RED);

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
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  empty: string;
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
          <TableRow key={rowKey(r)}>
            {columns.map(c => (
              <TableCell
                key={c.head}
                align={c.num ? 'right' : undefined}
                sx={{ color: c.color?.(r), fontWeight: c.bold ? 600 : undefined }}
              >
                {c.cell(r)}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function PageHead({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Stack direction="row" spacing={1} alignItems="flex-start" flexWrap="wrap" useFlexGap>
      <Box sx={{ flex: 1, minWidth: 260 }}>
        <Typography variant="h5" component="h1">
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

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper sx={{ overflowX: 'auto' }}>
      <Typography component="h2" variant="subtitle1" sx={{ px: 2, pt: 1.5, pb: 1 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

export function Stat({
  label,
  value,
  note,
  color,
  size = 'h5',
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  color?: string;
  /** h3 for the one figure of a page */
  size?: 'h5' | 'h3';
}) {
  return (
    <Box>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography variant={size} component="div" sx={{ color }}>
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

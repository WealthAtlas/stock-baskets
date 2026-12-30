import { Alert, Button, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { Link } from 'react-router';
import { moment, usePoll, usePost, type BackupState } from './api';
import { Section } from './ui';

/** Everything on the page is read again from the restored database. */
function Restore({ at }: { at: string }) {
  const { busy, err, post } = usePost();
  return (
    <>
      <Button
        variant="outlined"
        loading={busy}
        onClick={async () => {
          if (await post('/backup/restore', {})) location.reload();
        }}
      >
        Restore the one of {moment(at)}
      </Button>
      {err && <Alert severity="error">Not restored: {err}</Alert>}
    </>
  );
}

function Offer() {
  const { data } = usePoll<{ at: string | null }>('/backup', 60_000);
  return data?.at ? (
    <Alert severity="info" sx={{ mb: 3 }} action={<Restore at={data.at} />}>
      There are no baskets in this browser, but there is a backup on this Mac.
    </Alert>
  ) : null;
}

/** On every page: an empty browser is one click away from the last backup, and a backup that fails is told. */
export function BackupNotice() {
  const { data } = usePoll<BackupState>('/backup/state', 60_000);
  if (data?.away) return null;
  if (data && (!data.runner.on || data.runner.refused))
    return (
      <Alert severity="warning" sx={{ mb: 3 }}>
        Without the code of the wealth-runner there are no new prices, no Claude and no backups.{' '}
        <Link to="/settings">Put it in Settings</Link>, or connect a device that is not the Mac to
        your sync there.
      </Alert>
    );
  if (data?.empty) return <Offer />;
  return data?.error ? (
    <Alert severity="warning" sx={{ mb: 3 }}>
      Your last changes are only in this browser, because the backup failed: {data.error}
    </Alert>
  ) : null;
}

export function BackupSection({
  state,
  again,
}: {
  state: Omit<BackupState, 'runner' | 'away'>;
  again: () => void;
}) {
  const { data, error, reload } = usePoll<{ at: string | null }>('/backup', 3_600_000);
  const save = usePost();
  const [sure, setSure] = useState(false);
  return (
    <Section title="Backup" padded>
      <Stack spacing={2} sx={{ maxWidth: 720 }}>
        <Typography variant="body2" color="text.secondary">
          Your data is in this browser. While the page is open, a copy is written to this Mac within
          a minute of each change, and once a day. The last 10 are kept, and the last of each of 30
          days. Last copy: {state.backed_up ? moment(state.backed_up) : 'none'}.
        </Typography>
        {(save.err || error) && <Alert severity="error">{save.err || error}</Alert>}
        <Stack direction="row" spacing={2} alignItems="center">
          <Button
            variant="outlined"
            loading={save.busy}
            disabled={state.empty}
            onClick={async () => {
              if (await save.post('/backup', {})) {
                again();
                void reload();
              }
            }}
          >
            Back up now
          </Button>
          {data?.at && !sure && <Button onClick={() => setSure(true)}>Restore the last one</Button>}
        </Stack>
        {data?.at && sure && (
          <>
            <Typography variant="body2">
              It takes the place of everything in this browser. What is here now is backed up first.
            </Typography>
            <Stack direction="row" spacing={2} alignItems="center">
              <Restore at={data.at} />
              <Button onClick={() => setSure(false)}>Cancel</Button>
            </Stack>
          </>
        )}
      </Stack>
    </Section>
  );
}

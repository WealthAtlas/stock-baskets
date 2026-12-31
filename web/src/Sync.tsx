import { ContentCopy } from '@mui/icons-material';
import { Alert, AlertTitle, Button, IconButton, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { moment, usePoll, usePost, type SyncState } from './api';
import { Field, Section, Status } from './ui';

/** On every page: what stops the sync until the user answers. */
export function SyncNotice() {
  const { data, reload } = usePoll<SyncState>('/sync', 15_000);
  const { busy, err, post } = usePost();
  if (data?.too_large)
    return (
      <Alert severity="error" sx={{ mb: 3 }}>
        {data.too_large}
      </Alert>
    );
  if (!data?.conflict) return null;
  const { saved, since } = data.conflict;
  const keep = async (copy: 'keep-local' | 'take-remote') => {
    if (await post('/sync/resolve', { keep: copy })) void reload();
  };
  return (
    <Alert severity="warning" sx={{ mb: 3 }}>
      <AlertTitle>This device and the cloud have both changed</AlertTitle>
      <Typography variant="body2">
        Nothing is synced until you keep one of them. The changes of the other are lost.
        {since && ` This device has changes since ${moment(since)}.`}
        {saved && ` The cloud was last saved ${moment(saved)}.`}
        {!data.away && ' Taking the cloud’s writes a backup of this device to the Mac first.'}
      </Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mt: 2 }}>
        <Button variant="outlined" loading={busy} onClick={() => keep('keep-local')}>
          Keep this device’s
        </Button>
        <Button variant="outlined" loading={busy} onClick={() => keep('take-remote')}>
          Take the cloud’s
        </Button>
      </Stack>
      {err && <Typography variant="body2">Not done: {err}</Typography>}
    </Alert>
  );
}

function Connect({ again }: { again: () => void }) {
  const [x, setX] = useState({ key: '', passphrase: '' });
  const { busy, err, post } = usePost();
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: { target: { value: string } }) => setX({ ...x, [k]: e.target.value }),
  });
  const send = async () => {
    if (await post(x.key.trim() ? '/sync/link' : '/sync/setup', x)) again();
  };
  return (
    <>
      <Typography variant="body2">
        On the Mac, or whichever device has the baskets, choose a passphrase. On any other, give the
        key ID that it shows, and the same passphrase.
      </Typography>
      <Field
        label="Key ID"
        {...field('key')}
        helperText="Empty on the first device. It is not the one of Wealth Atlas"
      />
      <Field
        label="Passphrase"
        type="password"
        {...field('passphrase')}
        helperText="Encrypts your data. It can’t be recovered"
      />
      {x.key.trim() && (
        <Alert severity="warning">
          What the cloud has takes the place of everything on this device.
        </Alert>
      )}
      {err && <Alert severity="error">Not connected: {err}</Alert>}
      <div>
        <Button variant="outlined" loading={busy} disabled={!x.passphrase.trim()} onClick={send}>
          {x.key.trim() ? 'Connect and replace' : 'Turn on'}
        </Button>
      </div>
    </>
  );
}

/** To paste on the other device. */
function KeyId({ id }: { id: string }) {
  const [said, setSaid] = useState('');
  const copy = () =>
    navigator.clipboard.writeText(id).then(
      () => setSaid('Copied.'),
      () => setSaid('Not copied: select it instead.')
    );
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        Key ID: <code>{id}</code>
      </Typography>
      <IconButton size="small" aria-label="Copy the key ID" onClick={copy}>
        <ContentCopy fontSize="small" />
      </IconButton>
      <Typography variant="body2" role="status">
        {said}
      </Typography>
    </Stack>
  );
}

function SyncStatus({ x }: { x: SyncState }) {
  if (!x.key) return <Status is="off" label="Off" />;
  return x.conflict || x.too_large ? (
    <Status is="stopped" label="Stopped" />
  ) : (
    <Status is="on" label="On" />
  );
}

export function SyncSection({ again }: { again: () => void }) {
  const { data, reload } = usePoll<SyncState>('/sync', 15_000);
  const { busy, err, post } = usePost();
  if (!data) return null;
  const changed = () => {
    void reload();
    again();
  };
  return (
    <Section title="Sync" action={<SyncStatus x={data} />} padded>
      <Stack spacing={2} sx={{ maxWidth: 720 }}>
        <Typography variant="body2" color="text.secondary">
          The same baskets on your phone and your Mac, encrypted before they leave the device. The
          Mac gets the prices and runs Claude; the phone shows them and records trades. Scans and
          the Claude settings stay on the Mac.
        </Typography>
        {!data.on && <Typography variant="body2">This build has no cloud to sync with.</Typography>}
        {data.on && !data.key && <Connect again={changed} />}
        {data.key && (
          <>
            <KeyId id={data.key} />
            <Typography variant="body2">
              Last sync: {data.at ? moment(data.at) : 'none'}.
              {data.unsent && ' There are changes that are not sent yet.'}
            </Typography>
            {err && <Alert severity="error">{err}</Alert>}
            <div>
              <Button
                loading={busy}
                onClick={async () => {
                  if (await post('/sync/unlink', {})) changed();
                }}
              >
                Disconnect
              </Button>
            </div>
          </>
        )}
      </Stack>
    </Section>
  );
}

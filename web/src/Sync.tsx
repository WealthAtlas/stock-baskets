import { ContentCopy } from '@mui/icons-material';
import {
  Alert,
  AlertTitle,
  Button,
  IconButton,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import { Link } from 'react-router';
import { moment, usePoll, usePost, type SyncState } from './api';
import { Field, Section, Status, Unsaved } from './ui';

/** On every page: what stops the sync until the user does something. */
export function SyncNotice() {
  const { data, reload } = usePoll<SyncState>('/sync', 15_000);
  const { busy, err, unsaved, post } = usePost();
  // a conflict comes first: its answers are the only exit, also when the data is too large
  if (data?.too_large && !data.conflict)
    return (
      <Alert severity="error" sx={{ mb: 3 }}>
        <AlertTitle>Sync has stopped saving</AlertTitle>
        {data.too_large}
      </Alert>
    );
  if (data?.relink)
    return (
      <Alert severity="error" sx={{ mb: 3 }}>
        <AlertTitle>This device has stopped syncing</AlertTitle>
        Its passphrase is missing. If it has changes that the others lack, export a{' '}
        <Link to="/settings/backup">backup file</Link> first. Then disconnect and connect again in{' '}
        <Link to="/settings/sync">Sync</Link>.
      </Alert>
    );
  if (!data?.conflict) return null;
  const { saved, since } = data.conflict;
  const keep = async (copy: 'keep-local' | 'take-remote', anyway = false) => {
    if (await post('/sync/resolve', { keep: copy, anyway })) void reload();
  };
  return (
    <Alert severity="warning" sx={{ mb: 3 }}>
      <AlertTitle>This device and the cloud have both changed</AlertTitle>
      <Typography variant="body2">
        Nothing is synced until you keep one of them. The changes of the other are lost.
        {since && ` This device has changes since ${moment(since)}.`}
        {saved && ` The cloud was last saved ${moment(saved)}.`}
        {!data.away && ' Taking the cloud’s backs up this device first.'}
      </Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 2 }}>
        <Button variant="outlined" loading={busy} onClick={() => keep('keep-local')}>
          Keep this device’s
        </Button>
        <Button variant="outlined" loading={busy} onClick={() => keep('take-remote')}>
          Take the cloud’s
        </Button>
      </Stack>
      {data.too_large && (
        <Typography variant="body2" sx={{ mt: 1 }}>
          {data.too_large}
        </Typography>
      )}
      {unsaved ? (
        <Unsaved why={err} busy={busy} onAnyway={() => keep('take-remote', true)} />
      ) : (
        err && <Typography variant="body2">Not done: {err}</Typography>
      )}
    </Alert>
  );
}

function Connect({ again }: { again: () => void }) {
  const [how, setHow] = useState<'setup' | 'link'>('setup');
  const [x, setX] = useState({ key: '', passphrase: '' });
  const { busy, err, unsaved, post } = usePost();
  const linking = how === 'link';
  const field = (k: keyof typeof x) => ({
    value: x[k],
    disabled: busy,
    onChange: (e: { target: { value: string } }) => setX({ ...x, [k]: e.target.value }),
  });
  const send = async (anyway = false) => {
    if (await post(`/sync/${how}`, { ...x, anyway })) again();
  };
  return (
    <>
      <ToggleButtonGroup
        size="small"
        exclusive
        disabled={busy}
        value={how}
        onChange={(_, chosen: typeof how | null) => chosen && setHow(chosen)}
        aria-label="How to start"
      >
        <ToggleButton value="setup">First device</ToggleButton>
        <ToggleButton value="link">Another device</ToggleButton>
      </ToggleButtonGroup>
      <Typography variant="body2">
        {linking
          ? 'Give the key ID that Settings → Sync shows on the first device, and the same passphrase.'
          : 'On the device that has your data, choose a passphrase. It then shows a key ID for the others.'}
      </Typography>
      {linking && (
        <Field label="Key ID" {...field('key')} helperText="It is not the one of Wealth Atlas" />
      )}
      <Field
        label="Passphrase"
        type="password"
        {...field('passphrase')}
        helperText="Encrypts your data. It can’t be recovered"
      />
      {linking && (
        <Alert severity="warning">
          What the cloud has takes the place of everything on this device.
        </Alert>
      )}
      {linking && unsaved ? (
        <Unsaved why={err} busy={busy} onAnyway={() => send(true)} />
      ) : (
        err && <Alert severity="error">Not connected: {err}</Alert>
      )}
      <Button
        variant="contained"
        loading={busy}
        disabled={!x.passphrase.trim() || (linking && !x.key.trim())}
        sx={{ alignSelf: 'flex-start' }}
        onClick={() => send()}
      >
        {linking ? 'Connect and replace' : 'Turn on'}
      </Button>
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
  return x.conflict || x.too_large || x.relink ? (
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
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          The same baskets on all your devices, encrypted before they leave the device. A device
          with a runner gets the prices and runs Claude; one without shows them and records trades.
          Scans and the Claude settings stay on the device they were made on.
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
            <Button
              loading={busy}
              sx={{ alignSelf: 'flex-start' }}
              onClick={async () => {
                if (await post('/sync/unlink', {})) changed();
              }}
            >
              Disconnect
            </Button>
          </>
        )}
      </Stack>
    </Section>
  );
}

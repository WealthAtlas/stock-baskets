import { Download, Upload } from '@mui/icons-material';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, moment, usePoll, usePost, type BackupState, type SettingsPage } from './api';
import { Section, Status, Unsaved } from './ui';

/** Everything on the page is read again from the restored database. */
function Restore({ at, onCancel }: { at: string; onCancel?: () => void }) {
  const { busy, err, post } = usePost();
  return (
    <>
      <Button
        variant="outlined"
        loading={busy}
        onClick={async () => {
          if (await post('/backup/restore', { at })) location.reload();
        }}
      >
        Restore the one of {moment(at)}
      </Button>
      {onCancel && (
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      )}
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
        Without the wealth-runner there are no new prices, no Claude and no backups.{' '}
        <Link to="/settings/runner">Set it up</Link>, or, on a device that is not the Mac,{' '}
        <Link to="/settings/sync">connect to your sync</Link>.
      </Alert>
    );
  if (data?.empty) return <Offer />;
  return data?.error ? (
    <Alert severity="warning" sx={{ mb: 3 }}>
      Your last changes are only in this browser, because the backup failed: {data.error}
    </Alert>
  ) : null;
}

function Automatic({ p, again }: { p: SettingsPage; again: () => void }) {
  const { data, error, reload } = usePoll<{ at: string | null }>('/backup', 3_600_000);
  const save = usePost();
  const [sure, setSure] = useState(false);
  const { backup, runner } = p;
  const on = runner.on && !runner.refused;
  const status = !on ? (
    <Status is="off" label="Off" />
  ) : backup.error ? (
    <Status is="stopped" label="Failed" />
  ) : (
    <Status is="on" label="On" />
  );
  return (
    <Section title="Automatic backup" action={status} padded>
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          While the app is open, a copy is written to this Mac within a minute of each change, and
          once a day. The last 10 are kept, and the last of each of 30 days.
        </Typography>
        {!on && (
          <Typography variant="body2">
            It needs the wealth-runner: <Link to="/settings/runner">set it up</Link> first.
          </Typography>
        )}
        {on && (
          <>
            {(save.err || error || backup.error) && (
              <Alert severity="error">
                The last try failed: {save.err || error || backup.error}
              </Alert>
            )}
            <Typography variant="body2">
              Last copy: {backup.backed_up ? moment(backup.backed_up) : 'none'}
            </Typography>
            <Stack direction="row" spacing={1} alignItems="center">
              <Button
                variant="contained"
                loading={save.busy}
                disabled={backup.empty}
                onClick={async () => {
                  if (await save.post('/backup', {})) {
                    again();
                    void reload();
                  }
                }}
              >
                Back up now
              </Button>
              {data?.at && !sure && (
                <Button
                  onClick={() => {
                    void reload(); // a newer one may have been written since
                    setSure(true);
                  }}
                >
                  Restore the last one
                </Button>
              )}
            </Stack>
            {data?.at && sure && (
              <Alert severity="warning">
                It takes the place of everything in this browser. What is here now is backed up
                first.
                <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 1 }}>
                  <Restore at={data.at} onCancel={() => setSure(false)} />
                </Stack>
              </Alert>
            )}
            <Typography variant="caption" color="text.secondary">
              For an older one, import its file below, from ~/Library/Application
              Support/wealth-runner/backups/stock-baskets (⌘⇧G in the file dialog). What a restore,
              a file or the cloud replaced is in its folder “replaced”.
            </Typography>
          </>
        )}
      </Stack>
    </Section>
  );
}

function BackupFile({ p }: { p: SettingsPage }) {
  const [chosen, setChosen] = useState<File | null>(null);
  const [wrong, setWrong] = useState('');
  const { busy, err, unsaved, post } = usePost();
  const save = async () => {
    setWrong('');
    try {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(await api('/backup/file'))], { type: 'application/json' })
      );
      const at = new Date().toISOString().replace(/[:.]/g, '-');
      const link = Object.assign(document.createElement('a'), {
        href: url,
        download: `stock-baskets-backup-${at}.json`,
      });
      link.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setWrong(`Not exported: ${(e as Error).message}`);
    }
  };
  const put = async (anyway = false) => {
    if (!chosen) return;
    setWrong('');
    let file: unknown;
    try {
      file = JSON.parse(await chosen.text());
    } catch {
      return setWrong('Not imported: this is not a JSON file');
    }
    if (await post('/backup/file', { file, anyway })) location.reload();
  };
  return (
    <Section title="Backup file" padded>
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          Export your data as a JSON file, or import it from one.
        </Typography>
        <Stack direction="row" spacing={1}>
          <Button variant="outlined" startIcon={<Download />} disabled={busy} onClick={save}>
            Export
          </Button>
          <Button variant="outlined" component="label" startIcon={<Upload />} disabled={busy}>
            Import
            <input
              type="file"
              accept=".json"
              hidden
              onChange={e => {
                setWrong('');
                setChosen(e.target.files?.[0] ?? null);
                e.target.value = ''; // so the same file can be chosen again
              }}
            />
          </Button>
        </Stack>
        {chosen && (
          <Alert severity="warning">
            “{chosen.name}” takes the place of everything in this browser.{' '}
            {p.runner.on
              ? 'What is here now is backed up first.'
              : 'Export what is here first if you may want it back.'}
            <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
              <Button variant="outlined" loading={busy} onClick={() => put()}>
                Import and replace
              </Button>
              <Button disabled={busy} onClick={() => setChosen(null)}>
                Cancel
              </Button>
            </Stack>
          </Alert>
        )}
        {wrong && <Alert severity="error">{wrong}</Alert>}
        {chosen && unsaved ? (
          <Unsaved why={err} busy={busy} onAnyway={() => put(true)} />
        ) : (
          chosen && err && <Alert severity="error">Not imported: {err}</Alert>
        )}
      </Stack>
    </Section>
  );
}

export function BackupSection({ p, again }: { p: SettingsPage; again: () => void }) {
  return (
    <>
      {!p.away && <Automatic p={p} again={again} />}
      <BackupFile p={p} />
    </>
  );
}

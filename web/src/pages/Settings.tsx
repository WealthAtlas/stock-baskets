import { Alert, Button, Card, Stack, Typography } from '@mui/material';
import { useState, type FormEvent } from 'react';
import { BackupSection } from '../Backup';
import { SyncSection } from '../Sync';
import { moment, usePoll, usePost, type SettingsPage } from '../api';
import { Field, Loaded, PageHead, Section, SELECT } from '../ui';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

function Form({ p }: { p: SettingsPage }) {
  const [x, setX] = useState(p.settings);
  /** what the last button did */
  const [done, setDone] = useState('');
  const save = usePost();
  const attempt = usePost();
  const field = (k: keyof typeof x) => ({
    value: x[k],
    onChange: (e: { target: { value: string } }) => {
      setDone('');
      setX({ ...x, [k]: e.target.value });
    },
  });
  const send = async () => {
    const r = await save.post('/settings', x);
    setDone(r ? 'Saved.' : '');
    return Boolean(r);
  };
  const tryClaude = async () => {
    if (!(await send())) return;
    setDone('');
    const r = await attempt.post<{ seconds: number }>('/settings/try-claude', {});
    if (r) setDone(`Saved. Claude answered in ${r.seconds} s.`);
  };
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void send();
      }}
    >
      <Stack spacing={3}>
        <Card sx={{ p: 2 }}>
          <Stack spacing={2} sx={{ maxWidth: 720 }}>
            <div>
              <Typography component="h2" variant="subtitle1">
                Claude
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Finds stocks from the bio and checks them on the web, through the Claude Code CLI.
                “Discuss with Claude” opens the same command.
              </Typography>
            </div>
            <Field
              label="Command"
              {...field('command')}
              helperText="Such as claude-sahaj, or claude-personal --provider anthropic. A program, not an alias"
            />
            <Stack direction="row" spacing={2}>
              <Field select label="Model" slotProps={SELECT} {...field('model')}>
                {p.models.map(m => (
                  <option key={m}>{m}</option>
                ))}
              </Field>
              <Field
                select
                label="Effort"
                slotProps={SELECT}
                {...field('effort')}
                helperText="More takes longer and uses more of your limit"
              >
                {EFFORTS.map(m => (
                  <option key={m}>{m}</option>
                ))}
              </Field>
            </Stack>
            {attempt.err && <Alert severity="error">{attempt.err}</Alert>}
            <Stack direction="row" spacing={2} alignItems="center">
              <Button variant="outlined" onClick={tryClaude} loading={attempt.busy}>
                Save and try Claude
              </Button>
            </Stack>
          </Stack>
        </Card>
        {save.err && <Alert severity="error">Not saved: {save.err}</Alert>}
        <Stack direction="row" spacing={2} alignItems="center">
          <Button type="submit" variant="contained" loading={save.busy}>
            Save settings
          </Button>
          {done && <Typography variant="body2">{done}</Typography>}
        </Stack>
      </Stack>
    </form>
  );
}

/** A code that this browser keeps, to paste once. */
function Code(p: {
  title: string;
  about: string;
  on: boolean;
  /** of the file that has the code */
  file: string;
  refused: boolean;
  path: string;
  again: () => void;
}) {
  const [code, setCode] = useState('');
  const { busy, err, post } = usePost();
  const save = async (x: string) => {
    if (await post(p.path, { code: x })) {
      setCode('');
      p.again();
    }
  };
  const works = p.on && !p.refused;
  return (
    <Section title={p.title} padded>
      <Stack spacing={2} sx={{ maxWidth: 720 }}>
        <Typography variant="body2" color="text.secondary">
          {p.about}
        </Typography>
        {!works && (
          <Typography variant="body2">
            Copy the code once, in a terminal: <code>pbcopy &lt; {p.file}</code>
          </Typography>
        )}
        {p.on && p.refused && (
          <Alert severity="error">The code is not the right one. Paste it again.</Alert>
        )}
        {err && <Alert severity="error">Not saved: {err}</Alert>}
        {works ? (
          <div>
            <Button loading={busy} onClick={() => save('')}>
              Turn off
            </Button>
          </div>
        ) : (
          <Stack direction="row" spacing={2} alignItems="center">
            <Field
              label="Code"
              type="password"
              value={code}
              onChange={(e: { target: { value: string } }) => setCode(e.target.value)}
            />
            <Button
              variant="outlined"
              loading={busy}
              disabled={!code.trim()}
              sx={{ flexShrink: 0 }}
              onClick={() => save(code)}
            >
              Turn on
            </Button>
          </Stack>
        )}
      </Stack>
    </Section>
  );
}

function RunnerSection({ p, again }: { p: SettingsPage; again: () => void }) {
  const about =
    'The wealth-runner on this Mac gets the prices, runs Claude and writes the backups for this page. It runs what it is told, so it asks for a code.';
  return (
    <Code
      title="Wealth runner"
      about={p.runner.on && !p.runner.refused ? `${about} It is on.` : about}
      file="~/Library/Application\ Support/wealth-runner/code"
      path="/runner-code"
      {...p.runner}
      again={again}
    />
  );
}

/** Lets a session of Claude Code in this repo work with the baskets. */
function ClaudeCode({ p, again }: { p: SettingsPage; again: () => void }) {
  const { on, said } = p.claude_code;
  const refused = said === 'refused';
  const last = said ? `Last connected ${moment(said)}.` : 'It has not connected yet.';
  const about =
    'A session of Claude Code in the stock-baskets folder, also the one that “Discuss with Claude” opens, reads and changes the baskets of this browser while this page is open.';
  return (
    <Code
      title="Claude Code"
      about={on && !refused ? `${about} It is on. ${last}` : about}
      file="stock-baskets/mcp/.token"
      path="/claude-code"
      on={on}
      refused={refused}
      again={again}
    />
  );
}

export default function Settings() {
  const { data, error, reload } = usePoll<SettingsPage>('/settings', 3_600_000);
  return (
    <Stack spacing={3}>
      <PageHead title="Settings" />
      <Loaded data={data} error={error}>
        {p => (
          <>
            {/* every page and the work beside them start again with the code */}
            <RunnerSection p={p} again={() => location.reload()} />
            <SyncSection again={reload} />
            {!p.away && (
              <>
                <BackupSection state={p.backup} again={reload} />
                <ClaudeCode p={p} again={reload} />
                <Form p={p} />
              </>
            )}
          </>
        )}
      </Loaded>
    </Stack>
  );
}

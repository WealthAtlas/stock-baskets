import { Alert, Button, Card, Stack, Typography } from '@mui/material';
import { useState, type FormEvent } from 'react';
import { BackupSection } from '../Backup';
import { day, moment, usePoll, usePost, type SettingsPage } from '../api';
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
                {x.command === undefined &&
                  ' Which command runs it is set in wealth-runner/settings.json.'}
              </Typography>
            </div>
            {x.command !== undefined && (
              <Field
                label="Command"
                required
                {...field('command')}
                helperText="claude-personal needs --provider: without it, it uses the provider that was used last"
              />
            )}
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
        {p.home && (
          <Typography variant="body2" color="text.secondary">
            Your data is in {p.home}. Last copy: {day(p.last_copy)}. A copy is made before the first
            change of each day.
          </Typography>
        )}
      </Stack>
    </form>
  );
}

/** Alerts by the ntfy app; `open`: only while the page is. The name of the topic is all that keeps others from reading them. */
function Phone({ topic, open, again }: { topic: string; open: boolean; again: () => void }) {
  const turn = usePost();
  const test = usePost();
  const [sent, setSent] = useState(false);
  const set = async (on: boolean) => {
    setSent(false);
    if (await turn.post('/phone', { on })) again();
  };
  return (
    <Section title="Alerts on your phone" padded>
      <Stack spacing={2} sx={{ maxWidth: 720 }}>
        <Typography variant="body2" color="text.secondary">
          {open ? 'While this page is open, the app' : 'The app'} looks at your baskets every 30
          minutes while their markets are open. What is new under To do is sent through ntfy.sh, a
          free public service: the names of the basket and the stock, what to do and why, never
          amounts. Anyone who knows the topic can read it.
        </Typography>
        {topic ? (
          <>
            <Typography variant="body2">
              Install the ntfy app on your phone and subscribe to this topic:
            </Typography>
            <Typography sx={{ overflowWrap: 'anywhere', userSelect: 'all', fontWeight: 600 }}>
              {topic}
            </Typography>
            <Stack direction="row" spacing={2} alignItems="center">
              <Button
                variant="outlined"
                loading={test.busy}
                onClick={async () => {
                  setSent(false);
                  setSent(Boolean(await test.post('/phone/test', {})));
                }}
              >
                Send a test
              </Button>
              <Button loading={turn.busy} onClick={() => set(false)}>
                Turn off
              </Button>
              {sent && (
                <Typography variant="body2">Sent. It should be on your phone now.</Typography>
              )}
            </Stack>
          </>
        ) : (
          <div>
            <Button variant="outlined" loading={turn.busy} onClick={() => set(true)}>
              Turn on alerts
            </Button>
          </div>
        )}
        {(turn.err || test.err) && <Alert severity="error">{turn.err || test.err}</Alert>}
      </Stack>
    </Section>
  );
}

/** Lets a session of Claude Code in this repo work with the baskets. */
function ClaudeCode({ on, said, again }: { on: boolean; said: string; again: () => void }) {
  const [code, setCode] = useState('');
  const { busy, err, post } = usePost();
  const save = async (x: string) => {
    if (await post('/claude-code', { code: x })) {
      setCode('');
      again();
    }
  };
  const last = said ? `Last connected ${moment(said)}.` : 'It has not connected yet.';
  return (
    <Section title="Claude Code" padded>
      <Stack spacing={2} sx={{ maxWidth: 720 }}>
        <Typography variant="body2" color="text.secondary">
          A session of Claude Code in the stock-baskets folder, also the one that “Discuss with
          Claude” opens, reads and changes the baskets of this browser while this page is open. It
          needs the code in stock-baskets/mcp/.token once.
          {on && said !== 'refused' && ` It is on. ${last}`}
        </Typography>
        {said === 'refused' && (
          <Alert severity="error">The code is not the one in mcp/.token. Paste it again.</Alert>
        )}
        {err && <Alert severity="error">Not saved: {err}</Alert>}
        {on && said !== 'refused' ? (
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

export default function Settings() {
  const { data, error, reload } = usePoll<SettingsPage>('/settings', 3_600_000);
  return (
    <Stack spacing={3}>
      <PageHead title="Settings" />
      <Loaded data={data} error={error}>
        {p => (
          <>
            <Phone topic={p.topic} open={Boolean(p.backup)} again={reload} />
            {p.backup && <BackupSection state={p.backup} again={reload} />}
            {p.claude_code && <ClaudeCode {...p.claude_code} again={reload} />}
            <Form p={p} />
          </>
        )}
      </Loaded>
    </Stack>
  );
}

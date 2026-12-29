import { Alert, Button, Card, Stack, Typography } from '@mui/material';
import { useState, type FormEvent } from 'react';
import { day, usePoll, usePost, type SettingsPage } from '../api';
import { Field, Loaded, PageHead, SELECT } from '../ui';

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
              </Typography>
            </div>
            <Field
              label="Command"
              required
              {...field('command')}
              helperText="claude-personal needs --provider: without it, it uses the provider that was used last"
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
        <Typography variant="body2" color="text.secondary">
          Your data is in {p.home}. Last copy: {day(p.last_copy)}. A copy is made before the first
          change of each day.
        </Typography>
      </Stack>
    </form>
  );
}

export default function Settings() {
  const { data, error } = usePoll<SettingsPage>('/settings', 3_600_000);
  return (
    <Stack spacing={3}>
      <PageHead title="Settings" />
      <Loaded data={data} error={error}>
        {p => <Form p={p} />}
      </Loaded>
    </Stack>
  );
}

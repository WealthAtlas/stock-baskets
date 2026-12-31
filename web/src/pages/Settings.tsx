import {
  Alert,
  Box,
  Button,
  List,
  ListItemButton,
  ListItemText,
  Stack,
  Tab,
  Tabs,
  Typography,
  useMediaQuery,
  type Theme,
} from '@mui/material';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { BackupSection } from '../Backup';
import { SyncSection } from '../Sync';
import { moment, usePoll, usePost, version, type SettingsPage } from '../api';
import { Field, Loaded, PageHead, Section, SELECT, Status } from '../ui';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

function AskClaude({ p }: { p: SettingsPage }) {
  const [x, setX] = useState(p.settings);
  /** what the last button did */
  const [done, setDone] = useState('');
  const save = usePost();
  const attempt = usePost();
  const ready = p.runner.on && !p.runner.refused;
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
  const test = async () => {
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
      <Section title="Ask Claude in the app" padded>
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">
            Finds stocks from the bio and checks them on the web, through Claude Code on this Mac.
            “Discuss with Claude” opens the same command. These settings stay in this browser.
          </Typography>
          {!ready && (
            <Typography variant="body2">
              It needs the wealth-runner: <Link to="/settings/runner">set it up</Link> first.
            </Typography>
          )}
          <Field
            label="Command"
            {...field('command')}
            helperText="Such as claude-sahaj, or claude-personal --provider anthropic. A program, not an alias"
          />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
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
          {save.err && <Alert severity="error">Not saved: {save.err}</Alert>}
          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
            <Button type="submit" variant="contained" loading={save.busy}>
              Save
            </Button>
            <Button onClick={test} loading={attempt.busy} disabled={!ready}>
              Save and test
            </Button>
            {done && <Typography variant="body2">{done}</Typography>}
          </Stack>
        </Stack>
      </Section>
    </form>
  );
}

/** A secret that this browser keeps, to paste once. */
function Pasted(p: {
  title: string;
  about: string;
  /** what the field and the status call it */
  name: string;
  on: boolean;
  /** of the file that has it */
  file: string;
  refused: boolean;
  path: string;
  again: () => void;
  /** while it is on */
  children?: ReactNode;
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
  const status = works ? (
    <Status is="on" label="On" />
  ) : p.on ? (
    <Status is="stopped" label="Refused" />
  ) : (
    <Status is="off" label="Off" />
  );
  return (
    <Section title={p.title} action={status} padded>
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          {p.about}
        </Typography>
        {works && p.children}
        {p.on && p.refused && (
          <Alert severity="error">The {p.name.toLowerCase()} is not the right one.</Alert>
        )}
        {err && <Alert severity="error">Not saved: {err}</Alert>}
        {works ? (
          <Button loading={busy} sx={{ alignSelf: 'flex-start' }} onClick={() => save('')}>
            Turn off
          </Button>
        ) : (
          <>
            <Field
              label={p.name}
              type="password"
              autoComplete="off"
              value={code}
              onChange={(e: { target: { value: string } }) => setCode(e.target.value)}
              helperText={
                <>
                  Copy it in a terminal: <code>pbcopy &lt; {p.file}</code>
                </>
              }
            />
            <Button
              variant="contained"
              loading={busy}
              disabled={!code.trim()}
              sx={{ alignSelf: 'flex-start' }}
              onClick={() => save(code)}
            >
              Turn on
            </Button>
          </>
        )}
      </Stack>
    </Section>
  );
}

function RunnerSection({ p }: { p: SettingsPage }) {
  return (
    <Pasted
      title="Wealth runner"
      about="The wealth-runner on this Mac gets the prices, runs Claude and writes the backups for this page. Whoever has its access key can run anything on this Mac, so the key stays in this browser."
      name="Access key"
      file="~/Library/Application\ Support/wealth-runner/code"
      path="/runner-code"
      {...p.runner}
      // every page and the work beside them start again with the key
      again={() => location.reload()}
    />
  );
}

/** Lets a session of Claude Code in this repo work with the baskets. */
function ClaudeCode({ p, again }: { p: SettingsPage; again: () => void }) {
  const { on, said } = p.claude_code;
  return (
    <Pasted
      title="Claude Code"
      about="Lets a Claude Code session in the stock-baskets folder, also the one that “Discuss with Claude” opens, read and change your baskets while this page is open. What it reads is sent to Anthropic."
      name="Pairing code"
      file="stock-baskets/mcp/.token"
      path="/claude-code"
      on={on}
      refused={said === 'refused'}
      again={again}
    >
      <Typography variant="body2">
        {said ? `Last connected ${moment(said)}.` : 'It has not connected yet.'}
      </Typography>
    </Pasted>
  );
}

const SECTIONS = [
  { id: 'runner', label: 'Runner' },
  { id: 'claude', label: 'Claude', ofMac: true },
  { id: 'sync', label: 'Sync' },
  { id: 'backup', label: 'Backup' },
];

/** `/settings/:section`: a list beside the section, or tabs above it in a narrow window. */
function SectionNav({ sections, current }: { sections: typeof SECTIONS; current: string }) {
  const wide = useMediaQuery<Theme>(t => t.breakpoints.up('md'));
  if (!wide)
    return (
      <Tabs
        value={current}
        variant="scrollable"
        allowScrollButtonsMobile
        aria-label="Settings sections"
        sx={{ borderBottom: 1, borderColor: 'divider' }}
      >
        {sections.map(s => (
          <Tab key={s.id} value={s.id} label={s.label} component={Link} to={`/settings/${s.id}`} />
        ))}
      </Tabs>
    );
  return (
    <List component="nav" aria-label="Settings sections" dense sx={{ position: 'sticky', top: 0 }}>
      {sections.map(s => (
        <ListItemButton
          key={s.id}
          component={Link}
          to={`/settings/${s.id}`}
          selected={s.id === current}
          aria-current={s.id === current ? 'page' : undefined}
          sx={{ borderRadius: 2, mb: 0.5 }}
        >
          <ListItemText primary={s.label} />
        </ListItemButton>
      ))}
    </List>
  );
}

export default function Settings() {
  const { section } = useParams();
  const { data, error, reload } = usePoll<SettingsPage>('/settings', 3_600_000);
  return (
    <Stack spacing={3}>
      <PageHead title="Settings" note={`Version ${version}`} />
      <Loaded data={data} error={error}>
        {p => {
          const sections = SECTIONS.filter(s => !(s.ofMac && p.away));
          const current = (sections.find(s => s.id === section) ?? sections[0]).id;
          return (
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '224px minmax(0, 1fr)' },
                gap: { xs: 2, md: 4 },
                alignItems: 'start',
              }}
            >
              <SectionNav sections={sections} current={current} />
              <Stack spacing={2} sx={{ maxWidth: 760, minWidth: 0 }}>
                {current === 'runner' && <RunnerSection p={p} />}
                {current === 'claude' && (
                  <>
                    <AskClaude p={p} />
                    <ClaudeCode p={p} again={reload} />
                  </>
                )}
                {current === 'sync' && <SyncSection again={reload} />}
                {current === 'backup' && <BackupSection p={p} again={reload} />}
              </Stack>
            </Box>
          );
        }}
      </Loaded>
    </Stack>
  );
}

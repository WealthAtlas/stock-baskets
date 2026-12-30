import { Alert, Button, Stack, Tab, Tabs, Typography } from '@mui/material';
import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import { discuss, usePoll, type Basket } from '../api';
import { Loaded, PageHead } from '../ui';
import { Changelog } from './Changelog';
import { Working } from './Check';
import { AddDialog, BioDialog, MoneyDialog, TradeDialog, type Start } from './dialogs';
import Find from './Find';
import Now from './Now';
import Results from './Results';
import { StrategyDialog } from './StrategyDialog';

type Open =
  { what: 'buy' | 'sell'; start?: Start } | { what: 'money' | 'bio' | 'add' | 'strategy' };

const TABS = {
  now: 'What to do',
  find: 'Find stocks',
  results: 'Performance',
  changelog: 'Changelog',
};
type TabName = keyof typeof TABS;

function Page({ b, tab, reload }: { b: Basket; tab: TabName; reload: () => void }) {
  const [open, setOpen] = useState<Open | null>(null);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState('');
  const close = () => setOpen(null);
  const talk = async () => {
    setOpening(true);
    setProblem('');
    try {
      await discuss(b.id);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setOpening(false);
    }
  };
  const props = {
    basket: b,
    onClose: close,
    onSaved: () => {
      close();
      reload();
    },
  };
  const show = (what: 'money' | 'bio' | 'add' | 'strategy') => () => setOpen({ what });
  return (
    <Stack spacing={3}>
      <PageHead title={b.name} parent={{ label: 'Baskets', to: '/baskets' }} note={b.currency}>
        <Button
          variant={tab === 'find' ? 'outlined' : 'contained'}
          onClick={() => setOpen({ what: 'buy' })}
        >
          Record a buy
        </Button>
        <Button
          variant="outlined"
          disabled={b.assets.length === 0}
          onClick={() => setOpen({ what: 'sell' })}
        >
          Record a sale
        </Button>
        <Button onClick={show('money')}>Capital or dividend</Button>
        <Button onClick={show('strategy')}>Strategy</Button>
        <Button onClick={show('bio')}>Edit</Button>
        <Button loading={opening} onClick={() => void talk()}>
          Discuss with Claude
        </Button>
      </PageHead>
      {problem && <Alert severity="error">{problem}</Alert>}
      <Typography variant="body2" sx={{ maxWidth: '80ch', whiteSpace: 'pre-wrap' }}>
        <b>Bio:</b> {b.bio || 'none yet. Write what this basket is after, under Edit.'}
      </Typography>
      <Working id={b.id} onDone={reload} />
      <Tabs value={tab} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        {Object.entries(TABS).map(([k, label]) => (
          <Tab
            key={k}
            value={k}
            label={label}
            component={Link}
            to={`/baskets/${b.id}${k === 'now' ? '' : `/${k}`}`}
          />
        ))}
      </Tabs>
      {tab === 'now' && (
        <Now
          b={b}
          onTrade={(what, start) => setOpen({ what, start })}
          onAdd={show('add')}
          onStrategy={show('strategy')}
          onCapital={show('money')}
        />
      )}
      {tab === 'find' && <Find b={b} onBio={show('bio')} onStrategy={show('strategy')} />}
      {tab === 'results' && <Results b={b} onCapital={show('money')} />}
      {tab === 'changelog' && (
        <Changelog title="Changelog" b={b} rows={b.changelog} onSaved={reload} />
      )}
      {(open?.what === 'buy' || open?.what === 'sell') && (
        <TradeDialog {...props} kind={open.what} start={open.start} />
      )}
      {open?.what === 'money' && <MoneyDialog {...props} />}
      {open?.what === 'bio' && <BioDialog {...props} />}
      {open?.what === 'add' && <AddDialog {...props} />}
      {open?.what === 'strategy' && <StrategyDialog {...props} />}
    </Stack>
  );
}

export default function BasketPage({ tab }: { tab: TabName }) {
  const { id } = useParams();
  const { data, error, reload } = usePoll<Basket>(`/baskets/${id}`, 60_000);
  const again = useCallback(() => void reload(), [reload]);
  return (
    <Loaded data={data} error={error}>
      {b => <Page key={b.id} b={b} tab={tab} reload={again} />}
    </Loaded>
  );
}

import { Autocomplete, TextField, Typography } from '@mui/material';
import { useEffect, useState, type HTMLAttributes, type Key } from 'react';
import { api, ticker, type Found } from './api';

const MOST = 5; // that a basket can be compared with, as in local/routes.ts

/** Stocks of these markets by a part of the name or symbol, for an Autocomplete. `known` is offered before anything is typed. */
function useStocks({
  currency,
  markets,
  wanted,
  known,
  anySymbol,
}: {
  currency: string;
  markets: string[];
  wanted: string;
  known: Found[];
  /** also offer what was typed when stocks were found: funds are in no list */
  anySymbol: boolean;
}) {
  const [found, setFound] = useState<{ for: string; stocks: Found[]; error: string } | null>(null);
  const places = markets.join(',');
  useEffect(() => {
    if (!wanted) return;
    let current = true; // a late answer for what was typed before is dropped
    const done = (stocks: Found[], error = '') =>
      current && setFound({ for: wanted, stocks, error });
    const wait = setTimeout(() => {
      const query = `currency=${currency}&markets=${places}&q=${encodeURIComponent(wanted)}`;
      api<Found[]>(`/stocks?${query}`).then(
        stocks => done(stocks),
        e => done([], (e as Error).message)
      );
    }, 150);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [currency, places, wanted]);
  const ready = found?.for === wanted;
  // a symbol that no list has can still be used: it may be new, or the list may be out of reach
  const own: Found[] = /^[^\s/?#%]+$/.test(wanted)
    ? [{ symbol: wanted.toUpperCase(), name: '' }]
    : [];
  const words = wanted.toLowerCase();
  const fits = anySymbol ? known.filter(x => label(x).toLowerCase().includes(words)) : [];
  const more = ready ? [...found.stocks, ...(anySymbol || !found.stocks.length ? own : [])] : [];
  const all = wanted ? [...fits, ...more] : known;
  const options = all.filter((x, i) => all.findIndex(y => y.symbol === x.symbol) === i);
  return {
    error: ready ? found.error : '',
    props: {
      fullWidth: true,
      size: 'small' as const,
      options,
      filterOptions: (x: Found[]) => x,
      getOptionLabel: label,
      getOptionKey: (x: Found) => x.symbol,
      isOptionEqualToValue: (a: Found, b: Found) => a.symbol === b.symbol,
      loading: Boolean(wanted) && !ready,
      loadingText: 'Searching. The first search of a market takes some seconds',
      noOptionsText: wanted
        ? 'No such stock in the markets of this basket'
        : 'Type a name or symbol',
      renderOption: ({ key, ...p }: HTMLAttributes<HTMLLIElement> & { key: Key }, x: Found) => (
        <li key={key} {...p}>
          <span>
            <b>{ticker(x.symbol)}</b> {x.name || 'Not in the list. Use it as typed'}
            {x.market && markets.length > 1 && (
              <Typography component="span" variant="body2" color="text.secondary">
                {' '}
                {x.market}, {x.currency}
              </Typography>
            )}
          </span>
        </li>
      ),
    },
  };
}

/** Chooses one stock of these markets. */
export function StockPicker({
  currency,
  markets,
  value,
  onChange,
  known = [],
  autoFocus,
}: {
  /** of the basket */
  currency: string;
  /** where to look, by their currency */
  markets: string[];
  value: Found | null;
  onChange: (stock: Found | null) => void;
  known?: Found[];
  autoFocus?: boolean;
}) {
  const [typed, setTyped] = useState('');
  const wanted = value && typed === label(value) ? '' : typed.trim();
  const { props, error } = useStocks({ currency, markets, wanted, known, anySymbol: false });
  return (
    <Autocomplete
      {...props}
      value={value}
      onChange={(_, x) => onChange(x)}
      inputValue={typed}
      onInputChange={(_, x) => setTyped(x)}
      renderInput={p => (
        <TextField
          {...p}
          label="Stock"
          required
          autoFocus={autoFocus}
          placeholder="Name or symbol"
          error={Boolean(error)}
          helperText={error && `No suggestions: ${error}`}
        />
      )}
    />
  );
}

/** Chooses the indexes, stocks and funds that a basket is compared with, or none. */
export function ComparePicker({
  currency,
  markets,
  value,
  onChange,
  known,
}: {
  currency: string;
  markets: string[];
  value: Found[];
  onChange: (chosen: Found[]) => void;
  known: Found[];
}) {
  const [typed, setTyped] = useState('');
  const { props, error } = useStocks({
    currency,
    markets,
    wanted: typed.trim(),
    known,
    anySymbol: true,
  });
  return (
    <Autocomplete
      {...props}
      multiple
      filterSelectedOptions
      value={value}
      onChange={(_, x) => onChange(x)}
      getOptionDisabled={() => value.length >= MOST}
      inputValue={typed}
      onInputChange={(_, x) => setTyped(x)}
      renderInput={p => (
        <TextField
          {...p}
          label="Compare with"
          placeholder={value.length ? '' : 'Nothing. Type a name or symbol'}
          error={Boolean(error)}
          helperText={
            error
              ? `No suggestions: ${error}`
              : `Up to ${MOST} indexes, stocks or funds, in ${currency}, or none. One that is not in the list: type its symbol, such as VUSA.L or SPY.US.`
          }
        />
      )}
    />
  );
}

const label = (x: Found) => (x.name ? `${ticker(x.symbol)}, ${x.name}` : ticker(x.symbol));

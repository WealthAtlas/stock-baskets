import { Autocomplete, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { api, ticker, type Found } from './api';

/** Finds a stock of these markets by a part of its name or symbol. `known` is offered before anything is typed. */
export function StockPicker({
  currency,
  markets,
  value,
  onChange,
  known = [],
  autoFocus,
  label: title = 'Stock',
  helperText,
  anySymbol,
}: {
  /** of the basket */
  currency: string;
  /** where to look, by their currency */
  markets: string[];
  value: Found | null;
  onChange: (stock: Found | null) => void;
  known?: Found[];
  autoFocus?: boolean;
  label?: string;
  helperText?: string;
  /** also offer what was typed when stocks were found: funds are in no list */
  anySymbol?: boolean;
}) {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<{ for: string; stocks: Found[]; error: string } | null>(null);
  const wanted = value && typed === label(value) ? '' : typed.trim();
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
  return (
    <Autocomplete
      fullWidth
      size="small"
      options={options}
      value={value}
      onChange={(_, x) => onChange(x)}
      inputValue={typed}
      onInputChange={(_, x) => setTyped(x)}
      filterOptions={x => x}
      getOptionLabel={label}
      getOptionKey={x => x.symbol}
      isOptionEqualToValue={(a, b) => a.symbol === b.symbol}
      loading={Boolean(wanted) && !ready}
      loadingText="Searching. The first search of a market takes some seconds"
      noOptionsText={
        wanted ? 'No such stock in the markets of this basket' : 'Type a name or symbol'
      }
      renderOption={({ key, ...p }, x) => (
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
      )}
      renderInput={p => (
        <TextField
          {...p}
          label={title}
          required
          autoFocus={autoFocus}
          placeholder="Name or symbol"
          error={ready && Boolean(found.error)}
          helperText={ready && found.error ? `No suggestions: ${found.error}` : helperText}
        />
      )}
    />
  );
}

const label = (x: Found) => (x.name ? `${ticker(x.symbol)}, ${x.name}` : ticker(x.symbol));

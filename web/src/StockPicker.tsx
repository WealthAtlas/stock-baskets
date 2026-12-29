import { Autocomplete, TextField } from '@mui/material';
import { useEffect, useState } from 'react';
import { api, ticker, type Found } from './api';

/** Finds a stock of the currency's market by a part of its name or symbol. `known` is offered before anything is typed. */
export function StockPicker({
  currency,
  value,
  onChange,
  known = [],
  autoFocus,
}: {
  currency: string;
  value: Found | null;
  onChange: (stock: Found | null) => void;
  known?: Found[];
  autoFocus?: boolean;
}) {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<{ for: string; stocks: Found[]; error: string } | null>(null);
  const wanted = value && typed === label(value) ? '' : typed.trim();
  useEffect(() => {
    if (!wanted) return;
    let current = true; // a late answer for what was typed before is dropped
    const done = (stocks: Found[], error = '') =>
      current && setFound({ for: wanted, stocks, error });
    const wait = setTimeout(() => {
      api<Found[]>(`/stocks?currency=${currency}&q=${encodeURIComponent(wanted)}`).then(
        stocks => done(stocks),
        e => done([], (e as Error).message)
      );
    }, 150);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [currency, wanted]);
  const ready = found?.for === wanted;
  // a symbol that no list has can still be used: it may be new, or the list may be out of reach
  const own = /^[^\s/?#%]+$/.test(wanted) ? [{ symbol: wanted.toUpperCase(), name: '' }] : [];
  const options = !wanted ? known : !ready ? [] : found.stocks.length ? found.stocks : own;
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
      noOptionsText={wanted ? 'No such stock in this market' : 'Type a name or symbol'}
      renderOption={({ key, ...p }, x) => (
        <li key={key} {...p}>
          <span>
            <b>{ticker(x.symbol)}</b> {x.name || 'Not in the list. Use it as typed'}
          </span>
        </li>
      )}
      renderInput={p => (
        <TextField
          {...p}
          label="Stock"
          required
          autoFocus={autoFocus}
          placeholder="Name or symbol"
          error={ready && Boolean(found.error)}
          helperText={ready && found.error ? `No suggestions: ${found.error}` : undefined}
        />
      )}
    />
  );
}

const label = (x: Found) => (x.name ? `${ticker(x.symbol)}, ${x.name}` : ticker(x.symbol));

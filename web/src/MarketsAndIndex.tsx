import {
  Checkbox,
  FormControl,
  FormControlLabel,
  FormGroup,
  FormHelperText,
  FormLabel,
} from '@mui/material';
import { usePoll, type Found, type Market } from './api';
import { ComparePicker } from './StockPicker';

/** Where a basket buys, and what it is compared with. */
export function MarketsAndIndex({
  currency,
  markets,
  onMarkets,
  indexes,
  onIndexes,
}: {
  currency: string;
  /** by their currency */
  markets: string[];
  onMarkets: (codes: string[]) => void;
  indexes: Found[];
  onIndexes: (indexes: Found[]) => void;
}) {
  const { data } = usePoll<Market[]>('/markets', 3_600_000);
  const all = data ?? [];
  const homeFirst = [...all].sort(
    (a, b) => Number(b.code === currency) - Number(a.code === currency)
  );
  return (
    <>
      <FormControl component="fieldset">
        <FormLabel component="legend">Buys in</FormLabel>
        <FormGroup row>
          {all.map(m => (
            <FormControlLabel
              key={m.code}
              label={m.market}
              control={
                <Checkbox
                  size="small"
                  checked={markets.includes(m.code)}
                  disabled={markets.length === 1 && markets[0] === m.code}
                  onChange={(_, yes) =>
                    onMarkets(yes ? [...markets, m.code] : markets.filter(x => x !== m.code))
                  }
                />
              }
            />
          ))}
        </FormGroup>
        <FormHelperText sx={{ mx: 0 }}>
          Prices of the others are converted to {currency}, at each day&apos;s rate.
        </FormHelperText>
      </FormControl>
      <ComparePicker
        currency={currency}
        markets={all.map(m => m.code)}
        value={indexes}
        onChange={onIndexes}
        known={homeFirst.flatMap(m => m.indexes)}
      />
    </>
  );
}

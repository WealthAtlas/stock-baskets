import {
  Checkbox,
  FormControl,
  FormControlLabel,
  FormGroup,
  FormHelperText,
  FormLabel,
} from '@mui/material';
import { usePoll, type Found, type Market } from './api';
import { StockPicker } from './StockPicker';

/** Where a basket buys, and what it is compared with. */
export function MarketsAndIndex({
  currency,
  markets,
  onMarkets,
  index,
  onIndex,
}: {
  currency: string;
  /** by their currency */
  markets: string[];
  onMarkets: (codes: string[]) => void;
  index: Found | null;
  onIndex: (index: Found | null) => void;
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
      <StockPicker
        label="Compare with"
        currency={currency}
        markets={all.map(m => m.code)}
        value={index}
        onChange={onIndex}
        known={homeFirst.flatMap(m => m.indexes)}
        anySymbol
        helperText={`An index, or any stock or fund, in ${currency}. One that is not in the list: type its symbol, such as VUSA.L or SPY.US.`}
      />
    </>
  );
}

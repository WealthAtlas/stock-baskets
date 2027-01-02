import { Box, Button, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { compact, day, moment, pct, share, times, usePoll, type Company } from '../api';
import { Loaded, Section, Stat } from '../ui';

type Row = [label: string, name: string, format: (x: number | null | undefined) => string];
const GROUPS: [string, Row[]][] = [
  [
    'Valuation',
    [
      ['P/E', 'pe', times],
      ['Forward P/E', 'forward_pe', times],
      ['Price to book', 'pb', times],
      ['EV/EBITDA', 'ev_to_ebitda', times],
      ['Free cash yield', 'cash_yield', share],
      ['Dividend yield', 'dividend_yield', share],
    ],
  ],
  [
    'Quality',
    [
      ['Return on equity', 'roe', share],
      ['Operating margin', 'operating_margin', share],
      ['Net margin', 'net_margin', share],
      ['Debt to equity', 'debt_to_equity', share],
    ],
  ],
  [
    'Growth, last quarter on a year before',
    [
      ['Sales', 'sales_growth_quarter', pct],
      ['Profit', 'profit_growth_quarter', pct],
    ],
  ],
  [
    'What analysts expect of the next financial year',
    [
      ['Sales growth', 'sales_growth_expected', pct],
      ['Profit estimate, change in 90 days', 'profit_estimate_change_90d', pct],
    ],
  ],
  [
    'Price, with dividends',
    [
      ['1 month', 'change_1m', pct],
      ['3 months', 'change_3m', pct],
      ['6 months', 'change_6m', pct],
      ['12 months', 'change_12m', pct],
      ['From its 52-week high', 'under_52w_high', pct],
    ],
  ],
];

function About({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  return (
    <Box sx={{ maxWidth: '100ch' }}>
      <Typography
        variant="body2"
        sx={
          all
            ? undefined
            : {
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: 3,
                overflow: 'hidden',
              }
        }
      >
        {text}
      </Typography>
      <Button size="small" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? 'Show less' : 'Show all'}
      </Button>
    </Box>
  );
}

/** What the company does and its figures, to decide with. */
export function CompanySection({ id, symbol }: { id: number; symbol: string }) {
  const { data, error } = usePoll<Company>(
    `/baskets/${id}/assets/${encodeURIComponent(symbol)}/company`,
    3_600_000
  );
  return (
    <Section title="The company" padded>
      <Loaded data={data} error={error}>
        {c => (
          <Stack spacing={2}>
            <Typography variant="body2">
              <b>{[c.sector, c.industry].filter(Boolean).join(', ') || 'Industry unknown'}</b>
            </Typography>
            {c.business && <About text={c.business} />}
            <Stack direction="row" columnGap={4} rowGap={2} flexWrap="wrap">
              <Stat
                label="Market cap"
                value={
                  c.figures.market_cap == null ? '—' : compact(c.figures.market_cap, c.currency)
                }
              />
              <Stat label="Next results" value={day(c.results_expected)} />
            </Stack>
            {GROUPS.map(([title, rows]) => (
              <Box key={title}>
                <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                  {title}
                </Typography>
                <Stack direction="row" columnGap={4} rowGap={2} flexWrap="wrap">
                  {rows.map(([label, name, format]) => (
                    <Stat
                      key={name}
                      label={label}
                      value={
                        (name === 'pe' && c.figures.pe == null && c.loss) ||
                        (name === 'forward_pe' && (c.figures.forward_pe ?? 0) < 0)
                          ? 'Loss'
                          : format(c.figures[name])
                      }
                      note={
                        c.medians[name] == null ? undefined : `sector ${format(c.medians[name])}`
                      }
                    />
                  ))}
                </Stack>
              </Box>
            ))}
            <Typography variant="caption" color="text.secondary">
              From {c.source}, read {moment(c.at)}.{' '}
              {c.medians_at
                ? `"sector" is the median of its sector among the companies that the scan of ${moment(c.medians_at)} read, where at least 8 have the figure.`
                : 'The median of its sector appears after the first scan of this basket.'}
            </Typography>
          </Stack>
        )}
      </Loaded>
    </Section>
  );
}

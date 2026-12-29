import { Box, Button, Typography } from '@mui/material';
import { useState } from 'react';
import { day, money, qty, ticker, type Basket, type BasketEvent } from '../api';
import { DataTable, Section } from '../ui';
import { EventDialog } from './dialogs';

type Entry = Basket['changelog'][number];

/** What happened, in words. */
export function told(e: Entry, currency: string): string {
  if (e.type === 'bio') return `Bio: ${e.bio || 'none'}`;
  if (e.type === 'strategy') return `Strategy: ${e.strategy}`;
  const amount = money(e.amount, currency);
  const s = ticker(e.symbol);
  switch (e.kind) {
    case 'buy':
      return `Bought ${qty(e.quantity)} ${s} for ${amount}`;
    case 'sell':
      return `Sold ${qty(e.quantity)} ${s} for ${amount}`;
    case 'money_in':
      return `Capital added, ${amount}`;
    case 'money_out':
      return `Capital taken out, ${amount}`;
    case 'dividend':
      return `Dividend from ${s}, ${amount}`;
    case 'split':
      return `${s} split: 1 share became ${qty(e.quantity)}`;
  }
}

/** The line to type into Wealth Atlas, where this basket is one asset. Null when it isn't about capital. */
export function atlasLine(e: Entry, currency: string): string | null {
  if (e.type !== 'event' || e.units === undefined) return null;
  if (e.units === null) return 'Wealth Atlas: units unknown until every stock has a price';
  const line = `Wealth Atlas: ${e.units < 0 ? 'Sell' : 'Buy'} ${qty(Math.abs(e.units))} units, ${money(e.amount, currency)}`;
  return e.final ? line : `${line}. The units can still change until the market has closed`;
}

/** What changed and why, with a button to correct it: of a basket, or of one stock. */
export function Changelog({
  title,
  b,
  rows,
  onSaved,
}: {
  title: string;
  b: Basket;
  rows: Basket['changelog'];
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState<BasketEvent | null>(null);
  return (
    <>
      <Section title={title}>
        <DataTable
          rows={rows}
          rowKey={e => `${e.type}${e.id}`}
          empty="Nothing yet."
          columns={[
            {
              head: 'Day',
              cell: e => (
                <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
                  {day(e.day)}
                </Box>
              ),
            },
            {
              head: 'What',
              cell: e => {
                const line = atlasLine(e, b.currency);
                return (
                  <>
                    {told(e, b.currency)}
                    {line && (
                      <Typography variant="caption" component="div" color="text.secondary">
                        {line}
                      </Typography>
                    )}
                  </>
                );
              },
            },
            { head: 'Why', cell: e => e.note },
            {
              head: 'Correct',
              cell: e =>
                e.type === 'event' &&
                !e.by_script && (
                  <Button
                    size="small"
                    aria-label={`Correct: ${told(e, b.currency)}`}
                    onClick={() => setEditing(e)}
                  >
                    Edit
                  </Button>
                ),
            },
          ]}
        />
      </Section>
      {editing && (
        <EventDialog
          basket={b}
          event={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onSaved();
          }}
        />
      )}
    </>
  );
}

/** How a basket decides, in words, as Claude's questions and the changelog tell it. */
export const COUNTS = ['value', 'quality', 'growth', 'trend'] as const;

/** The numbers say how much each score counts, 0 to 3. */
export type Strategy = { text: string } & Record<(typeof COUNTS)[number], number>;

const LEVEL = ['not used', 'counts a little', 'counts', 'counts most'];

export const words = (x: Strategy) =>
  `${x.text || 'Not written down: judge by the description.'} Scores: ${COUNTS.map(
    k => `${k} ${LEVEL[x[k]]}`
  ).join(', ')}.`;

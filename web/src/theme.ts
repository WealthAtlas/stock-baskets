import type {} from '@mui/x-charts/themeAugmentation';
import { alpha, createTheme, type CSSObject, type Theme } from '@mui/material/styles';

/** The look of Wealth Atlas (its src/ui/theme.ts and surfaces.ts), so that the two apps read as one. */
const PALETTES = {
  light: {
    primary: { main: '#17495E' },
    secondary: { main: '#8C6119' },
    success: { main: '#2E7553' },
    error: { main: '#B03A32' },
    warning: { main: '#965B08' },
    info: { main: '#2F6F95' },
    background: { default: '#F3F5F4', paper: '#FFFFFF' },
    text: { primary: '#14242C', secondary: '#53636B' },
    divider: 'rgba(20, 36, 44, 0.12)',
  },
  dark: {
    primary: { main: '#82BCD4' },
    secondary: { main: '#D9AE5F' },
    success: { main: '#6CC092' },
    error: { main: '#EE8A80' },
    warning: { main: '#E8A94A' },
    info: { main: '#7DB7DA' },
    background: { default: '#0E1B21', paper: '#14252D' },
    text: { primary: '#E4ECEE', secondary: '#9CAFB6' },
    divider: 'rgba(228, 236, 238, 0.12)',
  },
} as const;

/** The colours of a pie's slices, in the order to use them. */
const SERIES = {
  light: ['#2B6F8E', '#3F8B5F', '#B88A2E', '#6B67A6', '#B5584F', '#7E9A3E', '#A5527F', '#8A6A4E'],
  dark: ['#6FB0CC', '#73BF8E', '#E0B45E', '#A09CDC', '#E58A80', '#A8C46A', '#D98BB8', '#C4A07E'],
};
export const chartColors = (theme: Theme) => SERIES[theme.palette.mode];
/** The colours of a chart's lines: the one that matters, then up to five beside it. */
export const lineColors = (theme: Theme) => {
  const series = chartColors(theme);
  const { primary, secondary } = theme.palette;
  return [primary.main, secondary.main, series[3], series[6], series[1], series[4]];
};

const GLOWS = {
  light: { opacity: 0.8, sea: '#CFF1FB', relief: '#FFE8C2', vegetation: '#DCF3E6' },
  dark: { opacity: 0.26, sea: '#17607C', relief: '#6B4C14', vegetation: '#16483A' },
} as const;

/** Still light behind every page. */
export function ambientLight(theme: Theme): CSSObject {
  const { opacity, sea, relief, vegetation } = GLOWS[theme.palette.mode];
  const glow = (color: string, at: string) =>
    `radial-gradient(${at}, ${alpha(color, opacity)}, ${alpha(color, 0)})`;
  return {
    backgroundColor: theme.palette.background.default,
    backgroundImage: [
      glow(sea, '56rem 32rem at 24% -4rem'),
      glow(relief, '40rem 28rem at 100% 0'),
      glow(vegetation, '48rem 28rem at 64% 28rem'),
    ].join(', '),
  };
}

/** Paper left in the glass: `thin` for bars and strips, `thick` where a list must be read over a page. */
const GLASS = { thin: { opacity: 0.64, blur: 20 }, thick: { opacity: 0.88, blur: 32 } } as const;

/** Frosted paper, for bars, menus and the strip of figures. Solid where the browser or the user doesn't want it. */
export function glass(theme: Theme, kind: keyof typeof GLASS = 'thin'): CSSObject {
  const { opacity, blur } = GLASS[kind];
  const filter = `blur(${blur}px) saturate(160%)`;
  const paper = theme.palette.background.paper;
  const solid = { backgroundColor: paper, WebkitBackdropFilter: 'none', backdropFilter: 'none' };
  return {
    backgroundColor: paper,
    '@supports (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))': {
      backgroundColor: alpha(paper, opacity),
      WebkitBackdropFilter: filter,
      backdropFilter: filter,
    },
    '@media (prefers-reduced-transparency: reduce)': solid,
    '@media (prefers-contrast: more)': solid,
  };
}

const text = (size: number, line: number, weight = 400) => ({
  fontSize: size,
  lineHeight: `${line}px`,
  fontWeight: weight,
});
const { breakpoints } = createTheme();

export function makeTheme(mode: 'dark' | 'light') {
  const c = PALETTES[mode];
  return createTheme({
    palette: { mode, ...c, contrastThreshold: 4.5 },
    shape: { borderRadius: 8 },
    typography: {
      fontFamily: '"Manrope Variable", system-ui, -apple-system, "Segoe UI", sans-serif',
      // the whole scale: 12, 14, 16, 20, 24, 32, 40
      h2: {
        ...text(32, 40, 700),
        letterSpacing: '-0.02em',
        [breakpoints.up('md')]: text(40, 48, 700),
      },
      h4: { ...text(24, 32, 700), letterSpacing: '-0.01em' },
      h5: text(20, 28, 700),
      h6: text(20, 28, 700), // MUI's dialog titles
      subtitle1: text(16, 24, 700),
      body1: text(16, 24),
      body2: text(14, 20),
      button: { ...text(14, 24, 600), textTransform: 'none' },
      caption: text(12, 16),
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          ':root': { colorScheme: mode },
          body: { fontVariantNumeric: 'tabular-nums' },
          a: { color: 'inherit' },
          '@media (prefers-reduced-motion: reduce)': {
            '*, *::before, *::after': {
              animationDuration: '0.01ms !important',
              transitionDuration: '0.01ms !important',
            },
          },
        },
      },
      MuiButton: { defaultProps: { disableElevation: true, loadingPosition: 'start' } }, // the label stays readable
      MuiToggleButton: { styleOverrides: { root: { fontWeight: 600 } } },
      MuiPaper: { styleOverrides: { root: { backgroundImage: 'none' } } },
      MuiAppBar: {
        defaultProps: { elevation: 0, color: 'inherit' },
        styleOverrides: {
          root: ({ theme }) => ({ ...glass(theme), borderBottom: `1px solid ${c.divider}` }),
        },
      },
      // MUI's 80px minimum makes five items wider than a phone
      MuiBottomNavigationAction: {
        styleOverrides: {
          root: { minWidth: 0 },
          label: { fontSize: 12, '&.Mui-selected': { fontSize: 12, fontWeight: 600 } },
        },
      },
      MuiChip: { styleOverrides: { root: { borderRadius: 8, fontWeight: 600 } } },
      MuiPopover: { styleOverrides: { paper: ({ theme }) => glass(theme, 'thick') } }, // menus
      MuiTooltip: { defaultProps: { arrow: true } },
      MuiCard: {
        defaultProps: { variant: 'outlined' },
        styleOverrides: { root: { borderRadius: 16 } },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { ...text(14, 20), borderColor: c.divider },
          head: { ...text(12, 20, 600), color: c.text.secondary, whiteSpace: 'nowrap' },
        },
      },
      MuiTableRow: {
        styleOverrides: { root: { '&:last-child > .MuiTableCell-body': { borderBottom: 0 } } },
      },
      MuiInputBase: { styleOverrides: { root: { fontSize: 14 } } },
      MuiInputLabel: { styleOverrides: { root: { fontSize: 14 } } },
      MuiFormHelperText: { styleOverrides: { root: text(12, 16) } },
      MuiDialog: { styleOverrides: { paper: { outline: 0, borderRadius: 16 } } }, // it takes the focus when it opens
      MuiAlert: { styleOverrides: { root: { ...text(14, 20), borderRadius: 12 } } },
      MuiLinearProgress: { styleOverrides: { root: { height: 8, borderRadius: 4 } } },
    },
  });
}

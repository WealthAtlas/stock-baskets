import {
  Box,
  Button,
  createTheme,
  CssBaseline,
  ThemeProvider,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useMemo } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import BasketPage from './pages/Basket';
import Baskets from './pages/Baskets';
import { PAGE } from './ui';

const text = (size: number, line: number, weight = 400) => ({
  fontSize: size,
  lineHeight: `${line}px`,
  fontWeight: weight,
});

const COLORS = {
  dark: {
    bg: '#14171c',
    paper: '#1a1e25',
    line: '#2d333d',
    text: '#e8eaed',
    muted: '#9aa3b0',
    gain: '#3fbf7f',
    loss: '#f26d78',
    warn: '#e6a93c',
  },
  light: {
    bg: '#eceff3',
    paper: '#ffffff',
    line: '#d5dae1',
    text: '#1a1f27',
    muted: '#5a6473',
    gain: '#0f7a47',
    loss: '#c02637',
    warn: '#8a5a00',
  },
};

function makeTheme(mode: 'dark' | 'light') {
  const c = COLORS[mode];
  return createTheme({
    palette: {
      mode,
      // buttons and links are plain, so that a colour always says something about money
      primary: { main: c.text },
      secondary: { main: c.muted },
      info: { main: c.muted },
      success: { main: c.gain },
      error: { main: c.loss },
      warning: { main: c.warn },
      background: { default: c.bg, paper: c.paper },
      divider: c.line,
      text: { primary: c.text, secondary: c.muted },
    },
    shape: { borderRadius: 8 },
    typography: {
      fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
      // the whole scale: 12, 14, 16, 20, 40
      h3: { ...text(40, 48, 650), letterSpacing: -1 },
      h5: { ...text(20, 28, 650), letterSpacing: -0.2 },
      h6: text(20, 28, 650), // MUI's dialog titles
      subtitle1: text(16, 24, 650),
      body1: text(16, 24),
      body2: text(14, 20),
      button: text(14, 24, 600),
      caption: text(12, 16),
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          ':root': { colorScheme: mode, '--gain': c.gain, '--loss': c.loss },
          body: { fontVariantNumeric: 'tabular-nums' },
          a: { color: 'inherit' },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true, loadingPosition: 'start' }, // the label stays readable
        styleOverrides: { root: { textTransform: 'none' }, sizeSmall: { fontSize: 14 } },
      },
      MuiToggleButton: { styleOverrides: { root: { textTransform: 'none', fontWeight: 600 } } },
      MuiPaper: {
        defaultProps: { variant: 'outlined' },
        styleOverrides: { root: { backgroundImage: 'none' } },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { ...text(14, 20), borderColor: c.line },
          head: { ...text(12, 20, 500), color: c.muted, whiteSpace: 'nowrap' },
        },
      },
      MuiInputBase: { styleOverrides: { root: { fontSize: 14 } } },
      MuiInputLabel: { styleOverrides: { root: { fontSize: 14 } } },
      MuiFormHelperText: { styleOverrides: { root: text(12, 16) } },
      MuiDialog: { styleOverrides: { paper: { outline: 0 } } }, // it takes the focus when it opens
      MuiAlert: { styleOverrides: { root: { ...text(14, 20), paddingTop: 2, paddingBottom: 2 } } },
    },
  });
}

export default function App() {
  const mode = useMediaQuery('(prefers-color-scheme: dark)', { noSsr: true }) ? 'dark' : 'light';
  const theme = useMemo(() => makeTheme(mode), [mode]);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <BrowserRouter>
        <Box component="main" sx={{ ...PAGE, py: 3 }}>
          <Routes>
            <Route path="/" element={<Baskets />} />
            <Route path="/baskets/:id" element={<BasketPage />} />
            <Route
              path="*"
              element={
                <Typography>
                  There is no such page.{' '}
                  <Button component={Link} to="/">
                    All baskets
                  </Button>
                </Typography>
              }
            />
          </Routes>
        </Box>
      </BrowserRouter>
    </ThemeProvider>
  );
}

import '@fontsource-variable/manrope';
import { Button, CssBaseline, ThemeProvider, Typography, useMediaQuery } from '@mui/material';
import { useMemo } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router';
import { BackupNotice } from './Backup';
import { Layout } from './Layout';
import BasketPage from './pages/Basket';
import Baskets from './pages/Baskets';
import Dashboard from './pages/Dashboard';
import Logs from './pages/Logs';
import SettingsPage from './pages/Settings';
import StockPage from './pages/Stock';
import { SyncNotice } from './Sync';
import { makeTheme } from './theme';

export default function App() {
  const mode = useMediaQuery('(prefers-color-scheme: dark)', { noSsr: true }) ? 'dark' : 'light';
  const theme = useMemo(() => makeTheme(mode), [mode]);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <Layout>
          <BackupNotice />
          <SyncNotice />
          <Routes>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/baskets" element={<Baskets />} />
            <Route path="/baskets/:id" element={<BasketPage tab="now" />} />
            <Route path="/baskets/:id/results" element={<BasketPage tab="results" />} />
            <Route path="/baskets/:id/find" element={<BasketPage tab="find" />} />
            <Route
              path="/baskets/:id/alerts"
              element={<Navigate to=".." relative="path" replace />}
            />
            <Route path="/baskets/:id/changelog" element={<BasketPage tab="changelog" />} />
            <Route path="/baskets/:id/stocks/:symbol" element={<StockPage />} />
            <Route path="/alerts" element={<Navigate to="/dashboard" replace />} />
            <Route path="/logs" element={<Logs />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/:section" element={<SettingsPage />} />
            <Route
              path="*"
              element={
                <Typography>
                  There is no such page.{' '}
                  <Button component={Link} to="/dashboard">
                    Dashboard
                  </Button>
                </Typography>
              }
            />
          </Routes>
        </Layout>
      </BrowserRouter>
    </ThemeProvider>
  );
}

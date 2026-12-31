import {
  Article,
  Dashboard,
  Settings,
  ShoppingBasket,
  Terminal,
  type SvgIconComponent,
} from '@mui/icons-material';
import {
  AppBar,
  BottomNavigation,
  BottomNavigationAction,
  Box,
  Drawer,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Snackbar,
  Toolbar,
  Typography,
  useMediaQuery,
  type Theme,
} from '@mui/material';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { usePoll, usePost, type BackupState } from './api';
import { ambientLight, glass } from './theme';

const NAV: { path: string; label: string; icon: SvgIconComponent }[] = [
  { path: '/dashboard', label: 'Dashboard', icon: Dashboard },
  { path: '/baskets', label: 'Baskets', icon: ShoppingBasket },
  { path: '/logs', label: 'Logs', icon: Article },
  { path: '/settings', label: 'Settings', icon: Settings },
];
const SIDEBAR = 248;
/** The phone's bars, which the page scrolls under. */
const TOP_BAR = 'calc(56px + env(safe-area-inset-top))';
const BOTTOM_BAR = 'calc(64px + env(safe-area-inset-bottom))';

const Brand = () => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
    <ShoppingBasket color="primary" />
    <Typography variant="subtitle1" component="span" sx={{ letterSpacing: '-0.01em' }}>
      Stock Baskets
    </Typography>
  </Box>
);

/** A blank session of Claude Code, for what no page does. Only where a runner can open it. */
function ClaudeInTerminal() {
  const { data } = usePoll<BackupState>('/backup/state', 60_000);
  const { busy, err, post } = usePost();
  const [closed, setClosed] = useState<string | null>(null);
  if (!data?.runner.on || data.runner.refused) return null;
  return (
    <List dense sx={{ px: 1, mt: 'auto', pb: 2 }}>
      <ListItemButton
        disabled={busy}
        onClick={() => {
          setClosed(null);
          void post('/terminal', {});
        }}
        sx={{ borderRadius: 2 }}
      >
        <ListItemIcon sx={{ minWidth: 36 }}>
          <Terminal />
        </ListItemIcon>
        <ListItemText primary="Claude in terminal" />
      </ListItemButton>
      <Snackbar
        open={err != null && err !== closed}
        message={`Claude did not open: ${err}`}
        onClose={() => setClosed(err)}
        autoHideDuration={8000}
      />
    </List>
  );
}

/** The frame of every page, as in Wealth Atlas: a sidebar, or a bar above and below in a narrow window. */
export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const wide = useMediaQuery<Theme>(t => t.breakpoints.up('md'));
  const current = NAV.find(x => pathname.startsWith(x.path))?.path ?? NAV[0].path;
  // one tree for both widths: a turned phone keeps what is typed
  return (
    <Box
      sx={[
        { display: wide ? 'flex' : 'block', position: 'relative', height: '100dvh' },
        ambientLight,
      ]}
    >
      {wide ? (
        <Drawer
          variant="permanent"
          component="nav"
          aria-label="Main"
          sx={{ width: SIDEBAR, flexShrink: 0 }}
          slotProps={{
            paper: { sx: [{ width: SIDEBAR, boxSizing: 'border-box' }, t => glass(t)] },
          }}
        >
          <Box sx={{ px: 2, py: 3 }}>
            <Brand />
          </Box>
          <List dense sx={{ px: 1 }}>
            {NAV.map(x => (
              <ListItemButton
                key={x.path}
                component={Link}
                to={x.path}
                selected={x.path === current}
                aria-current={x.path === current ? 'page' : undefined}
                sx={{ borderRadius: 2, mb: 0.5 }}
              >
                <ListItemIcon sx={{ minWidth: 36 }}>
                  <x.icon />
                </ListItemIcon>
                <ListItemText primary={x.label} />
              </ListItemButton>
            ))}
          </List>
          <ClaudeInTerminal />
        </Drawer>
      ) : (
        <AppBar position="absolute" sx={{ pt: 'env(safe-area-inset-top)' }}>
          <Toolbar sx={{ minHeight: { xs: 56, sm: 56 } }}>
            <Brand />
          </Toolbar>
        </AppBar>
      )}
      <Box
        component="main"
        sx={[
          { flexGrow: 1, minWidth: 0, height: '100%', overflowY: 'auto' },
          // a field reached by keyboard must not land under a bar
          !wide && {
            pt: TOP_BAR,
            pb: BOTTOM_BAR,
            scrollPaddingTop: TOP_BAR,
            scrollPaddingBottom: BOTTOM_BAR,
          },
        ]}
      >
        <Box
          sx={{
            maxWidth: 1360,
            mx: 'auto',
            px: { xs: 2, sm: 3, lg: 6 },
            pt: { xs: 2, sm: 3, lg: 4 },
            pb: { xs: 4, md: 6 },
          }}
        >
          {children}
        </Box>
      </Box>
      {!wide && (
        <BottomNavigation
          component="nav"
          aria-label="Main"
          value={current}
          showLabels
          sx={[
            {
              position: 'absolute',
              insetInline: 0,
              bottom: 0,
              height: BOTTOM_BAR,
              pb: 'env(safe-area-inset-bottom)',
              zIndex: 'appBar',
              borderTop: 1,
              borderColor: 'divider',
            },
            t => glass(t),
          ]}
        >
          {NAV.map(x => (
            <BottomNavigationAction
              key={x.path}
              component={Link}
              to={x.path}
              value={x.path}
              label={x.label}
              icon={<x.icon />}
            />
          ))}
        </BottomNavigation>
      )}
    </Box>
  );
}

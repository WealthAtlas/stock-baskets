import {
  Article,
  Dashboard,
  Notifications,
  Settings,
  ShoppingBasket,
  type SvgIconComponent,
} from '@mui/icons-material';
import {
  BottomNavigation,
  BottomNavigationAction,
  Box,
  Drawer,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Typography,
  useMediaQuery,
  type Theme,
} from '@mui/material';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { ambientLight, glass } from './theme';

const NAV: { path: string; label: string; icon: SvgIconComponent }[] = [
  { path: '/', label: 'Dashboard', icon: Dashboard },
  { path: '/baskets', label: 'Baskets', icon: ShoppingBasket },
  { path: '/alerts', label: 'Alerts', icon: Notifications },
  { path: '/logs', label: 'Logs', icon: Article },
  { path: '/settings', label: 'Settings', icon: Settings },
];
const SIDEBAR = 224;
const BOTTOM = 64;

/** The frame of every page: a sidebar, or a bar at the bottom of a narrow window. */
export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const wide = useMediaQuery<Theme>(t => t.breakpoints.up('md'));
  const current = NAV.find(x => x.path !== '/' && pathname.startsWith(x.path))?.path ?? '/';
  return (
    <Box sx={[{ display: 'flex', height: '100dvh' }, ambientLight]}>
      {wide && (
        <Drawer
          variant="permanent"
          component="nav"
          aria-label="Main"
          sx={{ width: SIDEBAR, flexShrink: 0 }}
          slotProps={{ paper: { sx: [{ width: SIDEBAR, boxSizing: 'border-box' }, glass] } }}
        >
          <Box sx={{ px: 2, py: 3, display: 'flex', alignItems: 'center', gap: 1 }}>
            <ShoppingBasket color="primary" />
            <Typography variant="subtitle1" component="span">
              Stock Baskets
            </Typography>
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
                <ListItemIcon sx={{ minWidth: 40 }}>
                  <x.icon />
                </ListItemIcon>
                <ListItemText primary={x.label} />
              </ListItemButton>
            ))}
          </List>
        </Drawer>
      )}
      <Box component="main" sx={{ flexGrow: 1, minWidth: 0, overflowY: 'auto' }}>
        <Box
          sx={{
            maxWidth: 1360,
            mx: 'auto',
            px: { xs: 2, sm: 3, lg: 6 },
            pt: { xs: 2, sm: 3, lg: 4 },
            pb: wide ? 6 : `${BOTTOM + 24}px`,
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
              position: 'fixed',
              insetInline: 0,
              bottom: 0,
              height: BOTTOM,
              zIndex: 'appBar',
              borderTop: 1,
              borderColor: 'divider',
            },
            glass,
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
              sx={{ minWidth: 0 }}
            />
          ))}
        </BottomNavigation>
      )}
    </Box>
  );
}

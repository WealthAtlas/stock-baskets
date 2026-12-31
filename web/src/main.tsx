import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { note } from './local/logs';

const broken = (text: string, e: unknown) => {
  note('UI', text, { level: 'ERROR', response: e instanceof Error ? e.stack : String(e) });
};
window.addEventListener('error', e => broken(e.message, e.error));
window.addEventListener('unhandledrejection', e =>
  broken(`Not handled: ${String(e.reason)}`, e.reason)
);

void import('./local/work').then(x => x.startWork());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

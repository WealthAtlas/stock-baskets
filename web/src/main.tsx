import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { logProblem, sendProblems } from './log';

const broken = (text: string, e: unknown) => {
  logProblem(text, e instanceof Error ? e.stack : String(e));
  void sendProblems();
};
window.addEventListener('error', e => broken(e.message, e.error));
window.addEventListener('unhandledrejection', e =>
  broken(`Not handled: ${String(e.reason)}`, e.reason)
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

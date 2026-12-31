/** A notification on this Mac, for what should not wait until the app is looked at. Only while the page is open. */
import { note } from './logs';

/** Told once for each alert, by watch.ts. No amounts: it can be seen on a locked screen. */
export function notify(title: string, lines: readonly string[]): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const shown = new Notification(title, { body: lines.join('\n') });
    shown.onclick = () => window.focus();
  } catch (e) {
    note('Alerts', `The notification was not shown: ${(e as Error).message}`, { level: 'WARNING' });
  }
}

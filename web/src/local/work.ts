/**
 * What the page does by itself while it is open: prices, alerts, backups, unit prices, answering Claude Code, and going on with what Claude was doing when it was
 * closed. One tab does it, or two would ask and send twice.
 */
import * as backup from './backup';
import { startBridge } from './bridge';
import { db } from './db';
import { goOn } from './jobs';
import { note } from './logs';
import { refresh } from './prices';
import { now } from './store';
import { sendUnitPrices } from './unitPrices';
import { check } from './watch';

const LOOK = 30_000;
const REFRESH = 30 * 60_000;

async function tick(): Promise<void> {
  await goOn();
  // looks at the clock on the wall: a timer stands still while the Mac sleeps. Saved, so that a reload doesn't ask again
  const last = Date.parse((await db.notes.get('refreshed'))?.value ?? '');
  if (!(Math.abs(Date.now() - last) < REFRESH)) {
    await db.notes.put({ name: 'refreshed', value: now() });
    await refresh();
    await check();
  }
  await sendUnitPrices();
  await backup.saveWhenDue();
}

export function startWork(): void {
  void navigator.storage?.persist?.(); // asks the browser not to clear it
  void navigator.locks.request('stock-baskets work', async () => {
    startBridge();
    for (;;) {
      await tick().catch((e: Error) =>
        note('UI', `The work beside the page failed: ${e.message}`, {
          level: 'ERROR',
          response: e.stack,
        })
      );
      await new Promise(resolve => setTimeout(resolve, LOOK));
    }
  });
}

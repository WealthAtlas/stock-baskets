/**
 * What the page does by itself while it is open: sync, prices, alerts, backups, unit prices, answering Claude Code, and going on with what Claude was doing when it was
 * closed. One tab does it, or two would ask and send twice.
 */
import * as backup from './backup';
import { startBridge } from './bridge';
import { db } from './db';
import { goOn } from './jobs';
import { note } from './logs';
import { refresh } from './prices';
import { now } from './store';
import { away, catchUp, sync } from './sync';
import { sendUnitPrices } from './unitPrices';
import { check } from './watch';

const LOOK = 30_000;
const REFRESH = 30 * 60_000;
const SYNC = 5 * 60_000;
const DAY = 86_400_000;

let synced = 0;

/**
 * Once a day the prices are sent by themselves. Not at every look: a push while the user changes something on the phone makes that a
 * conflict. With any other change they are sent too.
 */
async function sendPrices(): Promise<void> {
  const last = Date.parse((await db.notes.get('prices_sent'))?.value ?? '');
  if (!sync.status().enabled || Date.now() - last < DAY) return;
  await db.notes.put({ name: 'prices_sent', value: now() });
  sync.markChanged();
  sync.schedulePush();
}

async function tick(): Promise<void> {
  // looks at the clock on the wall: a timer stands still while the Mac sleeps. Saved, so that a reload doesn't ask again
  const last = Date.parse((await db.notes.get('refreshed'))?.value ?? '');
  const due = !(Math.abs(Date.now() - last) < REFRESH);
  // before the work, which would else be a conflict with what another device changed. The polling of wealth-sync stops in a hidden tab
  if (Math.abs(Date.now() - synced) >= SYNC || (due && !away())) {
    synced = Date.now();
    await catchUp();
  }
  if (away()) return;
  await goOn();
  if (due) {
    await db.notes.put({ name: 'refreshed', value: now() });
    await refresh();
    await check();
    await sendPrices();
  }
  await sendUnitPrices();
  await backup.saveWhenDue();
}

export function startWork(): void {
  void navigator.storage?.persist?.(); // asks the browser not to clear it
  sync.startPolling(catchUp); // in every tab: at once when it is shown again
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

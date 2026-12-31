# Sync: design

Built 30 December 2026 in `web/src/local/sync.ts`. Step 3 of `../../wealth-sync/docs/design.md`, which has the shared client and the order of the steps.

`prefix` is `stock-baskets.sync.`: both apps have the same origin, and with the same keys one would overwrite the cloud copy of the other.

Both use the same cloud, so a key can be given to the wrong app. A copy says which app made it, and its version began at 1001: Wealth Atlas, which knows
no other apps, refuses a version above its own (31) and would else empty itself.

## What is synced

The limit is 380 KB after compression. The backup of 30 December 2026, with one basket, would take 204 KB, nearly all of it 3 scans.
The latest scan alone takes 89 KB.

| Tables | Synced | Why |
|---|---|---|
| `baskets`, `bios`, `strategies`, `events`, `assets`, `splits`, `fetches`, `rules`, `alerts`, `watched` | all | |
| `prices` | all | A device without a runner can't fetch any. Estimate with made-up prices: 60 stocks for 2 years take 255 KB |
| `cases`, `analyses`, `news` | the latest of each stock or basket; of `news` also the last with an answer | The app reads only these. The older ones are for looking back |
| `scans` | no | Too large, and only the Mac can scan |
| `settings` | no | The command that starts Claude is of the Mac |
| what a backup leaves out | no | |

**An import never deletes history of the Mac.** For `cases`, `analyses` and `news`, rows older than the incoming latest of the same stock or basket
stay; newer ones go, or they would win over the cloud's. Two devices can give the same number to different baskets: a basket is the same one when its first bio is. `scans` stay. What belongs to a basket or stock that is gone is deleted, jobs too.
Backups to the disk still hold everything.

## When it syncs

- **`store.write` marks the change,** unless it is called with `changed = false`. All changes to synced tables go through it, except the volatility
  that `finder.ts` adds to an analysis, which will too. No Dexie hooks are needed.
- **Every 5 minutes, before the background work, and before a job saves its result: `catchUp`.** It is in the loop of `work.ts`, because polling
  stops in a hidden tab, and the Mac's tab usually is one.
- **Sync never holds up the other work** for more than 20 seconds.
- **A job doesn't stop a pull.** It is already made for a basket that changes while it runs, and its own tables are not touched.
- **New prices are pushed once a day,** and with any other change. Each push can turn an edit that is being made on another device into a conflict, so
  not every half hour.
- **Without the runner's code a device does no background work but sync:** no prices, no alerts. The notice about the missing code is not
  shown on a linked device.
- **Before the Mac's data is replaced by `link` or by a conflict's answer, it is backed up to the disk.** If that fails, nothing is replaced until the user says "anyway":
  a conflict has no other exit.

## What the user sees

- Settings → Sync: set up (only on a device that has baskets), connect to an existing key, key ID, last sync, disconnect. As in Wealth Atlas.
- On every page: the conflict with its two answers, that the data is too large, or that the passphrase is missing.
- **Without a runner:** look at everything but scans, record trades, money and notes. A first buy of a new stock, scans, checks and news need the runner
  and say so.

`product.md`, `architecture.md`, `bugs.md` and the README of `stock-baskets` say that there is no phone and one browser: they change with it.

## Tests

Two devices against a fake backend; an import keeps old cases, news and scans; two baskets with the same stock; an edit during a push
and during a pull; a trade on the phone while the Mac scans; a restore counts as unsent work; the storage keys of the two apps differ.

## Accepted

Two devices that edit at once: the user keeps one side. With a runner the lost side is in the disk backup, without one it is gone.

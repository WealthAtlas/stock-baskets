# Plan

What to build next. Finished work is deleted from here: `architecture.md` says how it is, git how it came. Plan a phase when the one before it is in use, because
using it changes what is wanted.

| Phase | The user can | Status |
|---|---|---|
| 1. Baskets | Create baskets, record trades, see growth against the index, on a dashboard and per stock, and see each basket in Wealth Atlas | Built, except the try with Wealth Atlas |
| 2. Alerts | Get an alert in the app when a stock needs a decision | Built, not yet used for a week |
| 3. Finding and timing | Get stocks by a strategy, with prices to buy and sell at and how much of each | Built, except looking back |

## Phase 1: what is left

[ ] **Wealth Atlas.** One basket as an asset in Wealth Atlas with the script in `architecture.md`.

**Done when** the value matches in both apps, the page is back after a restart of the Mac, and it is known what the phone shows when its script can't reach the Mac. If the phone shows an error, the
way out is to enter the value by hand or to change Wealth Atlas: ask the user.

## Phase 2: alerts

1. [ ] **A week of use** to see whether there are too many. The news too: does it miss what mattered, or say too much?

## Phase 3: finding

1. [ ] **Was the advice worth following?** Every scan and case is saved, the rejected stocks too. Compare picks, skipped and not picked ones with the indexes after 1, 3 and 6 months, and how the
   prices to buy and sell at did. It can only be judged on days after the advice: a model may remember how past ones turned out. Needs the first scans to be a month old.
2. [ ] **What trading costs.** Fees are inside the amount of a trade, so the app can't show their total, and a proposed trade leaves out stamp duty, the currency fee and the spread. Keeping fees apart changes the
   events, and so the backup and the sync: a design first.

"""What Claude is asked by the app, one file per question. It knows nothing of how Claude is run, nor of cash, amounts or quantities.

  `strategy`    draft how a basket decides, from its bio. The user saves it; every other question hears it
  `rules`       turn bio and strategy into searches of the market. Asked when a scan starts
  `belongs`     which of the companies that passed are not what the bio asks for?
  `opinion`     may this stock be bought, and at which prices to act?
  `holding`     does the reason for a stock that is held still stand, and at which prices to act?
  `news`        once a day for a stock that is held: has anything new come out that touches the reason for it?
  `levels`      the part of those two that asks for the prices and the day
  `comparison`  all of them side by side: how much of the basket does each deserve?
  `model`       how a question is put and its answer checked

Claude judges only stocks that code found, and `business/case.py` refuses prices that can't be right.
Raise a question's `version` when its words or data change: it is saved with each answer.
"""

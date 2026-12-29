"""What Claude is asked by the app, one file per question. It knows nothing of how Claude is run, nor of cash, amounts or quantities.

  `rules`    turn a basket's bio, and the names of what it holds, into screener filters. Asked when a scan starts
  `belongs`  which of the companies that passed are not what the bio asks for?
  `opinion`  may this stock, which code has picked, be bought now? Asked for each pick of a scan
  `model`    how a question is put and its answer checked

Claude's part is what the figures don't show. It gets the code's scores as they are, and can hold a pick back but never add one.
Raise a question's `version` when its words or data change: it is saved with each answer.
"""

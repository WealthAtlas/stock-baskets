"""Prices that the user uploads or pastes: a day and a price on each line."""

import csv
import math
import re
from datetime import date

from baskets.business.changes import Refused


def read(text: str) -> dict[date, float | None]:
    """One wrong line refuses all of it. A day without a price is None: take out what was saved for it."""
    out: dict[date, float | None] = {}
    lines = [x for x in text.lstrip("\ufeff").splitlines() if x.strip()]
    if lines and not re.search(r"\d", lines[0]):  # the names of the columns
        lines = lines[1:]
    for line in lines:
        cells = [x.strip() for x in next(csv.reader([re.sub(r"[;\t]", ",", line)], skipinitialspace=True))]
        try:
            day = date.fromisoformat(cells[0])
            if len(cells) != 2:
                raise ValueError
            price = float(cells[1].replace(",", "")) if cells[1] else None
        except ValueError:
            raise Refused(f"Can't read {line.strip()!r}. Write each line as 2026-12-29, 1234.50") from None
        if price is not None and not (math.isfinite(price) and price > 0):
            raise Refused(f"The price on {day} must be more than 0")
        if day in out:
            raise Refused(f"{day} is there twice")
        out[day] = price
    if not out:
        raise Refused("There are no prices in it")
    return out

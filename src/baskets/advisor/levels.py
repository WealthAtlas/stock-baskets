"""The part of a check in which Claude says at which prices and on which day to act. `business/case.py` refuses what can't be right."""

from typing import Any

SYSTEM = """

Then set when to act. It is held for weeks to months and looked at once a day at most, so leave room for its usual daily moves (usual_daily_move, in %) and
don't time days. There are no fixed rules or percentages: set each from this stock, its valuation, its results, its news, and where its price has been
(price_levels), and say in levels_why what each rests on. Prices are in the currency of the data. You are setting a level by judgement, not forecasting.
- buy_at: the highest price at which it is worth buying. null when today's is fine, and for one that is held when more may be bought at today's.
- sell_below: at this price the case is probably wrong. Where would the market be saying something you don't know? null only when no price can say it.
- sell_above: where the reason for it has played out, such as a fair valuation reached. null when it should run on.
- review: the day to look again whatever the price does: after the next results, or when what you wait for is known. In the future.
- wrong_if: what would prove the case wrong, as something that can be seen in news or results.
When you say skip or broken, null for the prices is fine."""


def _price(description: str) -> dict[str, Any]:
    return {"type": ["number", "null"], "description": description}


FIELDS: dict[str, dict[str, Any]] = {
    "buy_at": _price("buy at this price or lower; null: today's is fine"),
    "sell_below": _price("under today's price, and under buy_at"),
    "sell_above": _price("over today's price"),
    "review": {"type": "string", "description": "YYYY-MM-DD"},
    "wrong_if": {"type": "string", "description": "under 25 words"},
    "levels_why": {"type": "string", "description": "what each price and the day rest on, under 50 words"},
}

"""Runs an asset's price script, JavaScript that the user or Claude wrote, in its own Node process.

It may use the network and nothing else: no files, no other programs, no settings of this app. It is stopped after TIMEOUT_S.
The answer is checked here, so that a broken script gives an error and never a wrong price.
"""

import json
import math
import os
import shutil
import subprocess
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any

RUNNER = Path(__file__).with_name("run_script.mjs")
TIMEOUT_S = 120


class ScriptError(Exception):
    """What went wrong, for the user."""


@dataclass(frozen=True)
class Answer:
    prices: dict[date, float]  # as traded on the day
    splits: dict[date, float]
    name: str = ""
    currency: str = ""  # "" when the script doesn't say


def node() -> str:
    """At login the PATH is short, so the installer passes BASKETS_NODE."""
    places = (
        os.environ.get("BASKETS_NODE"),
        shutil.which("node"),
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
    )
    found = next((x for x in places if x and Path(x).exists()), None)
    if not found:
        raise ScriptError("Node.js was not found, and price scripts need it")
    return found


def _numbers(what: str, x: Any, since: date, until: date) -> dict[date, float]:
    if not isinstance(x, dict):
        raise ScriptError(f"{what} must be an object with a number for each day")
    out = {}
    for day, value in x.items():
        try:
            d = date.fromisoformat(day)
        except ValueError:
            raise ScriptError(f"{what}: {day!r} is not a day written as 2026-12-29") from None
        if (
            isinstance(value, bool)
            or not isinstance(value, int | float)
            or not math.isfinite(value)
            or value <= 0
        ):
            raise ScriptError(f"{what}: {value!r} on {day} is not a number above 0")
        if since <= d <= until:
            out[d] = float(value)
    return out


def read(answer: Any, since: date, until: date) -> Answer:
    if not isinstance(answer, dict):
        raise ScriptError("The script must return an object with prices")
    prices = _numbers("prices", answer.get("prices"), since, until)
    if not prices:
        raise ScriptError(f"The script has no price from {since} to {until}")
    splits = _numbers("splits", answer.get("splits") or {}, since, until)
    return Answer(prices, splits, str(answer.get("name") or ""), str(answer.get("currency") or ""))


def run(script: str, since: date, until: date, currency: str) -> Answer:
    """The prices and splits from `since` to `until`. Raises ScriptError, also when the prices are in another currency."""
    command = [node(), "--permission", "--allow-net", f"--allow-fs-read={RUNNER}", str(RUNNER)]
    sent = json.dumps({"script": script, "from": str(since), "to": str(until)})
    try:
        r = subprocess.run(
            command, input=sent, capture_output=True, text=True, timeout=TIMEOUT_S, env={}, cwd="/"
        )
    except subprocess.TimeoutExpired:
        raise ScriptError(f"The script did not finish in {TIMEOUT_S} seconds") from None
    try:
        said = json.loads(r.stdout)
    except ValueError:
        raise ScriptError(f"The script stopped without an answer. {r.stderr.strip()[-300:]}") from None
    if "error" in said:
        raise ScriptError(said["error"])
    answer = read(said.get("ok"), since, until)
    if answer.currency and answer.currency != currency:
        raise ScriptError(f"The prices are in {answer.currency}, and this basket is in {currency}")
    return answer

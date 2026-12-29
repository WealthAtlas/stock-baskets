"""`baskets serve`: the pages and the background job on http://127.0.0.1:8770."""

import argparse
import logging

import uvicorn

from baskets.technical.config import HOME
from baskets.technical.server import make_app
from baskets.technical.store import Store

PORT = 8770


def main() -> None:
    a = argparse.ArgumentParser(prog="baskets", description=__doc__)
    a.add_argument("command", choices=["serve"])
    a.add_argument("--port", type=int, default=PORT)
    o = a.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    uvicorn.run(make_app(Store(HOME)), host="127.0.0.1", port=o.port, access_log=False)

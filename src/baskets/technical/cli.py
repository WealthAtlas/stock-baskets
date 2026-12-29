"""`baskets serve`: the pages and the background job on http://127.0.0.1:8770. `baskets mcp`: Claude's tools, over stdio."""

import argparse
import atexit
import logging

import uvicorn

from baskets.technical.config import HOME

PORT = 8770


def main() -> None:
    a = argparse.ArgumentParser(prog="baskets", description=__doc__)
    a.add_argument("command", choices=["serve", "mcp"])
    a.add_argument("--port", type=int, default=PORT)
    o = a.parse_args()
    if o.command == "mcp":
        from baskets.technical import tools

        tools.server.run()
        return
    # here, not above: Claude's tools start faster without them
    from baskets.technical import logs
    from baskets.technical.server import make_app
    from baskets.technical.store import Store

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    atexit.register(logs.start(HOME / "logs"))
    uvicorn.run(make_app(Store(HOME)), host="127.0.0.1", port=o.port, access_log=False)

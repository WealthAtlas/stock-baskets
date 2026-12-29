"""Runs Claude through the Claude Code CLI (the Settings page; until it is changed there, configs/claude.yaml) on the user's subscription.

Locked down: web search as its only tool, no settings, hooks, plugins or MCP servers, no saved session, in an empty temp folder.
"""

import json
import os
import shlex
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from baskets.technical import logs
from baskets.technical.settings import claude_config

# Not passed on: the key would bill the API instead of the subscription; the others belong to a session the app may have been started from
_DROP_ENV = ("ANTHROPIC_API_KEY", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CONFIG_DIR")
# launchd starts the app with a bare PATH; these are where claude and its wrappers usually are
_EXTRA_PATH = ("~/.local/bin", "~/.claude/local", "/opt/homebrew/bin", "/usr/local/bin")
TIMEOUT_S = 300


def ask(
    prompt: str, system: str, schema: dict[str, Any], search: bool, command: str, model: str, effort: str
) -> tuple[dict[str, Any], int]:
    """Claude's answer in the shape of `schema`, and how many web searches it made. Raises RuntimeError."""
    return logs.call(
        "Claude",
        f"{model}, {effort}: {prompt.splitlines()[0][:80]}",
        lambda: _run(prompt, system, schema, search, command, model, effort),
        lambda x: x[0],
        f"{system}\n\n{prompt}",
    )


def _run(
    prompt: str, system: str, schema: dict[str, Any], search: bool, command: str, model: str, effort: str
) -> tuple[dict[str, Any], int]:
    c = claude_config()
    env = {k: v for k, v in os.environ.items() if k not in _DROP_ENV}
    env["PATH"] = os.pathsep.join([env.get("PATH", ""), *(str(Path(d).expanduser()) for d in _EXTRA_PATH)])
    words = shlex.split(command)
    exe = shutil.which(os.path.expanduser(words[0]), path=env["PATH"])
    if not exe:
        raise RuntimeError(f"Command not found: {words[0]}. Change it under Settings")
    tools = "WebSearch" if search else ""
    argv = [
        exe, *words[1:], "-p",
        "--output-format", "json",
        "--model", model,
        "--effort", effort,
        "--system-prompt", system,
        "--json-schema", json.dumps(schema),
        "--tools", tools,
        *(["--allowedTools", tools] if tools else []),
        "--permission-mode", "dontAsk",
        "--setting-sources", "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--max-turns", str(c["max_turns"]),
    ]  # fmt: skip
    with tempfile.TemporaryDirectory(prefix="baskets-claude-") as cwd:
        try:
            r = subprocess.run(
                argv, input=prompt, capture_output=True, text=True, env=env, cwd=cwd, timeout=TIMEOUT_S
            )
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"Claude took longer than {TIMEOUT_S} seconds") from None
    try:
        said: dict[str, Any] = json.loads(r.stdout)
    except ValueError:
        raise RuntimeError(f"Claude failed: {(r.stderr or r.stdout).strip()[-300:]}") from None
    if r.returncode or said.get("is_error"):
        raise RuntimeError(f"Claude failed: {str(said.get('result') or r.stderr).strip()[-300:]}")
    out = said.get("structured_output")
    if not isinstance(out, dict):
        raise RuntimeError("Claude's answer was not in the shape asked for")
    # the CLI searches through a helper model: only its own count per model has those
    return out, sum(x.get("webSearchRequests") or 0 for x in (said.get("modelUsage") or {}).values())

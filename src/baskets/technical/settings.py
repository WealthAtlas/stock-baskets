"""What the user can change on the Settings page: how Claude is run. Kept in the database; until it is changed, as in configs/."""

import shlex
from pathlib import PurePath
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator

from baskets.technical.config import REPO
from baskets.technical.store import Store

MODELS = ("claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-fable-5-2")


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command: str
    model: str = Field(min_length=1, pattern=r"^[A-Za-z0-9][\w.\[\]-]*$")  # it is an argument of a command
    effort: Literal["low", "medium", "high", "xhigh", "max"]

    @field_validator("command")
    @classmethod
    def runs_claude(cls, x: str) -> str:
        """It is run without a shell. Only a program called claude something, so that this setting can't start anything else."""
        try:
            words = shlex.split(x)
        except ValueError as e:
            raise ValueError(f"can't be read: {e}") from None
        if not words or not PurePath(words[0]).name.startswith("claude"):
            raise ValueError("the program's name must start with claude, such as claude-personal")
        return x.strip()


def claude_config() -> dict[str, str]:
    found: dict[str, str] = yaml.safe_load((REPO / "configs/claude.yaml").read_text())
    return found


def load(store: Store) -> Settings:
    c = claude_config()
    return Settings(
        **{"command": c["command"], "model": c["model"], "effort": c["effort"], **store.settings()}
    )

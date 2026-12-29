"""What the user can change on the Settings page: the indexes, and how Claude is run. Kept in the database; until it is changed, as in configs/."""

from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator

from baskets.technical.config import REPO, currencies
from baskets.technical.store import Store

MODELS = ("claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-fable-5-2")


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: str = Field(min_length=1, pattern=r"^[A-Za-z0-9][\w.\[\]-]*$")  # it is an argument of a command
    effort: Literal["low", "medium", "high", "xhigh", "max"]
    index: dict[str, str]  # by currency, the symbol of the one to compare with

    @field_validator("index")
    @classmethod
    def _known(cls, x: dict[str, str]) -> dict[str, str]:
        if set(x) != set(currencies()) or any(s not in currencies()[code].indexes for code, s in x.items()):
            raise ValueError(f"needs a listed index for each of {', '.join(currencies())}")
        return x


def claude_config() -> dict[str, str]:
    found: dict[str, str] = yaml.safe_load((REPO / "configs/claude.yaml").read_text())
    return found


def load(store: Store) -> Settings:
    c = claude_config()
    index = {code: store.index(code) for code in currencies()}
    return Settings(**{"model": c["model"], "effort": c["effort"], **store.settings(), "index": index})

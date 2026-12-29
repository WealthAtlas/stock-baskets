"""How a question is put to Claude, and its answer checked."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

# (prompt, system prompt, the answer's JSON schema, web search?) -> (answer, number of web searches). See `technical.claude`
Ask = Callable[[str, str, dict[str, Any], bool], tuple[dict[str, Any], int]]

_TYPES: dict[str, tuple[type, ...]] = {
    "string": (str,),
    "array": (list,),
    "number": (int, float),
    "integer": (int,),
    "null": (type(None),),
}


def _is(x: Any, of: str | list[str]) -> bool:
    names = [of] if isinstance(of, str) else of
    return not isinstance(x, bool) and any(isinstance(x, _TYPES[n]) for n in names)


@dataclass(frozen=True)
class Question:
    version: int
    system: str
    fields: dict[
        str, dict[str, Any]
    ]  # the answer's, all required, in the order Claude should think them through
    search: bool = False  # an answer without a web search is then worth nothing

    def put(self, ask: Ask, prompt: str) -> dict[str, Any]:
        """Raises RuntimeError when the answer can't be used."""
        schema = {
            "type": "object",
            "additionalProperties": False,
            "required": list(self.fields),
            "properties": self.fields,
        }
        out, searches = ask(prompt, self.system, schema, self.search)
        for name, f in self.fields.items():
            x = out.get(name)
            if not _is(x, f["type"]) or ("enum" in f and x not in f["enum"]):
                raise RuntimeError(f"Claude's answer is not usable: {name} is {x!r}")
        if self.search and not searches:
            raise RuntimeError("Claude did not search the web")
        return {**{k: out[k] for k in self.fields}, "version": self.version}

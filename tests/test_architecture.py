"""The parts stay apart (docs/architecture.md): business code gets prices, news and Claude passed in."""

import ast
import sys
from pathlib import Path

import pytest

import baskets

SRC = Path(baskets.__file__).parent
OUTSIDE = {
    "sqlite3",
    "urllib",
    "http",
    "subprocess",
    "socket",
}  # in the standard library, but not for business code


def imports(f: Path) -> set[str]:
    """Every module the file imports, also inside functions: "a.b" for both `import a.b` and `from a import b`."""
    out: set[str] = set()
    for x in ast.walk(ast.parse(f.read_text())):
        if isinstance(x, ast.Import):
            out |= {a.name for a in x.names}
        elif isinstance(x, ast.ImportFrom):
            assert not x.level, f"{f.name}: use full import paths"
            out |= {f"{x.module}.{a.name}" for a in x.names}
    return out


@pytest.mark.parametrize(
    ("part", "may_use"),
    [("business", ("baskets.business", "baskets.advisor")), ("advisor", ("baskets.advisor",))],
)
def test_business_and_claudes_questions_stand_alone(part: str, may_use: tuple[str, ...]) -> None:
    files = list((SRC / part).rglob("*.py"))
    assert files
    for f in files:
        for name in imports(f):
            allowed = name.split(".")[0] in sys.stdlib_module_names - OUTSIDE
            assert allowed or name.startswith(may_use), f"{part}/{f.name} imports {name}"


def test_only_the_adapter_knows_yahoos_library() -> None:
    users = {f.name for f in SRC.rglob("*.py") if any(x.split(".")[0] == "yfinance" for x in imports(f))}
    assert users <= {"yahoo.py"}

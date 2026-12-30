"""All checks in one command, side by side, and only for what changed: `uv run python ops/check.py`.

What changed is compared with origin/main, uncommitted work included. A part (GROUPS) whose files did not change is not checked,
nor is one that already passed exactly as it is now. The Stop hook (.claude/settings.json) runs this when Claude finishes.

The code that works out figures (MONEY) gets two more checks. Coverage: the tests must run at least FLOOR % of it. Mutation: each changed line is
broken on purpose (`+` to `-`, `<` to `<=`) and a test must fail. A break that changes nothing real gets `# no mutate: <why>`.
"""

import argparse
import ast
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from queue import Queue

REPO = Path(__file__).resolve().parents[1]
BIN = Path(sys.executable).parent
STATE = REPO / ".check/state.json"
GROUPS = {
    "python": ("src/", "tests/", "configs/", "pyproject.toml", "uv.lock", ".python-version"),
    "web": ("web/",),
    "mcp": ("mcp/",),
}
ALL = ("ops/check.py",)  # a change to the checks runs every check
MONEY = ["src/baskets/business/growth.py", "src/baskets/business/changes.py"]
FLOOR = 90
SWAP: dict[type, type] = {
    ast.Lt: ast.LtE, ast.LtE: ast.Lt, ast.Gt: ast.GtE, ast.GtE: ast.Gt, ast.Eq: ast.NotEq, ast.NotEq: ast.Eq,
    ast.Is: ast.IsNot, ast.IsNot: ast.Is, ast.In: ast.NotIn, ast.NotIn: ast.In, ast.And: ast.Or, ast.Or: ast.And,
    ast.Add: ast.Sub, ast.Sub: ast.Add, ast.Mult: ast.Div, ast.Div: ast.Mult,
}  # fmt: skip


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True, check=True).stdout


def base_of(ref: str) -> str:
    try:
        return git("merge-base", "HEAD", ref).strip()
    except (
        subprocess.CalledProcessError
    ):  # no shared history, such as git's empty tree: compare with it directly
        return ref


def groups_of(files: list[str]) -> list[str]:
    return [
        g
        for g, paths in GROUPS.items()
        if any(f in ALL or (f.startswith(paths) and not (g == "web" and f.endswith(".md"))) for f in files)
    ]


def changed_files(base: str) -> list[str]:
    out = git("diff", "--name-only", "--no-renames", "-z", base)
    return [x for x in (out + git("ls-files", "-o", "--exclude-standard", "-z")).split("\0") if x]


def project_files() -> list[str]:
    names = git("ls-files", "-co", "--exclude-standard", "-z").split("\0")
    return sorted({x for x in names if x and (REPO / x).is_file()})


def fingerprint(group: str) -> str:
    h = hashlib.sha256()
    for f in project_files():
        if f in ALL or f.startswith(GROUPS[group]):
            h.update(f.encode() + b"\0" + hashlib.sha256((REPO / f).read_bytes()).digest())
    return h.hexdigest()


def run(cmd: list[str], env: dict[str, str] | None = None) -> str | None:
    """None when it passed, else what it said."""
    r = subprocess.run(cmd, cwd=REPO, env={**os.environ, **(env or {})}, capture_output=True, text=True)
    said = "\n".join((r.stdout + r.stderr).strip().splitlines()[-60:])
    return None if r.returncode == 0 else said or f"exit code {r.returncode}"


def fix_format(files: list[str]) -> None:
    """Layout is not worth a round trip to Claude: put it right in the changed files."""
    there = [f for f in files if (REPO / f).is_file()]
    if py := [f for f in there if f.endswith(".py")]:
        run([str(BIN / "ruff"), "format", "--force-exclude", *py])
    if web := [f.removeprefix("web/") for f in there if re.fullmatch(r"web/(src/.*\.tsx?|[^/]*\.m?ts)", f)]:
        run(["pnpm", "--dir", "web", "exec", "prettier", "--write", *web])


def python_tests(tmp: Path) -> str | None:
    data = tmp / "coverage"
    said = run(
        [
            str(BIN / "pytest"), "-q", f"--basetemp={tmp / 'pytest'}",
            "--cov=baskets", "--cov-branch", "--cov-context=test", "--cov-report=",
        ],
        {"COVERAGE_FILE": str(data)},
    )  # fmt: skip
    if said:
        return said
    from coverage import Coverage

    cov, table = Coverage(data_file=str(data)), io.StringIO()
    cov.load()
    pct = cov.report(include=[str(REPO / f) for f in MONEY], show_missing=True, file=table)
    if pct < FLOOR:
        return f"The tests run {pct:.1f}% of the code that works out figures, below {FLOOR}%:\n{table.getvalue()}"
    return None


def mutants(source: str, lines: set[int]) -> Iterator[tuple[range, str, str, str]]:
    """Each break of these lines: the lines of its statement, the code before and after, the whole broken file."""
    tree, text = ast.parse(source), source.splitlines()

    def is_noise(n: ast.expr) -> bool:
        """Breaks that change nothing: around a rounding allowance (1e-9)."""
        inside = list(ast.walk(n))
        tiny = any(
            isinstance(x, ast.Constant) and isinstance(x.value, float) and 0 < x.value < 1e-6 for x in inside
        )
        sides = [n.left, n.right] if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Mult | ast.Div) else []
        return (tiny and isinstance(n, ast.Compare)) or any(
            (isinstance(x, ast.Constant) and isinstance(x.value, float) and 0 < x.value < 1e-6)
            for x in sides or ([n.left, n.right] if isinstance(n, ast.BinOp) and tiny else [])
        )

    def breaks(n: ast.expr) -> Iterator[tuple[ast.AST, str, object]]:
        """What to set on which node."""
        if is_noise(n):
            return
        if isinstance(n, ast.Compare):
            for i, op in enumerate(n.ops):
                yield n, "ops", [*n.ops[:i], SWAP[type(op)](), *n.ops[i + 1 :]]
        elif isinstance(n, ast.BoolOp | ast.BinOp) and type(n.op) in SWAP:
            sides = [n.left, n.right] if isinstance(n, ast.BinOp) else []
            if not any(isinstance(x, ast.Constant) and isinstance(x.value, str) for x in sides):
                yield n, "op", SWAP[type(n.op)]()
        elif isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.Not):
            yield n, "operand", ast.UnaryOp(ast.Not(), n.operand)
        elif isinstance(n, ast.Name) and n.id in ("min", "max"):
            yield n, "id", "max" if n.id == "min" else "min"

    def visit(n: ast.AST, statement: range) -> Iterator[tuple[range, str, str, str]]:
        if isinstance(n, ast.JoinedStr):  # the words of a message
            return
        if isinstance(n, ast.stmt):
            body = getattr(n, "body", None)
            end = body[0].lineno - 1 if body else n.end_lineno or n.lineno
            statement = range(n.lineno, max(n.lineno, end) + 1)
        if isinstance(n, ast.expr):
            own = range(n.lineno, (n.end_lineno or n.lineno) + 1)
            if lines & set(own) and not any(re.search(r"# no mutate: \S", text[i - 1]) for i in statement):
                for node, name, new in breaks(n):
                    old, before = getattr(node, name), ast.unparse(n)
                    setattr(node, name, new)
                    yield statement, before, ast.unparse(n), ast.unparse(tree)
                    setattr(node, name, old)
        for child in ast.iter_child_nodes(n):
            yield from visit(child, statement)

    yield from visit(tree, range(0))


def changed_lines(base: str, file: str) -> set[int]:
    if not git("ls-files", "--", file):  # new, so not in a diff yet
        return set(range(1, len((REPO / file).read_text().splitlines()) + 1))
    out: set[int] = set()
    for m in re.finditer(r"^@@ .*?\+(\d+)(?:,(\d+))? @@", git("diff", "-U0", "-w", base, "--", file), re.M):
        out |= set(range(int(m[1]), int(m[1]) + int(m[2] or 1)))
    return out


def mutation(base: str, tmp: Path) -> tuple[int, str | None]:
    """Breaks each changed line of the code that works out figures in a copy of the project, and runs the tests that reach that line."""
    from coverage import CoverageData

    data = CoverageData(basename=str(tmp / "coverage"))
    data.read()
    jobs = []
    for f in MONEY:
        seen = data.contexts_by_lineno(str(REPO / f))
        for where, before, after, broken in mutants((REPO / f).read_text(), changed_lines(base, f)):
            found = {c for i in where for c in seen.get(i, [])}
            jobs.append((f, where[0], before, after, broken, found))
    if not jobs:
        return 0, None

    copies: Queue[Path] = Queue()
    workers = min(len(jobs), 6, max(2, (os.cpu_count() or 2) // 2))  # half the computer stays free
    for w in range(workers):
        for f in project_files():
            if not f.startswith("web/"):
                (tmp / f"copy{w}" / f).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy(REPO / f, tmp / f"copy{w}" / f)
        copies.put(tmp / f"copy{w}")

    def survives(job: tuple[str, int, str, str, str, set[str]]) -> str | None:
        f, line, before, after, broken, found = job
        what = f"{f}:{line}: `{before}` -> `{after}`"
        if not found:
            return f"{what} (no test runs this line)"
        tests = sorted(
            {c.rsplit("|", 1)[0] for c in found if c}
        )  # none: it runs on import, so any test may notice
        copy = copies.get()
        good = (copy / f).read_text()
        try:
            (copy / f).write_text(broken)
            r = subprocess.run(
                [
                    str(BIN / "python"),
                    "-m",
                    "pytest",
                    "-qx",
                    "-p",
                    "no:cacheprovider",
                    f"--basetemp={copy}/tmp",
                ]
                + tests,
                cwd=copy,
                env={**os.environ, "PYTHONPATH": str(copy / "src"), "PYTHONDONTWRITEBYTECODE": "1"},
                capture_output=True,
                text=True,
                timeout=60,
            )
            if r.returncode not in (0, 1, 2):  # 1 and 2: a test failed, or the code no longer loads
                raise RuntimeError(f"the mutation test itself failed: {r.stdout[-500:]}{r.stderr[-500:]}")
            return what if r.returncode == 0 else None
        except subprocess.TimeoutExpired:  # broken into an endless loop: noticed
            return None
        finally:
            (copy / f).write_text(good)
            copies.put(copy)

    with ThreadPoolExecutor(workers) as pool:
        left = [x for x in pool.map(survives, jobs) if x]
    if not left:
        return len(jobs), None
    return len(jobs), (
        f"{len(left)} of {len(jobs)} deliberate breaks in changed code were not noticed by any test. Add or sharpen a test "
        "for the behaviour. Only when the break changes nothing real, put `# no mutate: <why>` on that line.\n"
        + "\n".join(left[:30])
    )


def check(groups: list[str], base: str, ci: bool) -> tuple[dict[str, str], int]:
    """What failed, by "group: check", and how many deliberate breaks were tried."""
    with tempfile.TemporaryDirectory(prefix="baskets-check-") as d:
        tmp = Path(d).resolve()
        jobs = {}
        with ThreadPoolExecutor(12) as pool:

            def start(name: str, *cmd: str) -> None:
                jobs[name] = pool.submit(run, list(cmd))

            if "python" in groups:
                start("python: lint", str(BIN / "ruff"), "check", ".")
                start("python: format", str(BIN / "ruff"), "format", "--check", ".")
                start("python: types", str(BIN / "mypy"), "src", "ops/check.py")
                jobs["python: tests"] = pool.submit(python_tests, tmp)
            if "web" in groups:
                for x in ("type-check", "lint", "format:check", "test:run"):
                    start(f"web: {x}", "pnpm", "--dir", "web", "run", x)
                if ci:  # not on the Mac: the running app serves web/dist
                    start("web: build", "pnpm", "--dir", "web", "exec", "vite", "build")
            if "mcp" in groups:
                start("mcp: tests", "pnpm", "--dir", "mcp", "test")
            twice = [g for g in groups if g != "mcp"]
            if twice:  # the figures exist twice until the Python code goes: docs/no-backend.md
                start(
                    f"{twice[0]}: figures the same in both",
                    sys.executable,
                    "ops/compare.py",
                    "--random",
                    "100",
                )
                start(
                    f"{twice[0]}: answers the same in both",
                    sys.executable,
                    "ops/compare_routes.py",
                    "--sessions",
                    "4",
                    "--claude",
                    "4",
                )
        failed = {name: said for name, job in jobs.items() if (said := job.result())}
        tried = 0
        if "python" in groups and "python: tests" not in failed:
            tried, said = mutation(base, tmp)
            if said:
                failed["python: mutation"] = said
        return failed, tried


def main() -> int:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--base", default="origin/main", help="what the work is compared with")
    a.add_argument("--list", action="store_true", help="only say which parts changed")
    a.add_argument("--ci", action="store_true", help="change no file, forget nothing, build the pages too")
    a.add_argument(
        "--hook", action="store_true", help="for the Stop hook: exit 2 sends the failures to Claude"
    )
    o = a.parse_args()
    base = base_of(o.base)
    files = changed_files(base)
    groups = groups_of(files)
    if o.list:
        print("\n".join(f"{g}={str(g in groups).lower()}" for g in GROUPS))
        return 0
    state: dict[str, dict[str, str]] = {}
    now: dict[str, str] = {}
    if not o.ci:
        if STATE.exists():
            state = json.loads(STATE.read_text())
        groups = [g for g in groups if state.get("passed", {}).get(g) != fingerprint(g)]
        if groups:
            fix_format([f for f in files if groups_of([f])])
        now = {g: fingerprint(g) for g in groups}
        told = state.get("told", {})
        if o.hook and any(
            told.get(g) == now[g] for g in groups
        ):  # Claude knows and changed nothing: don't go round in circles
            print(json.dumps({"systemMessage": "The checks still fail: uv run python ops/check.py"}))
            return 0
    if not groups:
        if not o.hook:
            print("Nothing to check: no code changed, or it passed already")
        return 0

    failed, tried = check(groups, base, o.ci)
    bad = {name.split(":")[0] for name in failed}
    if not o.ci:
        state.setdefault("passed", {}).update({g: now[g] for g in groups if g not in bad})
        if o.hook:
            state.setdefault("told", {}).update({g: now[g] for g in bad})
        STATE.parent.mkdir(exist_ok=True)
        STATE.write_text(json.dumps(state))
    if failed:
        text = "\n\n".join(f"=== FAILED {name}\n{said}" for name, said in failed.items())
        print(text, file=sys.stderr)
        return 2 if o.hook else 1
    if not o.hook:
        print(
            f"Passed: {', '.join(groups)}" + (f" ({tried} deliberate breaks, all noticed)" if tried else "")
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())

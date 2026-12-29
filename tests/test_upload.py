from datetime import date

import pytest

from baskets.business.changes import Refused
from baskets.business.upload import read


def test_lines_from_a_file_or_pasted() -> None:
    text = '\ufeffDate,Price\n2026-12-24, 100.5\n\n2026-12-23\t99\n2026-12-22,"1,234.50"\r\n2026-12-21,\n'
    assert read(text) == {
        date(2026, 12, 24): 100.5,
        date(2026, 12, 23): 99,
        date(2026, 12, 22): 1234.5,
        date(2026, 12, 21): None,
    }


@pytest.mark.parametrize(
    "line",
    [
        "24/12/2026, 5",
        "2026-12-24, 1,234.50",
        "2026-12-24",
        "2026-12-24, abc",
        "2026-12-24, 0",
        "2026-12-24, nan",
        "",
        "Date,Price",
    ],
)
def test_one_wrong_line_refuses_all(line: str) -> None:
    with pytest.raises(Refused):
        read(line)
    if line.startswith("2"):
        with pytest.raises(Refused):
            read(f"2026-12-23, 5\n{line}")


def test_a_day_that_is_there_twice() -> None:
    with pytest.raises(Refused, match="twice"):
        read("2026-12-23, 5\n2026-12-23, 6")

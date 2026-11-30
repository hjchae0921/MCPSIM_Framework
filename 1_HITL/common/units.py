"""Unit conventions for values proposed and reviewed in HITL."""

import re
import unicodedata

_LENGTH = re.compile(r"(?<![A-Za-zμ])(?:mm|cm|um|μm|nm|km|m)(?![A-Za-zμ])")
_NON_KELVIN = re.compile(r"(?:°\s*[CF]|deg\s*[CF]\b|celsius|fahrenheit|섭씨|화씨)", re.I)


def unit_context(summary):
    return {"length_unit": summary.get("coordinate_unit"), "temperature_unit": "K"}


def check_unit(unit, summary, quantity=""):
    """Report explicit unit mismatches for review without changing the unit or value."""
    if unit is None:
        return
    spelling = unicodedata.normalize("NFKC", unit).replace("μm", "um").strip()
    target = summary.get("coordinate_unit")
    for length in _LENGTH.findall(spelling):
        if not target:
            raise ValueError("메시 좌표의 길이 단위를 먼저 선택해 주세요.")
        if length != target.replace("µm", "um").replace("μm", "um"):
            raise ValueError(f"{quantity}: 메시 길이 단위 {target} 기준으로 값과 단위를 입력해 주세요.")
    name = quantity.lower().strip().replace(" ", "_")
    absolute_temperature = name in {"온도", "온도_t", "temperature"} or name.endswith("_temperature")
    if _NON_KELVIN.search(spelling) or (absolute_temperature and spelling != "K"):
        raise ValueError(f"{quantity}: 온도는 K로, 온도차가 포함된 계수도 K 기준으로 입력해 주세요.")

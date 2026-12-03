"""Choose report quantities by reference to the approved physical relations."""
import hashlib
import json
from typing import Annotated, Literal

from pydantic import Field
from common.schema import Record, Text


class FieldChoice(Record):
    name: Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]*$")]
    label: Text
    kind: Literal["scalar", "vector", "tensor"]
    equations: list[str]


class Choices(Record):
    fields: list[FieldChoice]


def choices(service, state):
    relations = {}
    for key in ("kinematics", "constitutive"):
        for eq in state["formulation"].get(key) or []:
            ref = key + "_" + hashlib.sha256(eq.encode()).hexdigest()[:12]
            relations[ref] = eq
    if not relations:
        return []
    prompt = ("확정된 운동학·구성방정식에서 직접 정의된, 학생이 보고 싶은 대표적인 체적 파생장을 제안한다. "
              "각 항목에 고유한 영어 name, 한국어 label, 값의 kind, 계산에 필요한 모든 원식의 ID를 넣는다. "
              "예를 들어 응력은 필요한 변형률 관계도 참조한다. 직접 미지장, 물성, 경계값, 성분과 크기, "
              "총량 및 극값은 별도 장으로 제안하지 않는다. 정의된 파생장이 없으면 빈 목록을 반환한다.")
    unknowns = state["confirmed_selection"]["problem"]["unknowns"]
    messages = [{"role":"system","content":prompt},{"role":"user","content":json.dumps(
        {"unknowns":unknowns, "relations":relations}, ensure_ascii=False)}]

    def validate(raw):
        fields = Choices.model_validate_json(raw).model_dump()["fields"]
        names = set(unknowns)
        for field in fields:
            refs = field["equations"]
            if field["name"] in names or not refs or not set(refs) <= relations.keys():
                raise ValueError("Use unique derived names and existing relation IDs.")
            names.add(field["name"])
            field["equations"] = {ref:relations[ref] for ref in refs}
        return fields

    model, reasoning = service.model_settings(state,"formulation")
    fields, _ = service._ask_validated(state, "derived_fields", model, messages,
        Choices.model_json_schema(), {"derived_prompt.txt":prompt}, validate, reasoning=reasoning)
    return fields

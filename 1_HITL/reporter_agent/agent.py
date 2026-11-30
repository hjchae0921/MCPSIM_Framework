"""Generate student explanations for one completed run, alongside its original equations."""

import json
import re
from pathlib import Path
from typing import Annotated
from pydantic import AfterValidator, Field, ValidationError

from common.models import completion_options
from common.schema import Record, Text, generation_schema
from web.host import UserError


REPORT_MODEL = "gpt-5.5"
REPORT_REASONING = "medium"


def check_report_text(value):
    # Some JSON responses corrupt the leading backslash of a math font command.
    value = re.sub(r"(\\\()[\x00\x7f](?=(?:mathbf|boldsymbol)\{)", lambda m: m[1] + "\\", value)
    if any((ord(ch) < 32 and ch != "\n") or ch == "\x7f" for ch in value):
        raise ValueError("Unexpected control character in report text.")
    # Mesh region identifiers inside a plain LaTeX text span have literal underscores.
    value = re.sub(r"\\text\{[^{}\\]*\}", lambda m: m[0].replace("_", r"\_"), value)
    return value.replace(r"\\(", r"\(").replace(r"\\)", r"\)")


ReportText = Annotated[Text, AfterValidator(check_report_text)]


class Explanation(Record):
    title: ReportText
    introduction: ReportText
    governing: ReportText
    constitutive: ReportText
    weak_form: ReportText
    boundary_conditions: ReportText
    function_space: ReportText
    numerical_method: ReportText


class BoundaryRow(Record):
    region: ReportText
    kind: ReportText
    condition: ReportText


class ReportDraft(Record):
    explanation: Explanation
    applied_weak_form: list[ReportText] = Field(min_length=1)
    boundary_rows: list[BoundaryRow]


def generate(host, cards, context, folder, language, *, model=REPORT_MODEL, reasoning=REPORT_REASONING):
    weak = cards["weak_form"]
    form = weak["formulation"]
    governing = context.get("governing_equations")
    if not governing:
        raise UserError("이 실행의 정식화 카드에 지배방정식을 추가한 뒤 보고서를 열어 주세요.", 409)
    equations = {
        "governing": governing,
        "constitutive": form["constitutive"] or [],
        "weak_form": [
            eq[key] for eq in form["weak_form"]
            for key in (("bilinear_form", "linear_form") if eq["type"] == "linear" else ("residual", "jacobian"))
        ],
    }
    payload = {
        "language": language,
        "initial_request": context.get("initial_request"),
        "governing_equations": governing,
        "weak_form_card": weak,
        "function_space_card": cards["function_space"],
        "boundary_card": cards["boundary_conditions"],
        "mesh_regions": cards["mesh"]["mesh"]["regions"],
        "solver_card": cards["solve"],
        "code": {},
    }
    for stage in ("1_mesh", "2_function_space", "3_weak_form", "4_boundary_conditions", "5_solve"):
        path = folder / stage / "final.py"
        if not path.is_file():
            raise UserError("해당 실행의 최종 풀이 코드를 찾지 못했습니다.", 409)
        payload["code"][stage] = path.read_text()
    prompt = Path(__file__).with_name("prompt.txt").read_text()
    result = host.client(model).chat.completions.create(
        model=model,
        **completion_options(model, 6500, reasoning),
        messages=[{"role": "system", "content": prompt},
                  {"role": "user", "content": json.dumps(payload, ensure_ascii=False)}],
        response_format={"type": "json_schema", "json_schema": {
            "name": "student_report", "strict": True, "schema": generation_schema(ReportDraft.model_json_schema()),
        }},
    )
    choice = result.choices[0]
    if choice.finish_reason != "stop" or not choice.message.content:
        raise UserError("보고서 생성이 완료되지 않았습니다. 다시 시도해 주세요.", 502)
    try:
        draft = ReportDraft.model_validate_json(choice.message.content)
    except ValidationError:
        raise UserError("보고서 응답의 양식을 확인할 수 없습니다. 다시 시도해 주세요.", 502) from None
    equations["applied_weak_form"] = draft.applied_weak_form
    return {"text": draft.explanation.model_dump(), "equations": equations, "language": language,
            "boundary_rows": [row.model_dump() for row in draft.boundary_rows],
            "model": result.model, "reasoning": reasoning}

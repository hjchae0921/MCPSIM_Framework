"""Three prose-only educational reporters. Tables, equations and figures belong to the renderer."""
import json
from pathlib import Path
from typing import Annotated

from pydantic import AfterValidator

from common.models import completion_options
from common.schema import Record, Text, generation_schema
from web.host import UserError

REPORT_MODEL = "gpt-5.4-mini"
REPORT_REASONING = "low"
REPORT_LANGUAGES = {
    "ko": "Korean", "en": "English", "ja": "Japanese",
    "zh": "Simplified Chinese", "de": "German",
}
HERE = Path(__file__).parent


def prose(value):
    value = value.replace(r"\n\n", "\n\n").strip()
    if not any(char.isalpha() for char in value):
        raise ValueError("Write an explanation for the student.")
    return value


RequiredParagraph = Annotated[Text, AfterValidator(prose)]
Paragraph = RequiredParagraph | None


class Problem(Record):
    analysis_objective: Paragraph
    modeling_assumptions: Paragraph
    governing_equation: Paragraph
    constitutive_equation: Paragraph
    boundary_conditions: Paragraph


class Numerical(Record):
    weak_form: RequiredParagraph
    spatial_discretization: RequiredParagraph
    finite_element_approximation: RequiredParagraph
    system_assembly: RequiredParagraph
    numerical_solver: RequiredParagraph


class Result(Record):
    result_description: RequiredParagraph
    quantitative_analysis: RequiredParagraph
    spatial_distribution: RequiredParagraph
    physical_interpretation: RequiredParagraph
    engineering_implication: RequiredParagraph


def explain(host, schema, prompt_name, content, language, *, model=REPORT_MODEL):
    prompt = (HERE / "prompt.txt").read_text() + "\n" + (HERE / prompt_name).read_text()
    output_language = REPORT_LANGUAGES[language]
    prompt += f"\nWrite every paragraph in {output_language}, regardless of the language of the inputs."
    messages = [{"role": "system", "content": prompt}, {"role": "user", "content": content}]
    for attempt in range(2):
        response = host.client(model).chat.completions.create(
            model=model, **completion_options(model, 4500, REPORT_REASONING),
            messages=messages, response_format={"type": "json_schema", "json_schema": {
                "name": schema.__name__, "strict": True, "schema": generation_schema(schema.model_json_schema())}},
        )
        choice = response.choices[0]
        if choice.finish_reason == "stop" and choice.message.content:
            try:
                draft = schema.model_validate_json(choice.message.content)
                return {"prose": draft.model_dump(), "model": response.model, "reasoning": REPORT_REASONING}
            except ValueError:
                pass
        if not attempt:
            messages.append({
                "role": "user",
                "content": f"Return the specified JSON with complete explanations in {output_language}.",
            })
    raise UserError(f"{schema.__name__} 보고서 응답을 검증하지 못했습니다. 다시 시도해 주세요.", 502)


def chapter(host, schema, prompt_name, data, *, model=REPORT_MODEL):
    return explain(host, schema, prompt_name, json.dumps(data, ensure_ascii=False), data["language"], model=model)

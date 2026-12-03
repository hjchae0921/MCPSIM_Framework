"""Partial space judgments and server-owned clarification routing."""

from typing import Annotated
from pydantic import Field, model_validator, field_validator, create_model
from common.schema import Record, Text, Dimension, CouplingType, normalized_coupling
from copy import deepcopy
from enum import Enum
from common.authoring import space_targets


class Space(Record):
    family: Text
    degree: Annotated[int, Field(ge=0)]


class Unknown(Record):
    name: Text
    quantity: Text
    shape: list[Dimension]
    function_space: Space


class FunctionSpaceCard(Record):
    unknowns: Annotated[list[Unknown], Field(min_length=1)]
    coupling_type: CouplingType

    @field_validator("coupling_type", mode="before")
    @classmethod
    def legacy_type(cls, value):
        return normalized_coupling(value)

    @model_validator(mode="after")
    def unique_names(self):
        names = [field.name for field in self.unknowns]
        if len(set(names)) != len(names):
            raise ValueError("Primary unknown names must be distinct.")
        return self


class PartialSpace(Record):
    family: Text | None
    degree: Annotated[int, Field(ge=0)] | None


class PartialUnknown(Record):
    quantity: Text | None
    shape: (
        Annotated[
            list[Dimension],
            Field(
                description="Value shape: [] for a scalar; distinguish it from spatial dimension."
            ),
        ]
        | None
    )
    function_space: PartialSpace


class Option(Record):
    label: Text
    description: Text


def response_model(selection):
    names = selection["problem"]["unknowns"]
    # Aliases keep approved names usable even when they match Pydantic attributes.
    Unknowns = create_model(
        "ApprovedUnknownJudgments",
        __base__=Record,
        **{f"field_{i}": (PartialUnknown, Field(alias=name)) for i, name in enumerate(names)},
    )
    Card = create_model(
        "PartialFunctionSpaceCard",
        __base__=Record,
        __doc__=(
            "Fill supported judgments. Null marks genuine uncertainty; [] and degree zero are"
            " resolved values."
        ),
        unknowns=(Unknowns, ...),
    )
    paths = space_targets(selection)
    Target = Enum(
        "FunctionSpaceTarget",
        {f"item_{i}": p for i, p in enumerate([*paths, "formulation"])},
        type=str,
    )
    Ambiguity = create_model(
        "FunctionSpaceAmbiguity",
        __base__=Record,
        target=(Target, ...),
        explanation=(
            Text,
            Field(
                description=(
                    "Explain in Korean what information is missing and how it affects the space or"
                    " approved formulation."
                )
            ),
        ),
        options=(
            Annotated[list[Option], Field(min_length=2)] | None,
            Field(
                description=(
                    "Meaningful alternatives, or null for clarification or upstream formulation"
                    " review."
                )
            ),
        ),
    )
    Assessment = create_model(
        "FunctionSpaceAssessment",
        __base__=Record,
        card=(Card, ...),
        explanation=(
            Text,
            Field(description="A Korean explanation of the proposed spaces and assumptions."),
        ),
        ambiguities=(list[Ambiguity], ...),
    )
    return create_model("FunctionSpaceResponse", __base__=Record, response=(Assessment, ...))


def assemble_draft(assessment, selection):
    raw = assessment["card"]
    return {
        "unknowns": [
            {"name": name, **deepcopy(raw["unknowns"][name])}
            for name in selection["problem"]["unknowns"]
        ],
        "coupling_type": normalized_coupling(selection["problem"]["coupling"]["type"]),
    }


def unresolved_targets(card):
    missing = []
    for field in card["unknowns"]:
        prefix = "unknowns." + field["name"]
        missing += [prefix + "." + key for key in ("quantity", "shape") if field[key] is None]
        missing += [
            prefix + ".function_space." + key
            for key in ("family", "degree")
            if field["function_space"][key] is None
        ]
    return missing


def select_question(assessment, card):
    missing = unresolved_targets(card)
    item = next((a for a in assessment["ambiguities"] if a["target"] == "formulation"), None)
    if item is not None:
        return {
            "question_type": "input",
            "question": item["explanation"],
            "options": [],
            "targets": ["formulation"],
            "requires_formulation_review": True,
        }
    if not missing:
        return None
    item = next((a for a in assessment["ambiguities"] if a["target"] in missing), None)
    if item is None:
        raise ValueError(
            "Explain a genuine ambiguity for an unresolved function-space field: "
            + ", ".join(missing)
        )
    return {
        "question_type": "choice" if item["options"] else "input",
        "question": item["explanation"],
        "options": item["options"] or [],
        "targets": [item["target"]],
    }


def empty_card(selection):
    return {
        "unknowns": {
            name: {
                "quantity": None,
                "shape": None,
                "function_space": {"family": None, "degree": None},
            }
            for name in selection["problem"]["unknowns"]
        },
    }


def provider_reply(turn, selection):
    """Replay judgments and adapt legacy turns without rewriting their checkpoints."""
    if "assessment" in turn:
        assessment = deepcopy(turn["assessment"])
        assessment["card"].pop("state_variables", None)
        assessment["ambiguities"] = [
            item for item in assessment["ambiguities"]
            if item["target"].split(".")[0] != "state_variables"
        ]
        return assessment
    value = turn["response"]
    if "proposed_card" in value:
        card = value["proposed_card"]
        return {
            "card": {
                "unknowns": {
                    u["name"]: {k: deepcopy(v) for k, v in u.items() if k != "name"}
                    for u in card["unknowns"]
                },
            },
            "explanation": value.get("explanation", ""),
            "ambiguities": [],
        }
    items = []
    for target in value.get("targets", []):
        if target.split(".")[0] == "state_variables":
            continue
        items.append(
            {
                "target": target,
                "explanation": value.get("question", ""),
                "options": value.get("options") if len(value.get("options", [])) >= 2 else None,
            }
        )
    return {
        "card": empty_card(selection),
        "explanation": value.get("question", ""),
        "ambiguities": items,
    }

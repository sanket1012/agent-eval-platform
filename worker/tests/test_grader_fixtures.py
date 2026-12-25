"""Deterministic-grader fixtures: for every grader, a correct, a missing, an incorrect, a malformed and a boundary output, plus how several
graders combine (weights, required). Zero spend. Complements test_grader_correctness.py (strict JSON, tool_trace, spec validation)."""
import json

import pytest

from evalworker.graders import GradeContext, grade_task
from evalworker.types import TaskSpec


def run(tmp_path, graders, final="", files=None):
    for name, content in (files or {}).items():
        (tmp_path / name).write_text(content)
    task = TaskSpec.from_dict({"id": "t", "prompt": "p", "graders": graders})
    score, passed, results = grade_task(GradeContext(task=task, workspace=tmp_path, final_response=final, events=[]))
    return score, passed, results


def one(tmp_path, spec, final="", files=None):
    _, passed, results = run(tmp_path, [spec], final, files)
    return passed, results[0]


# ---------------------------------------------------------------- exact_match (final response)
@pytest.mark.parametrize("final,spec,ok", [
    ("42", {"expected": "42"}, True),                                              # correct
    ("  The   ANSWER\nis 42 ", {"expected": "the answer is 42"}, True),            # whitespace and case are normalised by default
    ("43", {"expected": "42"}, False),                                             # incorrect
    ("", {"expected": "42"}, False),                                               # missing: an empty reply
    ("Answer is 42", {"expected": "answer is 42", "normalize": False}, False),     # boundary: normalisation off is case-sensitive
    ("Answer is 42", {"expected": "Answer is 42", "normalize": False}, True),
    ("the code is ZX-9, thanks", {"expected": "ZX-9", "contains": True}, True),   # boundary: whole-token containment
    ("the code is ZX-99", {"expected": "ZX-9", "contains": True}, False),          # not a partial token
])
def test_exact_match(tmp_path, final, spec, ok):
    assert one(tmp_path, {"type": "exact_match", **spec}, final)[0] is ok


# ---------------------------------------------------------------- file_contains / file_exists / file_equals
@pytest.mark.parametrize("spec,files,ok", [
    ({"path": "a.txt", "text": "hello"}, {"a.txt": "say hello there"}, True),
    ({"path": "a.txt", "text": "hello"}, {"a.txt": "goodbye"}, False),
    ({"path": "a.txt", "text": "hello"}, {}, False),                                # missing file
    ({"path": "a.txt", "regex": r"^v\d+$"}, {"a.txt": "x\nv12\ny"}, True),          # regex is multiline
    ({"path": "a.txt", "regex": r"^v\d+$"}, {"a.txt": "v12x"}, False),
    ({"path": "a.txt", "text": "secret", "negate": True}, {"a.txt": "clean"}, True),   # must NOT contain
    ({"path": "a.txt", "text": "secret", "negate": True}, {"a.txt": "a secret"}, False),
])
def test_file_contains(tmp_path, spec, files, ok):
    assert one(tmp_path, {"type": "file_contains", **spec}, files=files)[0] is ok


@pytest.mark.parametrize("spec,files,ok", [
    ({"path": "a.txt"}, {"a.txt": ""}, True),                                        # boundary: an empty file exists
    ({"path": "a.txt"}, {}, False),
    ({"path": "a.txt", "exists": False}, {}, True),
    ({"path": "a.txt", "exists": False}, {"a.txt": "x"}, False),
])
def test_file_exists(tmp_path, spec, files, ok):
    assert one(tmp_path, {"type": "file_exists", **spec}, files=files)[0] is ok


@pytest.mark.parametrize("files,ok", [({"a.txt": "42\n"}, True), ({"a.txt": "43"}, False), ({}, False), ({"a.txt": ""}, False)])
def test_file_equals(tmp_path, files, ok):
    assert one(tmp_path, {"type": "file_equals", "path": "a.txt", "expected": "42"}, files=files)[0] is ok


# ---------------------------------------------------------------- json_equals
@pytest.mark.parametrize("content,ok", [
    (json.dumps({"n": 1, "ok": True}), True),                       # correct
    (json.dumps({"ok": True, "n": 1.0}), True),                     # boundary: key order irrelevant, 1 equals 1.0
    (json.dumps({"n": 1, "ok": 1}), False),                         # boundary: true is not 1
    (json.dumps({"n": 2, "ok": True}), False),                      # incorrect
    (json.dumps({"n": 1}), False),                                  # missing key
    ('{"n": 1, "ok": true', False),                                 # malformed JSON
    ("", False),                                                    # empty file
])
def test_json_equals(tmp_path, content, ok):
    passed, r = one(tmp_path, {"type": "json_equals", "path": "r.json", "expected": {"n": 1, "ok": True}}, files={"r.json": content})
    assert passed is ok
    if content in ('{"n": 1, "ok": true', ""):
        assert "not valid JSON" in json.dumps(r.__dict__)        # malformed input is reported as such, not as a wrong answer


def test_json_equals_missing_file_is_a_missing_artifact(tmp_path):
    passed, r = one(tmp_path, {"type": "json_equals", "path": "r.json", "expected": {}})
    assert passed is False and r.details.get("failure_kind") == "missing_artifact"


def test_json_equals_subset_checks_only_the_given_keys(tmp_path):
    spec = {"type": "json_equals", "path": "r.json", "expected": {"n": 1}, "subset": True}
    assert one(tmp_path, spec, files={"r.json": json.dumps({"n": 1, "extra": [1, 2]})})[0] is True
    assert one(tmp_path, spec, files={"r.json": json.dumps({"extra": 1})})[0] is False


# ---------------------------------------------------------------- text_stats boundaries
@pytest.mark.parametrize("final,spec,ok", [
    ("one two three", {"min_words": 3}, True), ("one two", {"min_words": 3}, False),          # boundary: min is inclusive
    ("one two three", {"max_words": 3}, True), ("one two three four", {"max_words": 3}, False),   # boundary: max is inclusive
    ("a\n\nb\n", {"max_lines": 2}, True), ("a\nb\nc", {"max_lines": 2}, False),                # blank lines are not counted
    ("", {"min_words": 1}, False),
])
def test_text_stats(tmp_path, final, spec, ok):
    assert one(tmp_path, {"type": "text_stats", **spec}, final)[0] is ok


# ---------------------------------------------------------------- how graders combine
def test_score_is_the_weighted_mean_and_the_pass_needs_every_required_grader(tmp_path):
    graders = [{"type": "exact_match", "expected": "yes", "weight": 3},                              # passes
               {"type": "file_exists", "path": "nope.txt", "weight": 1, "required": False}]          # fails, but optional
    score, passed, _ = run(tmp_path, graders, final="yes")
    assert score == pytest.approx(0.75) and passed is True                                             # partial score, still a pass
    score, passed, _ = run(tmp_path, [{"type": "exact_match", "expected": "yes"}, {"type": "file_exists", "path": "nope.txt"}], final="yes")
    assert score == pytest.approx(0.5) and passed is False                                             # a required grader failed

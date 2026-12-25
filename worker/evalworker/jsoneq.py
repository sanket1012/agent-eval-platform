"""Strict JSON equality. Python's `==` treats True == 1 and False == 0, so a mock argument `true` would match an expected `1`
and a grader comparing `{"ok": true}` to `{"ok": 1}` would pass. JSON has distinct boolean and number types: they must not be equal.
Numbers still compare by value (1 == 1.0), which is what JSON consumers expect. Used by json_equals, state_equals, mock-tool
argument matching, `if_state` conditions and tool_trace argument matching."""
from __future__ import annotations

from typing import Any


def _is_num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def json_eq(a: Any, b: Any) -> bool:
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if _is_num(a) and _is_num(b):
        return a == b
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(json_eq(v, b[k]) for k, v in a.items())
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(json_eq(x, y) for x, y in zip(a, b))
    if type(a) is not type(b) and not (isinstance(a, str) and isinstance(b, str)):
        return False
    return a == b


def json_subset(expected: Any, actual: Any) -> bool:
    """Partial matching: every key of an expected object must be present and match (recursively); anything else must be strictly equal.
    Lists are compared whole, so "a list contains X" is not expressible here on purpose (use an exact list)."""
    if isinstance(expected, dict):
        return isinstance(actual, dict) and all(k in actual and json_subset(v, actual[k]) for k, v in expected.items())
    return json_eq(expected, actual)

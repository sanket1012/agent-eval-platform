"""Error taxonomy. The key distinction: infrastructure failure vs agent failure.

* InfraError  -> the platform/provider failed (rate limit, 5xx, network, crashed runner).
                 Retried with backoff; if it never succeeds the trial is 'error' and EXCLUDED from scoring.
* anything the agent did wrong (bad tool args, ran out of steps, wrong answer) is NOT an InfraError;
  it is scored as a failure. Mixing these up would corrupt results.
"""
from __future__ import annotations

import re


class InfraError(Exception):
    def __init__(self, message: str, kind: str = "infra", retryable: bool = True, retry_after_s: float | None = None):
        super().__init__(message)
        self.kind = kind
        self.retryable = retryable
        self.retry_after_s = retry_after_s      # provider told us when to come back (Retry-After); the queue honours it


class ConfigError(Exception):
    """Invalid task/config/model. Never retried."""


_RETRYABLE_MARKERS = ("429", "rate limit", "rate_limit", "timed out", "timeout", "connection", "502", "503", "504",
                      "overloaded", "temporarily unavailable", "server error", "internal server error",
                      "provider returned error")      # OpenRouter's wrapper for a failure at the upstream provider (it arrives as HTTP 400)
_FATAL_MARKERS = ("401", "403", "invalid api key", "authentication", "insufficient credits", "payment required", "402")


def _throttled(text: str) -> InfraError | None:
    """OpenRouter answers HTTP 402 with reason `in_flight_budget_exhausted` when too many requests are in flight for the
    account's credit level. It is a transient throttle (it carries Retry-After), NOT an empty account: retry later."""
    t = text.lower()
    if "in_flight_budget" in t or "in-flight requests" in t:
        m = re.search(r"retry-after['\"]?\s*:\s*['\"]?(\d+)", t)
        return InfraError(text, kind="provider_throttled", retryable=True, retry_after_s=float(m.group(1)) if m else 60.0)
    return None


def classify_error_text(text: str) -> InfraError | None:
    """Best-effort classification of an error string from a harness we do not control (e.g. Hermes)."""
    t = text.lower()
    if (thr := _throttled(text)):
        return thr
    if any(m in t for m in _FATAL_MARKERS):
        return InfraError(text, kind="auth_or_billing", retryable=False)
    if any(m in t for m in _RETRYABLE_MARKERS):
        return InfraError(text, kind="provider_transient", retryable=True)
    return None


def classify_exception(exc: BaseException) -> InfraError | None:
    """Map an SDK exception to InfraError, or None if it is an agent-level problem."""
    name = type(exc).__name__
    if name in ("RateLimitError", "APIConnectionError", "APITimeoutError", "InternalServerError", "ConnectError", "ReadTimeout"):
        return InfraError(f"{name}: {exc}", kind="provider_transient", retryable=True)
    if name in ("AuthenticationError", "PermissionDeniedError"):
        return InfraError(f"{name}: {exc}", kind="auth_or_billing", retryable=False)
    if name == "BadRequestError" and "provider returned error" in str(exc).lower():
        # NOT a malformed request from the agent: OpenRouter reports an upstream provider failure this way. Retried, and if it never
        # clears the trial is 'error' (visible, excluded from agent success, counted in end-to-end success), not an agent failure.
        return InfraError(f"{name}: {exc}", kind="provider_transient", retryable=True)
    if name == "APIStatusError":
        code = getattr(exc, "status_code", 0)
        if (thr := _throttled(str(exc))):
            return thr
        if code in (402, 401, 403):
            return InfraError(f"HTTP {code}: {exc}", kind="auth_or_billing", retryable=False)
        if code >= 500 or code == 429:
            return InfraError(f"HTTP {code}: {exc}", kind="provider_transient", retryable=True)
    return None

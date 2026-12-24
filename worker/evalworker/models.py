"""Model adapter layer: turns a catalog id into an OpenAI-compatible endpoint + price.

Adding a model that an existing provider serves = one entry in config/models.yaml.
Adding a new provider = one resolver function + one line in PROVIDERS below; ModelCatalog.resolve is not touched
(every provider just needs an OpenAI-compatible endpoint).
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable

import yaml

from .errors import ConfigError
from .types import ResolvedModel, Usage

def _prices(model_id: str, entry: dict[str, Any]) -> dict[str, Any]:
    return {**{k: entry.get(k) for k in ("price_in_per_m", "price_out_per_m", "price_cache_read_per_m", "price_cache_write_per_m")},
            "api_name": entry.get("api_name", "")}


def _openrouter(model_id: str, entry: dict[str, Any]) -> ResolvedModel:
    return ResolvedModel(id=model_id, provider="openrouter",
                         base_url=os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1"),
                         api_key=os.environ.get("OPENROUTER_API_KEY", ""), **_prices(model_id, entry))


def _openai_compatible(model_id: str, entry: dict[str, Any]) -> ResolvedModel:
    if "base_url" not in entry:
        raise ConfigError(f"model {model_id}: openai_compatible needs base_url")
    env = entry.get("api_key_env")
    key = os.environ.get(env, "") if env else "none"          # no api_key_env = a local server that needs no key
    if env and not key:
        raise ConfigError(f"model {model_id}: environment variable {env} is not set (add it to .env)")
    return ResolvedModel(id=model_id, provider="openai_compatible", base_url=entry["base_url"], api_key=key, **_prices(model_id, entry))


def _fake(model_id: str, entry: dict[str, Any]) -> ResolvedModel:
    return ResolvedModel(id=model_id, provider="fake", base_url=os.environ.get("FAKE_LLM_URL", "http://127.0.0.1:0/v1"),
                         api_key="fake", **_prices(model_id, entry))


# The provider registry: one explicit line per provider, mirroring HARNESSES in harnesses/__init__.py.
# A resolver takes (catalog id, its models.yaml entry) and returns a ResolvedModel (endpoint, key, prices).
PROVIDERS: dict[str, Callable[[str, dict[str, Any]], ResolvedModel]] = {
    "openrouter": _openrouter,
    "openai_compatible": _openai_compatible,
    "fake": _fake,
}


class ModelCatalog:
    def __init__(self, models: dict[str, dict[str, Any]]):
        self.models = models

    @classmethod
    def load(cls, path: str | Path | None = None) -> "ModelCatalog":
        path = Path(path or os.environ.get("MODELS_YAML", "/config/models.yaml"))
        return cls(yaml.safe_load(path.read_text())["models"])

    def resolve(self, model_id: str) -> ResolvedModel:
        entry = self.models.get(model_id)
        if entry is None:
            raise ConfigError(f"unknown model {model_id!r}; add it to config/models.yaml")
        provider = entry.get("provider", "openrouter")
        if provider not in PROVIDERS:
            raise ConfigError(f"model {model_id}: unknown provider {provider!r}; available: {sorted(PROVIDERS)}")
        return PROVIDERS[provider](model_id, entry)


def compute_cost(model: ResolvedModel, usage: Usage) -> float | None:
    """The platform computes cost itself (tokens x catalog price, per cache bucket) so it is comparable across
    harnesses. Harness-reported costs, when present, are kept only as a cross-check."""
    if model.price_in_per_m is None or model.price_out_per_m is None:
        return None
    p_in = model.price_in_per_m
    p_cr = p_in if model.price_cache_read_per_m is None else model.price_cache_read_per_m
    p_cw = p_in if model.price_cache_write_per_m is None else model.price_cache_write_per_m
    uncached = max(usage.input_tokens - usage.cache_read_tokens - usage.cache_write_tokens, 0)
    return (uncached * p_in + usage.cache_read_tokens * p_cr + usage.cache_write_tokens * p_cw
            + usage.output_tokens * model.price_out_per_m) / 1e6

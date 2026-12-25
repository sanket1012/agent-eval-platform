"""The harness registry: one explicit line per harness.

Adding a harness = write a HarnessAdapter subclass in this folder, then add it to HARNESSES below. Nothing else changes.
"""
from .hermes import HermesHarness
from .minimal import MinimalHarness
from .openai_agents import OpenAIAgentsHarness

HARNESSES = {h.name: h for h in (HermesHarness, MinimalHarness, OpenAIAgentsHarness)}

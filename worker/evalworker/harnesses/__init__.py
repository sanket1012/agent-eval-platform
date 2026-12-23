"""The harness registry: one explicit line per harness.

Adding a harness = write a HarnessAdapter subclass in this folder, then add it to HARNESSES below. Nothing else changes.
"""
from .hermes import HermesHarness
from .minimal import MinimalHarness

HARNESSES = {h.name: h for h in (HermesHarness, MinimalHarness)}

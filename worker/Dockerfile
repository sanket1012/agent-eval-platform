# Worker = official Hermes image (Python 3.14 + Hermes venv) + our eval runtime.
# Pinned by digest so results stay reproducible; bump deliberately.
FROM nousresearch/hermes-agent@sha256:9e2becbb852d515be0261ae813bffbfc5bd0389446e90e7518f93b4d58be90a0
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
RUN uv pip install --python /opt/hermes/.venv/bin/python "psycopg[binary]>=3.2" "pytest>=8" "pyyaml"
# OpenAI Agents SDK (the `openai-agents` harness). Every package Hermes shipped with is held at its shipped version (-c), so adding the SDK
# can never change what the Hermes experiments run on: if the SDK needed a newer `openai` or `pydantic` the build would fail instead.
# 0.20.0 is the newest release that works with the `openai` already in the Hermes image.
RUN uv pip freeze --python /opt/hermes/.venv/bin/python > /tmp/hermes-constraints.txt \
 && uv pip install --python /opt/hermes/.venv/bin/python -c /tmp/hermes-constraints.txt "openai-agents==0.20.0" \
 && rm /tmp/hermes-constraints.txt
# Root-only parent for the skill library mount: agents run as other uids and cannot traverse into it.
RUN mkdir -p /opt/private && chmod 700 /opt/private
WORKDIR /app
ENV PYTHONPATH=/app PYTHONUNBUFFERED=1
COPY evalworker /app/evalworker
ENTRYPOINT ["/opt/hermes/.venv/bin/python", "-m", "evalworker"]

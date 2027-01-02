FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76 AS base
FROM base AS dependencies
COPY --from=ghcr.io/astral-sh/uv:0.11.13@sha256:841c8e6fe30a8b07b4478d12d0c608cba6de66102d29d65d1cc423af86051563 /uv /usr/local/bin/
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --only-group api --no-install-project --no-cache --no-python-downloads

FROM base
WORKDIR /app
ENV PATH="/app/.venv/bin:$PATH" PYTHONPATH=/app/src PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 \
    SERPENTLAB_HOST=0.0.0.0 PORT=8000
COPY --from=dependencies /app/.venv .venv
COPY src/ src/
COPY artifacts/ artifacts/
COPY resources/v2/live/ live/
COPY resources/v2/swagger/ swagger/
ENV SERPENTLAB_V2_ROOT=live SERPENTLAB_SWAGGER=swagger
USER 10001:10001
EXPOSE 8000
CMD ["python", "-m", "serpentlab.api"]

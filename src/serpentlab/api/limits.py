"""Bound prediction requests before JSON decoding, including streamed bodies."""

from collections import Counter

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

MAX_BYTES = 8192
MAX_DECISION_BYTES = 192 * 1024


class PredictionLimit:
    def __init__(self, app: ASGIApp, counts: Counter[str]) -> None:
        self.app = app
        self.counts = counts
        self.active = 0

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] != "POST"
            or scope["path"] not in ("/predict", "/v2/decide")
        ):
            await self.app(scope, receive, send)
            return

        if scope["path"] == "/predict":
            await self.bounded(scope, receive, send, MAX_BYTES)
            return

        # One event loop per process. Reserve before reading or decoding JSON.
        if self.active >= 2:
            response = JSONResponse({"detail": "Service occupé"}, status_code=429)
            await response(scope, receive, send)
            return
        self.active += 1
        try:
            await self.bounded(scope, receive, send, MAX_DECISION_BYTES)
        finally:
            self.active -= 1

    async def bounded(
        self, scope: Scope, receive: Receive, send: Send, limit: int
    ) -> None:
        async def counted(message: Message) -> None:
            if scope["path"] == "/predict" and message["type"] == "http.response.start":
                self.counts[str(message["status"])] += 1
            await send(message)

        rejected = JSONResponse({"detail": "Corps trop volumineux"}, status_code=413)
        for name, value in scope["headers"]:
            if name == b"content-length" and (
                not value.isdigit() or len(value) > 10 or int(value) > limit
            ):
                await rejected(scope, receive, counted)
                return

        data = bytearray()
        while True:
            part = await receive()
            if part["type"] == "http.disconnect":
                return
            chunk: bytes = part.get("body", b"")
            if len(data) + len(chunk) > limit:
                await rejected(scope, receive, counted)
                return
            data.extend(chunk)
            if not part.get("more_body", False):
                break

        async def replay() -> Message:
            return {"type": "http.request", "body": bytes(data), "more_body": False}

        await self.app(scope, replay, counted)

"""Bound prediction requests before JSON decoding, including streamed bodies."""

from collections import Counter

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

MAX_BYTES = 8192


class PredictionLimit:
    def __init__(self, app: ASGIApp, counts: Counter[str]) -> None:
        self.app = app
        self.counts = counts

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] != "POST"
            or scope["path"] != "/predict"
        ):
            await self.app(scope, receive, send)
            return

        async def counted(message: Message) -> None:
            if message["type"] == "http.response.start":
                self.counts[str(message["status"])] += 1
            await send(message)

        rejected = JSONResponse({"detail": "Corps trop volumineux"}, status_code=413)
        for name, value in scope["headers"]:
            if name == b"content-length" and (
                not value.isdigit() or len(value) > 10 or int(value) > MAX_BYTES
            ):
                await rejected(scope, receive, counted)
                return

        data = bytearray()
        while True:
            part = await receive()
            if part["type"] == "http.disconnect":
                return
            chunk: bytes = part.get("body", b"")
            if len(data) + len(chunk) > MAX_BYTES:
                await rejected(scope, receive, counted)
                return
            data.extend(chunk)
            if not part.get("more_body", False):
                break

        async def replay() -> Message:
            return {"type": "http.request", "body": bytes(data), "more_body": False}

        await self.app(scope, replay, counted)

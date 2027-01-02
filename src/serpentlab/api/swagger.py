"""Offline Swagger UI for the local candidate only."""

from pathlib import Path

from fastapi import FastAPI
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles


def install(app: FastAPI, directory: Path) -> None:
    app.mount("/swagger", StaticFiles(directory=directory), name="swagger")

    @app.get("/docs", include_in_schema=False)
    def docs() -> HTMLResponse:
        response = get_swagger_ui_html(
            openapi_url="/openapi.json",
            title="SerpentLab AI · Swagger",
            swagger_js_url="/swagger/swagger-ui-bundle.js",
            swagger_css_url="/swagger/swagger-ui.css",
            swagger_favicon_url="data:,",
            swagger_ui_parameters={
                "validatorUrl": None,
                "defaultModelsExpandDepth": -1,
            },
        )
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; connect-src 'self'; img-src 'self' data:; "
            "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; "
            "frame-ancestors 'none'; object-src 'none'"
        )
        return response

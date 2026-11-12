"""Consistent error envelope + exception handlers."""

from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError

from nexus_core.security.permissions import AuthorizationError
from nexus_core.clients.rust_service import RustServiceUnavailable

from app.deps import ApiError


def error_response(status: int, code: str, message: str, details: dict | None = None) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content={"error": {"code": code, "message": message, "details": details or {}}},
    )


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def api_error_handler(_request: Request, exc: ApiError):
        return error_response(exc.status, exc.code, exc.message, exc.details)

    @app.exception_handler(AuthorizationError)
    async def authz_error_handler(_request: Request, exc: AuthorizationError):
        status = 403 if exc.code == "forbidden" else 404
        return error_response(status, exc.code, str(exc))

    @app.exception_handler(RustServiceUnavailable)
    async def rust_error_handler(_request: Request, exc: RustServiceUnavailable):
        return error_response(503, "service_unavailable", f"Upload validation service unavailable: {exc}")

    @app.exception_handler(RequestValidationError)
    async def validation_handler(_request: Request, exc: RequestValidationError):
        details = {"errors": [{"loc": [str(x) for x in e.get("loc", [])], "msg": e.get("msg", "")} for e in exc.errors()]}
        return error_response(422, "validation_error", "Request validation failed", details)

    @app.exception_handler(IntegrityError)
    async def integrity_handler(_request: Request, exc: IntegrityError):
        return error_response(409, "conflict", "Resource conflict (duplicate or constraint violation)")

    @app.exception_handler(Exception)
    async def unhandled_handler(_request: Request, exc: Exception):
        import logging

        logging.getLogger("nexus.api").exception("unhandled error")
        return error_response(500, "internal_error", "Internal server error")

"""Structured JSON logging with a human-friendly console fallback."""

from __future__ import annotations

import json
import logging
import sys
from datetime import UTC, datetime

_LOG_RECORD_FIELDS = {
    "name", "msg", "levelname", "levelno", "pathname", "filename", "module",
    "funcName", "lineno", "threadName", "processName",
}


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict = {
            "ts": datetime.now(UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key, value in record.__dict__.items():
            if key not in _LOG_RECORD_FIELDS and not key.startswith("_") and key != "message":
                try:
                    json.dumps(value)
                    payload[key] = value
                except (TypeError, ValueError):
                    payload[key] = repr(value)
        if record.exc_info:
            payload["exc_info"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False)


def setup_logging(level: str = "INFO", json_output: bool | None = None) -> None:
    if json_output is None:
        json_output = level.upper() != "DEBUG"
    root = logging.getLogger()
    root.setLevel(level.upper())
    handler = logging.StreamHandler(sys.stdout)
    if json_output:
        handler.setFormatter(JsonFormatter())
    else:
        handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)-7s %(name)s — %(message)s")
        )
    root.handlers = [handler]
    # Quieten noisy libraries
    for noisy in ("httpx", "httpcore", "aioboto3", "botocore", "aiosqlite", "openai"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def get_logger(name: str) -> logging.Logger:
    return logging.getLogger(name)

"""Security primitives for the MCP server.

* SSRF protection for web_fetch: scheme allowlist, private-IP resolution
  checks on every redirect hop, credential-free URLs, response size caps.
* Capability tokens: short-lived JWTs minted by the agent-runtime AFTER
  Postgres-backed authorization. The MCP server verifies and intersects
  scopes — it NEVER decides access itself.
* Untrusted-data hygiene: tool outputs are plain text data for the model.
"""

from __future__ import annotations

import contextvars
import ipaddress
import socket
import uuid
from urllib.parse import urlparse

import httpx
import jwt

from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)

# The current request's bearer token, set by ASGI middleware (see main.py).
CURRENT_BEARER_TOKEN: contextvars.ContextVar[str] = contextvars.ContextVar("bearer_token", default="")


class SecurityViolation(Exception):
    pass


# ---------------------------------------------------------------- capability tokens
def require_capability(purpose: str = "kb_search") -> dict:
    """Verify the request's capability token; returns its payload (scope included)."""
    from nexus_core.security import TokenError, verify_capability_token

    token = CURRENT_BEARER_TOKEN.get()
    if not token:
        raise SecurityViolation("Missing capability token")
    try:
        return verify_capability_token(token, purpose=purpose)
    except TokenError as exc:
        raise SecurityViolation(str(exc)) from exc


def scope_kb_ids(payload: dict) -> list[str]:
    return list((payload.get("scope") or {}).get("kb_ids", []))


# ---------------------------------------------------------------- SSRF protection
PRIVATE_NETWORKS = [
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
]


def validate_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise SecurityViolation("Only http/https URLs are allowed")
    if parsed.username or parsed.password:
        raise SecurityViolation("Credentials in URLs are not allowed")
    host = parsed.hostname or ""
    if not host:
        raise SecurityViolation("URL has no host")
    # Hostname literal IPs
    try:
        ip = ipaddress.ip_address(host)
        if any(ip in network for network in PRIVATE_NETWORKS):
            raise SecurityViolation("Private network addresses are blocked")
        return
    except ValueError:
        pass
    # Local hostnames
    if host in ("localhost",) or host.endswith((".local", ".internal", ".localhost")):
        raise SecurityViolation("Local hostnames are blocked")


def resolve_and_check(host: str) -> None:
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as exc:
        raise SecurityViolation(f"Cannot resolve host: {host}") from exc
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if any(ip in network for network in PRIVATE_NETWORKS):
            raise SecurityViolation(f"Host {host} resolves to a private address")


async def safe_fetch(url: str, max_bytes: int | None = None, timeout: int | None = None) -> tuple[str, str]:
    """SSRF-hardened GET. Returns (text, final_url). Follows up to 3 redirects with re-validation."""
    settings = get_settings()
    max_bytes = max_bytes or settings.web_fetch_max_bytes
    timeout = timeout or settings.web_fetch_timeout

    validate_url(url)
    current_url = url
    for _hop in range(3):
        parsed = urlparse(current_url)
        resolve_and_check(parsed.hostname or "")
        async with httpx.AsyncClient(follow_redirects=False, timeout=timeout) as client:
            response = await client.get(current_url, headers={"User-Agent": "NEXUS-Knowledge-Assistant/1.0"})
        if response.is_redirect:
            location = response.headers.get("location", "")
            if not location:
                break
            from urllib.parse import urljoin

            current_url = urljoin(current_url, location)
            validate_url(current_url)
            continue
        break
    else:
        raise SecurityViolation("Too many redirects")

    content_type = response.headers.get("content-type", "")
    if response.status_code >= 400:
        raise SecurityViolation(f"Fetch failed with status {response.status_code}")
    if content_type and not (content_type.startswith("text/") or "json" in content_type or "xml" in content_type or "html" in content_type):
        raise SecurityViolation(f"Unsupported content type: {content_type}")

    body = response.content[: max_bytes + 1]
    if len(body) > max_bytes:
        body = body[:max_bytes]
    charset = response.charset or "utf-8"
    return body.decode(charset, errors="replace"), str(response.url)

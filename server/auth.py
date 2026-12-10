"""Bearer token and query-parameter authentication dependency for HBTrans."""

from __future__ import annotations

import hmac
from typing import Callable

from fastapi import Header, HTTPException, Query, status


def _extract_bearer_token(authorization: str | None) -> str | None:
    if not authorization:
        return None
    parts = authorization.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    return parts[1].strip()


def make_auth_dependency(expected_token: str) -> Callable[..., None]:
    """Create a FastAPI dependency enforcing HBTRANS_API_TOKEN when configured."""
    token_required = expected_token.strip()

    def _require_auth(
        authorization: str | None = Header(default=None),
        token: str | None = Query(default=None),
    ) -> None:
        if not token_required:
            return
        candidate = _extract_bearer_token(authorization)
        if not candidate and token:
            candidate = token.strip()
        if not candidate or not hmac.compare_digest(candidate, token_required):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Unauthorized",
                headers={"WWW-Authenticate": "Bearer"},
            )

    return _require_auth

"""Firebase Admin ID-token verification for AuraSonic.

The service-account JSON is read only on the server from
FIREBASE_SERVICE_ACCOUNT_JSON. Never expose it to Vite/client code.
"""
from __future__ import annotations

import json
import os
from functools import lru_cache
from typing import Any

import firebase_admin
from firebase_admin import auth, credentials


@lru_cache(maxsize=1)
def _firebase_app():
    project_id = os.environ.get("FIREBASE_PROJECT_ID", "aurasonicsudio").strip()
    raw = os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON", "").strip()
    if not raw:
        raise RuntimeError("FIREBASE_SERVICE_ACCOUNT_JSON is not configured")
    try:
        service_account = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError("FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON") from exc
    if service_account.get("project_id") != project_id:
        raise RuntimeError("Firebase service account project_id does not match FIREBASE_PROJECT_ID")
    try:
        app = firebase_admin.get_app()
    except ValueError:
        app = firebase_admin.initialize_app(
            credentials.Certificate(service_account),
            {"projectId": project_id},
        )
    return app


def verify_firebase_id_token(id_token: str) -> dict[str, Any]:
    """Verify signature, issuer, audience and revocation status with Firebase Admin."""
    if not id_token or len(id_token) > 16_384:
        raise ValueError("Invalid Firebase ID token")
    return auth.verify_id_token(id_token, app=_firebase_app(), check_revoked=True)

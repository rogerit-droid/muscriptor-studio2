"""Persistent per-user daily free generation quota backed by Firebase Firestore.

This is deliberately not stored in Vercel process memory or ephemeral SQLite.
"""
from __future__ import annotations

import hashlib
import os
from datetime import datetime, timezone
from typing import Any

from firebase_admin import firestore

from backend.firebase_auth import _firebase_app


class FreeQuotaExceeded(RuntimeError):
    def __init__(self, used: int, limit: int):
        self.used = used
        self.limit = limit
        super().__init__(f"Bạn đã dùng hết {limit} lượt tạo nhạc miễn phí hôm nay.")


def _quota_context(user_id: str, day_override: str | None = None) -> tuple[Any, Any, int, str]:
    limit = max(1, int(os.environ.get("AURASONIC_FREE_DAILY_GENERATIONS", "2")))
    day = day_override or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    user_hash = hashlib.sha256(user_id.encode("utf-8")).hexdigest()
    app = _firebase_app()
    client = firestore.client(app=app)
    ref = client.collection("aurasonic_music_daily_quota").document(f"{day}_{user_hash}")
    return client, ref, limit, day


def reserve_free_generation(user_id: str) -> dict[str, Any]:
    client, ref, limit, day = _quota_context(user_id)
    transaction = client.transaction()

    @firestore.transactional
    def _reserve(tx):
        snapshot = ref.get(transaction=tx)
        used = int(snapshot.get("used") or 0) if snapshot.exists else 0
        if used >= limit:
            raise FreeQuotaExceeded(used, limit)
        next_used = used + 1
        tx.set(
            ref,
            {
                "user_hash": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                "day_utc": day,
                "used": next_used,
                "daily_limit": limit,
                "updated_at": firestore.SERVER_TIMESTAMP,
            },
            merge=True,
        )
        return next_used

    used = int(_reserve(transaction))
    return {"used": used, "limit": limit, "remaining": max(0, limit - used), "day_utc": day}


def release_free_generation(user_id: str, day_utc: str | None = None) -> None:
    client, ref, limit, day = _quota_context(user_id, day_utc)
    transaction = client.transaction()

    @firestore.transactional
    def _release(tx):
        snapshot = ref.get(transaction=tx)
        if not snapshot.exists:
            return
        used = max(0, int(snapshot.get("used") or 0) - 1)
        tx.set(
            ref,
            {
                "user_hash": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                "day_utc": day,
                "used": used,
                "daily_limit": limit,
                "updated_at": firestore.SERVER_TIMESTAMP,
            },
            merge=True,
        )

    _release(transaction)

"""Firestore-backed job metadata for asynchronous ACE-Step generation."""
from __future__ import annotations

import uuid
from typing import Any

from firebase_admin import firestore

from backend.firebase_auth import _firebase_app


def _jobs_collection():
    return firestore.client(app=_firebase_app()).collection("aurasonic_music_jobs")


def create_music_job(user_id: str, provider_task: dict[str, Any], metadata: dict[str, Any], quota: dict[str, Any]) -> str:
    job_id = str(uuid.uuid4())
    _jobs_collection().document(job_id).set({
        "user_id": user_id,
        "provider_task_id": provider_task["task_id"],
        "provider_native_api": bool(provider_task["native_api"]),
        "metadata": metadata,
        "quota": quota,
        "status": "queued",
        "created_at": firestore.SERVER_TIMESTAMP,
        "updated_at": firestore.SERVER_TIMESTAMP,
    })
    return job_id


def get_music_job(user_id: str, job_id: str) -> dict[str, Any] | None:
    snapshot = _jobs_collection().document(job_id).get()
    if not snapshot.exists:
        return None
    data = snapshot.to_dict() or {}
    if data.get("user_id") != user_id:
        return None
    data["job_id"] = job_id
    return data


def update_music_job(job_id: str, updates: dict[str, Any]) -> None:
    safe = dict(updates)
    safe["updated_at"] = firestore.SERVER_TIMESTAMP
    _jobs_collection().document(job_id).set(safe, merge=True)

def claim_music_job_finalization(job_id: str) -> bool:
    """Atomically ensure only one poller finalizes a completed provider task."""
    client = firestore.client(app=_firebase_app())
    ref = client.collection("aurasonic_music_jobs").document(job_id)
    transaction = client.transaction()

    @firestore.transactional
    def _claim(tx):
        snapshot = ref.get(transaction=tx)
        if not snapshot.exists:
            return False
        status = (snapshot.to_dict() or {}).get("status")
        if status in ("completed", "finalizing", "failed"):
            return False
        tx.update(ref, {"status": "finalizing", "updated_at": firestore.SERVER_TIMESTAMP})
        return True

    return bool(_claim(transaction))

"""ACE-Step 1.5 REST adapter with submit/poll support for serverless deployments."""
from __future__ import annotations

import asyncio
import json
import os
from typing import Any
from urllib.parse import urljoin

import httpx

from backend.music_engine.audio_dsp import SAMPLE_RATE, decode_audio_bytes, encode_wav_bytes


class AceStepError(RuntimeError):
    pass


def _unwrap(payload: dict[str, Any]) -> Any:
    if payload.get("error"):
        raise AceStepError(str(payload["error"]))
    return payload.get("data", payload)


def _parse_result(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise AceStepError("ACE-Step trả kết quả không đúng định dạng.") from exc
    if isinstance(raw, list):
        if not raw:
            raise AceStepError("ACE-Step hoàn tất nhưng không trả tệp âm thanh.")
        raw = raw[0]
    if not isinstance(raw, dict):
        raise AceStepError("ACE-Step trả kết quả không hợp lệ.")
    return raw


def _base_url() -> str:
    value = os.environ.get("ACESTEP_API_URL", "").strip()
    if not value:
        raise AceStepError("Chưa cấu hình ACESTEP_API_URL cho ACE-Step 1.5.")
    return value.rstrip("/") + "/"


def _headers() -> dict[str, str]:
    key = os.environ.get("ACESTEP_API_KEY") or os.environ.get("HF_TOKEN") or ""
    return {"Authorization": f"Bearer {key}"} if key else {}


async def submit_ace_step_task(
    *,
    prompt: str,
    lyrics: str,
    instrumental: bool,
    vocal_gender: str,
    vocal_language: str,
    duration_s: int,
) -> dict[str, Any]:
    base_url = _base_url()
    headers = _headers()
    voice_hint = "female lead singer" if vocal_gender == "female" else "male lead singer"
    caption = prompt.strip()
    if not instrumental:
        caption = f"{caption}. Real sung lead vocal, {voice_hint}, expressive melodic singing; do not speak or narrate."
    sample_mode = bool(not instrumental and not lyrics.strip())
    payload = {
        "prompt": caption,
        "caption": caption,
        "lyrics": "[Instrumental]" if instrumental else lyrics,
        "sample_mode": sample_mode,
        "sample_query": caption if sample_mode else "",
        "task_type": "text2music",
        "audio_duration": max(10, min(600, int(duration_s))),
        "audio_format": "wav",
        "vocal_language": (vocal_language or "unknown").split("-")[0].lower(),
        "thinking": True,
        "use_format": False,
        "batch_size": 1,
        "inference_steps": 8,
        "model": os.environ.get("ACESTEP_MODEL", "acestep-v15-turbo"),
    }
    timeout = httpx.Timeout(connect=20.0, read=35.0, write=30.0, pool=20.0)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
        submit = await client.post(urljoin(base_url, "release_task"), headers=headers, json=payload)
        native_api = False
        if submit.status_code in (404, 405):
            hosted_payload = {
                "caption": caption,
                "lyrics": "[Instrumental]" if instrumental else lyrics,
                "sample_mode": sample_mode,
                "sample_query": caption if sample_mode else "",
                "thinking": True,
                "vocal_language": payload["vocal_language"],
                "audio_format": "wav",
                "audio_duration": payload["audio_duration"],
                "model": payload["model"],
                "batch_size": 1,
            }
            submit = await client.post(
                urljoin(base_url, "v1/music/generate"),
                headers=headers,
                json=hosted_payload,
            )
            native_api = True
        submit.raise_for_status()
        submitted = _unwrap(submit.json())
        task_id = submitted.get("task_id") or submitted.get("job_id") or submitted.get("taskId")
        if not task_id:
            raise AceStepError("ACE-Step không trả task_id/job_id; kiểm tra ACESTEP_API_URL có phải API server không.")
        return {"task_id": str(task_id), "native_api": native_api}


async def poll_ace_step_task(task_id: str, native_api: bool) -> dict[str, Any]:
    base_url = _base_url()
    headers = _headers()
    timeout = httpx.Timeout(connect=15.0, read=30.0, write=20.0, pool=15.0)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
        if native_api:
            response = await client.get(urljoin(base_url, f"v1/jobs/{task_id}"), headers=headers)
            response.raise_for_status()
            row = _unwrap(response.json())
        else:
            response = await client.post(
                urljoin(base_url, "query_result"),
                headers=headers,
                json={"task_id_list": [task_id]},
            )
            response.raise_for_status()
            data = _unwrap(response.json())
            rows = data if isinstance(data, list) else data.get("results", data.get("data", []))
            if not rows:
                return {"status": "queued", "queue_position": None, "eta_seconds": None}
            row = rows[0]

        status = row.get("status", 0)
        if status in (2, "2", "failed", "error"):
            return {"status": "failed", "error": str(row.get("error") or "ACE-Step generation failed.")}
        if status not in (1, "1", "succeeded", "completed", "success"):
            return {
                "status": "running" if status in ("running", "processing") else "queued",
                "queue_position": row.get("queue_position"),
                "eta_seconds": row.get("eta_seconds"),
            }

        completed = _parse_result(row.get("result", row))
        audio_paths = completed.get("audio_paths") or []
        audio_path = completed.get("file") or completed.get("audio_path") or completed.get("first_audio_path") or (audio_paths[0] if audio_paths else None)
        if not audio_path:
            raise AceStepError("ACE-Step báo hoàn tất nhưng không có đường dẫn audio.")
        audio_url = audio_path if str(audio_path).startswith("http") else urljoin(base_url, str(audio_path).lstrip("/"))
        audio_resp = await client.get(audio_url, headers=headers)
        audio_resp.raise_for_status()
        audio_pcm, _ = decode_audio_bytes(audio_resp.content, target_sr=SAMPLE_RATE, mono=False)
        wav_bytes = encode_wav_bytes(audio_pcm, SAMPLE_RATE)
        metas = completed.get("metas") or {}
        return {
            "status": "succeeded",
            "audio_bytes": wav_bytes,
            "bpm": int(metas.get("bpm") or 110),
            "musical_key": str(metas.get("keyscale") or "C Major").split()[0],
            "duration_s": float(metas.get("duration") or 32),
            "lyrics": str(completed.get("lyrics") or ""),
            "generation_info": completed.get("generation_info", ""),
        }


async def generate_ace_step_song(
    *,
    prompt: str,
    lyrics: str,
    instrumental: bool,
    vocal_gender: str,
    vocal_language: str,
    duration_s: int,
    title: str,
) -> dict[str, Any]:
    """Compatibility wrapper for non-serverless callers; web routes should submit and poll separately."""
    submitted = await submit_ace_step_task(
        prompt=prompt,
        lyrics=lyrics,
        instrumental=instrumental,
        vocal_gender=vocal_gender,
        vocal_language=vocal_language,
        duration_s=duration_s,
    )
    for _ in range(90):
        await asyncio.sleep(2)
        result = await poll_ace_step_task(submitted["task_id"], submitted["native_api"])
        if result["status"] == "failed":
            raise AceStepError(result.get("error", "ACE-Step generation failed."))
        if result["status"] == "succeeded":
            return {**result, "task_id": submitted["task_id"]}
    raise AceStepError("ACE-Step vẫn đang xử lý sau 180 giây. Vui lòng kiểm tra lại hàng đợi.")

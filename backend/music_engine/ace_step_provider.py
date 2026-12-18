"""ACE-Step 1.5 native REST adapter.

The upstream ACE-Step server owns the generation queue. This adapter submits a task,
polls its task_id, and downloads the real generated audio. It never substitutes TTS
or synthesized formants for a missing vocal track.
"""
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
        except json.JSONDecodeError:
            raise AceStepError("ACE-Step trả kết quả không đúng định dạng.")
    if isinstance(raw, list):
        if not raw:
            raise AceStepError("ACE-Step hoàn tất nhưng không trả tệp âm thanh.")
        raw = raw[0]
    if not isinstance(raw, dict):
        raise AceStepError("ACE-Step trả kết quả không hợp lệ.")
    return raw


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
    base_url = os.environ.get("ACESTEP_API_URL", "").strip().rstrip("/") + "/"
    if not base_url.strip("/"):
        raise AceStepError("Chưa cấu hình ACESTEP_API_URL. Không thể tạo ca khúc có vocal AI.")
    api_key = os.environ.get("ACESTEP_API_KEY") or os.environ.get("HF_TOKEN") or ""
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    voice_hint = "female lead singer" if vocal_gender == "female" else "male lead singer"
    caption = prompt.strip()
    if not instrumental:
        caption = f"{caption}. Real sung lead vocal, {voice_hint}, expressive melodic singing; do not speak or narrate."
    payload = {
        "prompt": caption,
        "lyrics": "[Instrumental]" if instrumental else lyrics,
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
        try:
            submit = await client.post(urljoin(base_url, "release_task"), headers=headers, json=payload)
            submit.raise_for_status()
            submitted = _unwrap(submit.json())
            task_id = submitted.get("task_id") or submitted.get("taskId")
            if not task_id:
                raise AceStepError("ACE-Step không trả task_id; kiểm tra ACESTEP_API_URL có phải Native REST API không.")
            completed: dict[str, Any] | None = None
            # ACE-Step maintains the actual shared queue; poll without creating a local
            # in-memory queue that would be lost between Vercel serverless invocations.
            for _ in range(90):
                await asyncio.sleep(2)
                poll = await client.post(
                    urljoin(base_url, "query_result"),
                    headers=headers,
                    json={"task_id_list": [task_id]},
                )
                poll.raise_for_status()
                data = _unwrap(poll.json())
                rows = data if isinstance(data, list) else data.get("results", data.get("data", []))
                if not rows:
                    continue
                row = rows[0]
                status = int(row.get("status", 0))
                if status == 2:
                    raise AceStepError(str(row.get("error") or "ACE-Step generation failed."))
                if status == 1:
                    completed = _parse_result(row.get("result"))
                    break
            if completed is None:
                raise AceStepError("ACE-Step vẫn đang xử lý sau 180 giây. Vui lòng thử lại sau; không tạo âm thanh giả.")
            audio_path = completed.get("file") or completed.get("audio_path")
            if not audio_path:
                raise AceStepError("ACE-Step báo hoàn tất nhưng không có đường dẫn audio.")
            audio_url = audio_path if audio_path.startswith("http") else urljoin(base_url, audio_path.lstrip("/"))
            audio_resp = await client.get(audio_url, headers=headers)
            audio_resp.raise_for_status()
            audio_pcm, _ = decode_audio_bytes(audio_resp.content, target_sr=SAMPLE_RATE, mono=False)
            wav_bytes = encode_wav_bytes(audio_pcm, SAMPLE_RATE)
            metas = completed.get("metas") or {}
            return {
                "audio_bytes": wav_bytes,
                "bpm": int(metas.get("bpm") or 110),
                "musical_key": str(metas.get("keyscale") or "C Major").split()[0],
                "duration_s": float(metas.get("duration") or duration_s),
                "generation_info": completed.get("generation_info", ""),
                "task_id": task_id,
            }
        except httpx.HTTPStatusError as exc:
            body = exc.response.text[:500]
            raise AceStepError(f"ACE-Step API trả HTTP {exc.response.status_code}: {body}") from exc
        except httpx.RequestError as exc:
            raise AceStepError(f"Không kết nối được ACE-Step API: {exc}") from exc

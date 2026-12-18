"""Suno.com-inspired AI Song Studio: Lyrics Generator, Vocal Synthesis, Cover Art, Extend, Cover/Remix & API.box Cloud Proxy."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import re
import tempfile
import wave
from typing import Any

import httpx
import numpy as np

from backend.music_engine.ai_assistant import generate_ai_composition
from backend.music_engine.ace_step_provider import AceStepError, generate_ace_step_song
from backend.music_engine.audio_dsp import (
    SAMPLE_RATE,
    apply_mastering_chain,
    decode_audio_bytes,
    encode_wav_bytes,
    synthesize_notes_to_stereo,
)


def _generate_cover_svg(title: str, style: str, seed_text: str) -> str:
    """Create a rich, unique geometric album cover SVG for every generated song."""
    h = hashlib.sha256((seed_text + title + style).encode("utf-8")).hexdigest()
    palettes = [
        ("#ff5b7a", "#ff8a5c", "#18122b"),
        ("#4ad295", "#38bdf8", "#0b192c"),
        ("#c084fc", "#f472b6", "#1a1026"),
        ("#f5b942", "#fb7185", "#1c1317"),
        ("#2dd4bf", "#60a5fa", "#0d1b2a"),
    ]
    c1, c2, bg = palettes[int(h[:2], 16) % len(palettes)]
    cx1 = 45 + (int(h[2:4], 16) % 70)
    cy1 = 45 + (int(h[4:6], 16) % 70)
    cx2 = 120 + (int(h[6:8], 16) % 70)
    cy2 = 120 + (int(h[8:10], 16) % 70)
    safe_title = (title[:22] + "…") if len(title) > 22 else title
    safe_title = safe_title.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    safe_style = (style[:30]).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">'
        f'<defs><linearGradient id="g{h[:6]}" x1="0" y1="0" x2="1" y2="1">'
        f'<stop offset="0%" stop-color="{c1}"/><stop offset="100%" stop-color="{c2}"/>'
        f"</linearGradient></defs>"
        f'<rect width="240" height="240" rx="20" fill="{bg}"/>'
        f'<circle cx="{cx1}" cy="{cy1}" r="74" fill="url(#g{h[:6]})" opacity="0.55"/>'
        f'<circle cx="{cx2}" cy="{cy2}" r="54" fill="{c2}" opacity="0.35"/>'
        f'<path d="M24 165 Q 80 120, 125 162 T 216 148" stroke="white" stroke-width="2.5" fill="none" opacity="0.7"/>'
        f'<text x="20" y="202" fill="#ffffff" font-family="sans-serif" font-size="15" font-weight="700">{safe_title}</text>'
        f'<text x="20" y="220" fill="#d5d7e2" font-family="monospace" font-size="9" opacity="0.85">{safe_style}</text>'
        f"</svg>"
    )


async def generate_lyrics(
    topic: str,
    style: str = "V-Pop Ballad",
    language: str = "vi",
    gemini_api_key: str | None = None,
) -> dict[str, Any]:
    """Generate structured song lyrics with Suno meta-tags ([Intro], [Verse], [Chorus], [Bridge], [Outro])."""
    key = gemini_api_key or os.environ.get("GEMINI_API_KEY")
    if key:
        lang_name = {
            "vi": "Vietnamese",
            "en": "English",
            "ja": "Japanese",
            "ko": "Korean",
            "zh": "Mandarin Chinese",
        }.get(language, "Vietnamese")
        prompt = (
            f"Write creative, singable song lyrics in {lang_name} "
            f"about: '{topic}'. Musical style: {style}. "
            "Use Suno meta-tags: [Intro], [Verse 1], [Pre-Chorus], [Chorus], [Verse 2], [Bridge], [Outro]. "
            'Return JSON: {"title": str, "lyrics": str}'
        )
        url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={key}"
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.post(
                    url,
                    json={
                        "contents": [{"parts": [{"text": prompt}]}],
                        "generationConfig": {"temperature": 0.85, "responseMimeType": "application/json"},
                    },
                )
                if resp.status_code == 200:
                    txt = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
                    parsed = json.loads(txt)
                    if parsed.get("lyrics"):
                        return {
                            "title": parsed.get("title") or topic[:36],
                            "lyrics": parsed["lyrics"],
                            "used_llm": True,
                        }
        except Exception:
            pass

    clean_topic = (topic or "Giấc mơ đêm nay").strip()
    if language == "en":
        lyrics = (
            f"[Intro]\n(Soft {style} ambience)\n\n"
            f"[Verse 1]\nUnderneath the city lights we chase {clean_topic}\n"
            f"Every heartbeat echoes through the quiet night\n"
            f"Melodies are rising from the silver haze\n"
            f"Holding onto memories that never fade\n\n"
            f"[Chorus]\nOh, sing it loud, let the rhythm carry us home\n"
            f"Through the storm and fire, we are never alone\n"
            f"{clean_topic.title()}, burning bright inside the sound\n"
            f"Spinning till the morning turns the sky around\n\n"
            f"[Bridge]\nPause the clock and breathe the air\n"
            f"Every note becomes a prayer\n\n"
            f"[Outro]\n(Fade out on warm chords)"
        )
    elif language == "ja":
        lyrics = (
            f"[Intro]\n(優しい{style}のイントロ)\n\n"
            f"[Verse 1]\n夜の街の灯りの中で {clean_topic} を想う\n"
            f"静かな鼓動がリズムに合わせて響き渡る\n"
            f"銀色の風に乗せてメロディが空へ舞い上がる\n\n"
            f"[Chorus]\nさあ歌おう 音楽が僕らを未来へ運ぶ\n"
            f"どんな嵐の中でも 旋律は消えない\n"
            f"{clean_topic} 輝け 光の波に乗って\n\n"
            f"[Bridge]\n少し立ち止まって 深呼吸をしよう\n"
            f"すべての音が夢をつなぐ\n\n"
            f"[Outro]\n(温かい和音でフェードアウト)"
        )
    elif language == "ko":
        lyrics = (
            f"[Intro]\n(부드러운 {style} 인트로)\n\n"
            f"[Verse 1]\n밤거리 불빛 아래 {clean_topic}을 떠올려\n"
            f"조용한 심장 소리가 리듬을 따라 울려 퍼져\n"
            f"은빛 바람에 실려 멜로디가 하늘로 날아가\n\n"
            f"[Chorus]\n자, 노래해 이 선율이 우리를 데려갈 거야\n"
            f"폭풍 속에서도 음악은 멈추지 않아\n"
            f"{clean_topic}, 찬란하게 빛나는 파도처럼\n\n"
            f"[Bridge]\n잠시 멈춰 숨을 고르고 내 안의 소리를 들어봐\n\n"
            f"[Outro]\n(따뜻한 코드로 페이드 아웃)"
        )
    elif language == "zh":
        lyrics = (
            f"[Intro]\n(温柔的{style}前奏)\n\n"
            f"[Verse 1]\n在夜色闪烁的灯火里 想起{clean_topic}\n"
            f"安静的心跳随着节拍轻轻共鸣\n"
            f"微风带着旋律飘过记忆的街角\n\n"
            f"[Chorus]\n放声歌唱吧 让音乐带我们去远方\n"
            f"哪怕风雨交加 旋律依然闪亮\n"
            f"{clean_topic} 在每个音符里绽放光芒\n\n"
            f"[Bridge]\n放慢脚步 聆听心底最真实的声音\n\n"
            f"[Outro]\n(在温暖的和弦中渐弱)"
        )
    else:
        lyrics = (
            f"[Intro]\n(Giai điệu {style} mở đầu êm dịu)\n\n"
            f"[Verse 1]\nGiữa phố đêm lung linh ánh đèn, nhớ về {clean_topic}\n"
            f"Từng nhịp tim vang lên khẽ khàng giữa khoảng trời riêng\n"
            f"Gió mang theo câu ca dịu êm qua bao con đường\n"
            f"Lưu giữ mãi thanh âm ngọt ngào chẳng thể phai mờ\n\n"
            f"[Chorus]\nHãy hát lên đi, để giai điệu đưa ta bay xa\n"
            f"Dẫu ngoài kia giông tố, âm nhạc vẫn luôn chan hòa\n"
            f"{clean_topic.capitalize()}, rực sáng lên trong từng nốt ngân\n"
            f"Chạm vào bình minh mới xua tan hết bao ngại ngần\n\n"
            f"[Bridge]\nChậm lại một nhịp để nghe con tim lên tiếng\n"
            f"Hòa âm ngân vang kết nối những giấc mơ\n\n"
            f"[Outro]\n(Nhạc nhỏ dần trên hợp âm cuối)"
        )
    return {
        "title": clean_topic[:40].title(),
        "lyrics": lyrics,
        "used_llm": False,
    }


def _strip_meta_tags(lyrics: str) -> list[tuple[str, str]]:
    """Split lyrics into `(section_tag, singable_text)` segments."""
    sections: list[tuple[str, str]] = []
    cur_tag = "Verse"
    buf: list[str] = []
    for raw_line in lyrics.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = re.match(r"^\[([^\]]+)\]$", line)
        if m:
            if buf:
                sections.append((cur_tag, " ".join(buf)))
                buf = []
            cur_tag = m.group(1)
        elif line.startswith("(") and line.endswith(")"):
            continue
        else:
            buf.append(line)
    if buf:
        sections.append((cur_tag, " ".join(buf)))
    return sections


async def _synthesize_vocal_pcm(
    lyrics: str,
    vocal_gender: str,
    target_duration_s: float,
    sr: int = SAMPLE_RATE,
) -> tuple[np.ndarray, list[dict[str, Any]]]:
    """Generate a vocal track + timestamped lyric lines via Edge-TTS or formant fallback."""
    sections = _strip_meta_tags(lyrics)
    if not sections:
        return np.zeros((int(target_duration_s * sr), 2), dtype=np.float32), []

    timestamps: list[dict[str, Any]] = []
    full_text = ". ".join(txt for _, txt in sections)
    has_vi = bool(re.search(r"[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]", full_text.lower()))
    has_ja = bool(re.search(r"[\u3040-\u30ff]", full_text))
    has_ko = bool(re.search(r"[\uac00-\ud7af]", full_text))
    has_zh = bool(re.search(r"[\u4e00-\u9fff]", full_text)) and not has_ja

    if has_vi:
        voice = "vi-VN-NamMinhNeural" if vocal_gender == "male" else "vi-VN-HoaiMyNeural"
    elif has_ja:
        voice = "ja-JP-KeitaNeural" if vocal_gender == "male" else "ja-JP-NanamiNeural"
    elif has_ko:
        voice = "ko-KR-InJoonNeural" if vocal_gender == "male" else "ko-KR-SunHiNeural"
    elif has_zh:
        voice = "zh-CN-YunxiNeural" if vocal_gender == "male" else "zh-CN-XiaoxiaoNeural"
    else:
        voice = "en-US-GuyNeural" if vocal_gender == "male" else "en-US-JennyNeural"

    vocal_mono: np.ndarray | None = None
    try:
        import edge_tts

        communicate = edge_tts.Communicate(full_text[:900], voice, rate="-6%", pitch="+2Hz")
        mp3_bytes = bytearray()
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                mp3_bytes.extend(chunk["data"])
        if len(mp3_bytes) > 512:
            decoded, _ = decode_audio_bytes(bytes(mp3_bytes), target_sr=sr, mono=True)
            vocal_mono = decoded
    except Exception:
        vocal_mono = None

    total_n = max(sr, int(target_duration_s * sr))
    out = np.zeros((total_n, 2), dtype=np.float32)

    if vocal_mono is not None and len(vocal_mono) > 0:
        # Leave 2s intro, place vocal nicely within song bounds
        start_idx = min(total_n - 1, int(2.0 * sr))
        usable = min(len(vocal_mono), total_n - start_idx)
        seg = vocal_mono[:usable] * 0.85
        # Add subtle stereo chorus/echo feel to vocal
        delay = int(0.022 * sr)
        out[start_idx : start_idx + usable, 0] += seg
        if start_idx + delay + usable <= total_n:
            out[start_idx + delay : start_idx + delay + usable, 1] += seg * 0.9
        else:
            out[start_idx : start_idx + usable, 1] += seg

        # Build aligned lyric timestamps
        span = max(4.0, (usable / sr))
        per_sec = span / max(1, len(sections))
        for idx, (tag, text) in enumerate(sections):
            t0 = round(2.0 + idx * per_sec, 2)
            t1 = round(min(target_duration_s, t0 + per_sec), 2)
            timestamps.append({"section": tag, "text": text, "start": t0, "end": t1})
    else:
        # Pure DSP Formant Choir Fallback (works 100% offline/serverless)
        span = max(4.0, target_duration_s - 3.0)
        per_sec = span / max(1, len(sections))
        base_f = 220.0 if vocal_gender == "male" else 340.0
        for idx, (tag, text) in enumerate(sections):
            t0 = 2.0 + idx * per_sec
            t1 = min(target_duration_s - 0.5, t0 + per_sec * 0.88)
            timestamps.append({"section": tag, "text": text, "start": round(t0, 2), "end": round(t1, 2)})
            s_i = int(t0 * sr)
            e_i = min(total_n, int(t1 * sr))
            if e_i > s_i:
                tt = np.arange(e_i - s_i, dtype=np.float32) / sr
                f_curve = base_f * (1.0 + 0.08 * np.sin(2.0 * np.pi * 0.5 * tt) + 0.005 * np.sin(2.0 * np.pi * 5.3 * tt))
                ph = 2.0 * np.pi * np.cumsum(f_curve) / sr
                vowel = (0.55 * np.sin(ph) + 0.28 * np.sin(2 * ph) + 0.14 * np.sin(3 * ph)) * 0.16
                env = np.sin(np.pi * tt / max(0.1, tt[-1])) ** 0.5
                out[s_i:e_i, 0] += vowel * env
                out[s_i:e_i, 1] += vowel * env

    return out, timestamps


async def _try_apibox_upstream(
    *,
    api_box_key: str | None,
    base_url: str,
    endpoint: str,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    """Optionally proxy a request to API.box Cloud if the user provided an API_BOX_KEY."""
    if not api_box_key:
        return None
    url = f"{base_url.rstrip('/')}/{endpoint.lstrip('/')}"
    try:
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(
                url,
                headers={"Authorization": f"Bearer {api_box_key}", "Content-Type": "application/json"},
                json=payload,
            )
            if resp.status_code < 400:
                return {"upstream": "api.box", "status_code": resp.status_code, "data": resp.json()}
    except Exception:
        return None
    return None


async def generate_suno_song(
    *,
    prompt: str,
    title: str = "",
    style: str = "",
    lyrics: str = "",
    custom_mode: bool = False,
    instrumental: bool = False,
    vocal_gender: str = "female",
    vocal_language: str = "vi",
    model_version: str = "ace-step-1.5",
    duration_s: int = 32,
    weirdness: float = 0.35,
    style_influence: float = 0.75,
    gemini_api_key: str | None = None,
    api_box_key: str | None = None,
    api_box_url: str = "https://api.box/v1",
) -> dict[str, Any]:
    """Generate a full Suno-style song: lyrics + instrumental MIDI + vocal mix + WAV + cover art."""
    # Do not silently call paid third-party music APIs. ACE-Step is the configured open model.
    cloud_res = None

    style_prompt = f"{style} {prompt}".strip()
    if not custom_mode or not lyrics.strip():
        if not instrumental:
            lyr_res = await generate_lyrics(
                prompt or style or "Đêm nhạc cảm xúc",
                style=style or "Modern Pop",
                gemini_api_key=gemini_api_key,
            )
            resolved_lyrics = lyrics.strip() or lyr_res["lyrics"]
            resolved_title = title.strip() or lyr_res["title"]
        else:
            resolved_lyrics = ""
            resolved_title = title.strip() or (prompt[:36].title() or "Instrumental Track")
    else:
        resolved_lyrics = lyrics.strip()
        resolved_title = title.strip() or "Custom Song"

    # Route real song generation to ACE-Step 1.5. Never fake a singer with TTS/formants.
    ace_step_url = os.environ.get("ACESTEP_API_URL", "").strip()
    if not instrumental and not ace_step_url:
        raise AceStepError(
            "Chưa cấu hình ACESTEP_API_URL cho ACE-Step 1.5. "
            "Tính năng ca sĩ AI tạm dừng thay vì phát âm thanh đọc lời giả lập."
        )
    if ace_step_url:
        ace = await generate_ace_step_song(
            prompt=style_prompt,
            lyrics=resolved_lyrics,
            instrumental=instrumental,
            vocal_gender=vocal_gender,
            vocal_language=vocal_language,
            duration_s=duration_s,
            title=resolved_title,
        )
        audio_b64 = base64.b64encode(ace["audio_bytes"]).decode("ascii")
        meta_style = style or "ACE-Step 1.5 AI Music"
        return {
            "title": resolved_title,
            "style": meta_style,
            "lyrics": "" if instrumental else resolved_lyrics,
            "vocal_gender": "instrumental" if instrumental else vocal_gender,
            "model_version": "ACE-Step 1.5",
            "bpm": ace["bpm"],
            "beats_per_bar": 4,
            "musical_key": ace["musical_key"],
            "scale_type": "major",
            "duration_s": round(ace["duration_s"], 2),
            "instruments": [],
            "notes": [],
            "timestamps": [],
            "audio_b64": audio_b64,
            "cover_svg": _generate_cover_svg(resolved_title, meta_style, prompt),
            "cloud_proxy": {"provider": "ACE-Step 1.5", "task_id": ace["task_id"]},
            "settings": {"weirdness": weirdness, "style_influence": style_influence},
        }

    # Map duration_s cleanly to bars based on inferred BPM
    approx_bars = max(8, min(48, round(duration_s / 2.0)))
    comp = await generate_ai_composition(
        prompt=style_prompt,
        bars=approx_bars,
        complexity="rich" if weirdness > 0.55 else "standard",
        use_llm=bool(gemini_api_key),
        gemini_api_key=gemini_api_key,
    )
    notes = comp["notes"]
    actual_dur = max(8.0, float(comp["duration_s"]))

    # Synthesize instrumental bed
    inst_stereo = synthesize_notes_to_stereo(notes, sr=SAMPLE_RATE)
    timestamps: list[dict[str, Any]] = []

    if not instrumental and resolved_lyrics:
        vocal_stereo, timestamps = await _synthesize_vocal_pcm(
            resolved_lyrics,
            vocal_gender=vocal_gender,
            target_duration_s=len(inst_stereo) / SAMPLE_RATE,
            sr=SAMPLE_RATE,
        )
        n_min = min(len(inst_stereo), len(vocal_stereo))
        # Duck instrumental slightly under vocal
        blended = inst_stereo[:n_min] * 0.72 + vocal_stereo[:n_min] * 1.05
    else:
        blended = inst_stereo

    mastered = apply_mastering_chain(
        blended,
        sr=SAMPLE_RATE,
        effects={"reverb_mix": 0.16, "compression": 0.3, "normalize": True, "fade_out_s": 0.4},
    )
    wav_bytes = encode_wav_bytes(mastered, SAMPLE_RATE)
    cover_svg = _generate_cover_svg(resolved_title, style or comp["genre"], prompt)

    return {
        "title": resolved_title,
        "style": style or f"{comp['genre'].upper()}, {comp['bpm']} BPM, {comp['musical_key']} {comp['scale_type']}",
        "lyrics": resolved_lyrics,
        "vocal_gender": "instrumental" if instrumental else vocal_gender,
        "model_version": model_version,
        "bpm": comp["bpm"],
        "beats_per_bar": comp["beats_per_bar"],
        "musical_key": comp["musical_key"],
        "scale_type": comp["scale_type"],
        "duration_s": round(actual_dur, 2),
        "instruments": comp["instruments"],
        "notes": notes,
        "timestamps": timestamps,
        "audio_b64": base64.b64encode(wav_bytes).decode("ascii"),
        "cover_svg": cover_svg,
        "cloud_proxy": cloud_res,
        "settings": {
            "weirdness": weirdness,
            "style_influence": style_influence,
        },
    }

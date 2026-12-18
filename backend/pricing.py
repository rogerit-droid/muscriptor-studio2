"""Subscription plans, token top-up packs, and workload-based token pricing."""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class SubscriptionPlan:
    id: str
    name: str
    tagline: str
    price_vnd: int
    monthly_tokens: int
    max_audio_seconds: int
    max_projects: int
    allowed_models: tuple[str, ...]
    allowed_formats: tuple[str, ...]
    features: tuple[str, ...]
    badge_color: str


SUBSCRIPTION_PLANS: dict[str, SubscriptionPlan] = {
    "free": SubscriptionPlan(
        id="free",
        name="Starter Free",
        tagline="Khởi đầu sáng tác & chuyển âm thanh cơ bản",
        price_vnd=0,
        monthly_tokens=500,
        max_audio_seconds=120,
        max_projects=8,
        allowed_models=("small", "medium"),
        allowed_formats=("midi", "wav", "mp3", "json", "jsonl", "musicxml"),
        features=(
            "500 Token khởi tạo / tháng",
            "Tối đa 2 phút audio mỗi lần xử lý",
            "Piano Roll Editor + Nhạc cụ ảo + Drum Pad",
            "Tạo nhạc AI cơ bản (tối đa 16 ô nhịp)",
            "Xuất MIDI, WAV, MP3, JSON, MusicXML",
        ),
        badge_color="#8e92a4",
    ),
    "creator": SubscriptionPlan(
        id="creator",
        name="Creator Pro",
        tagline="Dành cho Producer, Nhạc sĩ & Content Creator",
        price_vnd=199_000,
        monthly_tokens=5_000,
        max_audio_seconds=600,
        max_projects=100,
        allowed_models=("small", "medium", "large"),
        allowed_formats=(
            "midi",
            "wav",
            "mp3",
            "flac",
            "ogg",
            "m4a",
            "musicxml",
            "pdf",
            "json",
            "jsonl",
            "zip",
        ),
        features=(
            "5,000 Token / tháng",
            "Tối đa 10 phút audio, ưu tiên xử lý nhanh",
            "Tách Stem 4 kênh (Vocals / Drums / Bass / Other)",
            "AI Composer & Copilot hòa âm đến 64 ô nhịp",
            "Xuất FULL định dạng: FLAC, OGG, M4A, PDF Sheet & Stems ZIP",
        ),
        badge_color="#ff5b7a",
    ),
    "studio": SubscriptionPlan(
        id="studio",
        name="Studio Master",
        tagline="Sức mạnh phòng thu không giới hạn cho chuyên gia",
        price_vnd=599_000,
        monthly_tokens=25_000,
        max_audio_seconds=1800,
        max_projects=9999,
        allowed_models=("small", "medium", "large"),
        allowed_formats=(
            "midi",
            "wav",
            "mp3",
            "flac",
            "ogg",
            "m4a",
            "musicxml",
            "pdf",
            "json",
            "jsonl",
            "zip",
        ),
        features=(
            "25,000 Token / tháng",
            "Tối đa 30 phút audio & không giới hạn dự án",
            "Full AI Arrangement, Auto-Mix & Mastering Presets",
            "Nhân bản dự án & xuất bản nhạc PDF chất lượng xuất bản",
            "Giảm 15% chi phí Token cho các tác vụ xử lý nặng",
        ),
        badge_color="#4ad295",
    ),
}


@dataclass(frozen=True)
class TokenPack:
    id: str
    name: str
    tokens: int
    price_vnd: int
    bonus_label: str


TOKEN_PACKS: dict[str, TokenPack] = {
    "pack_1000": TokenPack(
        id="pack_1000",
        name="Gói Nạp 1,000 Tokens",
        tokens=1_000,
        price_vnd=49_000,
        bonus_label="Tiết kiệm 10%",
    ),
    "pack_5000": TokenPack(
        id="pack_5000",
        name="Gói Nạp 5,500 Tokens",
        tokens=5_500,
        price_vnd=199_000,
        bonus_label="+500 Bonus",
    ),
    "pack_15000": TokenPack(
        id="pack_15000",
        name="Gói Nạp 18,000 Tokens",
        tokens=18_000,
        price_vnd=499_000,
        bonus_label="+3,000 Bonus",
    ),
}


def get_plan(plan_id: str) -> SubscriptionPlan:
    return SUBSCRIPTION_PLANS.get(plan_id, SUBSCRIPTION_PLANS["free"])


def estimate_workload_cost(
    action: str,
    params: dict[str, Any] | None = None,
    plan_id: str = "free",
    *,
    is_admin: bool = False,
) -> dict[str, Any]:
    """Calculate exact token cost & human-readable breakdown from workload parameters.

    Returns `{total_tokens, discount_rate, raw_tokens, breakdown, action, admin_free}`.
    """
    p = params or {}
    items: list[dict[str, Any]] = []

    if action == "transcribe":
        duration_s = max(1.0, float(p.get("duration_s", 30.0)))
        model_size = str(p.get("model_size", "medium")).lower()
        inst_count = max(0, int(p.get("instrument_count", 0)))
        model_mult = {"small": 1.0, "medium": 1.6, "large": 2.6}.get(model_size, 1.6)
        base = 6
        duration_cost = math.ceil(duration_s / 10.0) * math.ceil(3 * model_mult)
        inst_cost = inst_count * 2
        items = [
            {"label": "Khởi tạo pipeline AI Transcription", "tokens": base},
            {
                "label": f"Xử lý {duration_s:.1f}s audio (mô hình {model_size})",
                "tokens": duration_cost,
            },
        ]
        if inst_cost > 0:
            items.append(
                {
                    "label": f"Ràng buộc {inst_count} nhạc cụ (Conditioning)",
                    "tokens": inst_cost,
                }
            )

    elif action in ("suno_generate", "suno_extend", "suno_cover"):
        duration_s = max(10.0, float(p.get("duration_s", 32.0)))
        instrumental = bool(p.get("instrumental", False))
        model_ver = str(p.get("model_version", "suno-v5"))
        base = 12 if action == "suno_generate" else 10
        dur_cost = math.ceil(duration_s / 8.0) * 3
        items = [
            {"label": f"Engine {model_ver} ({action})", "tokens": base},
            {"label": f"Tổng hợp {duration_s:.0f}s nhạc + hòa âm", "tokens": dur_cost},
        ]
        if not instrumental:
            items.append({"label": "Tổng hợp giọng hát & đồng bộ lời", "tokens": 8})

    elif action == "suno_lyrics":
        items = [{"label": "AI viết lời bài hát cấu trúc Verse/Chorus", "tokens": 4}]

    elif action == "auto_pipeline":
        steps = max(1, int(p.get("steps", 4)))
        items = [
            {"label": "Chuỗi tự động hóa End-to-End (API.box Hub)", "tokens": 10},
            {"label": f"Thực thi {steps} bước xử lý tự động", "tokens": steps * 6},
        ]

    elif action == "video_render":
        segments = max(1, int(p.get("segments", 1)))
        duration_s = max(5.0, float(p.get("duration_s", 15.0)))
        fmt = str(p.get("format", "webm")).upper()
        items = [
            {"label": f"AI Video Visualizer ({segments} phân đoạn)", "tokens": segments * 4},
            {"label": f"Auto-Merger & xuất {fmt} ({duration_s:.0f}s)", "tokens": math.ceil(duration_s / 10.0) * 3},
        ]

    elif action == "ai_compose":
        bars = max(4, int(p.get("bars", 16)))
        tracks = max(1, int(p.get("tracks_count", 4)))
        use_llm = bool(p.get("use_llm", False))
        complexity = str(p.get("complexity", "standard"))
        comp_mult = {"simple": 0.8, "standard": 1.0, "rich": 1.4}.get(complexity, 1.0)
        base = 8
        bars_cost = math.ceil(bars * 1.2 * comp_mult)
        tracks_cost = tracks * 3
        items = [
            {"label": "Khởi tạo bộ soạn nhạc AI", "tokens": base},
            {"label": f"Sáng tác {bars} ô nhịp ({complexity})", "tokens": bars_cost},
            {"label": f"Phối khí {tracks} track nhạc cụ", "tokens": tracks_cost},
        ]
        if use_llm:
            items.append({"label": "Suy luận hòa âm Gemini LLM", "tokens": 8})

    elif action == "stem_separate":
        duration_s = max(1.0, float(p.get("duration_s", 30.0)))
        stems = max(2, int(p.get("stems", 4)))
        base = 12
        proc_cost = math.ceil(duration_s / 10.0) * stems
        items = [
            {"label": "Phân tách phổ STFT / HPSS", "tokens": base},
            {"label": f"Tách {stems} stems cho {duration_s:.1f}s audio", "tokens": proc_cost},
        ]

    elif action == "audio_process":
        duration_s = max(1.0, float(p.get("duration_s", 30.0)))
        effects = p.get("effects") or []
        eff_count = len(effects) if isinstance(effects, list) else int(effects or 1)
        base = 4
        dur_cost = math.ceil(duration_s / 15.0) * 3
        eff_cost = max(1, eff_count) * 2
        items = [
            {"label": "DSP Audio Mastering Engine", "tokens": base},
            {"label": f"Render {duration_s:.1f}s âm thanh chất lượng cao", "tokens": dur_cost},
            {"label": f"Chuỗi {max(1, eff_count)} hiệu ứng xử lý", "tokens": eff_cost},
        ]

    elif action == "export":
        fmt = str(p.get("format", "midi")).lower()
        duration_s = max(1.0, float(p.get("duration_s", 30.0)))
        tracks = max(1, int(p.get("tracks_count", 1)))
        if fmt in ("midi", "mid", "json", "jsonl"):
            items = [{"label": f"Đóng gói dữ liệu {fmt.upper()}", "tokens": 1}]
        elif fmt == "musicxml":
            items = [
                {"label": "Biên dịch ký hiệu MusicXML", "tokens": 3 + math.ceil(tracks * 0.5)}
            ]
        elif fmt == "pdf":
            items = [
                {"label": "Khắc bản nhạc PDF Sheet Music", "tokens": 5},
                {"label": f"Bố cục {tracks} khuông nhạc cụ", "tokens": tracks * 2},
            ]
        elif fmt == "zip":
            items = [
                {"label": "Render đa kênh Stems WAV + MIDI", "tokens": 8},
                {"label": f"Nén gói {tracks} track ({duration_s:.0f}s)", "tokens": tracks * 3},
            ]
        else:
            # wav, mp3, flac, ogg, m4a
            fmt_extra = {"wav": 2, "mp3": 3, "ogg": 3, "m4a": 3, "flac": 4}.get(fmt, 3)
            items = [
                {"label": f"Tổng hợp & mã hóa {fmt.upper()}", "tokens": fmt_extra},
                {
                    "label": f"Khối lượng {duration_s:.0f}s ({tracks} tracks)",
                    "tokens": math.ceil(duration_s / 25.0) + max(0, tracks - 1),
                },
            ]

    elif action == "ai_copilot":
        prompt_len = max(10, int(p.get("prompt_chars", 80)))
        mode = str(p.get("mode", "chat"))
        base = 2 if mode == "chat" else 5
        len_cost = math.ceil(prompt_len / 250.0) * 2
        items = [
            {"label": f"AI Copilot ({mode})", "tokens": base},
            {"label": "Phân tích ngữ cảnh & hòa âm", "tokens": len_cost},
        ]

    else:
        items = [{"label": f"Tác vụ {action}", "tokens": 5}]

    raw_total = sum(int(i["tokens"]) for i in items)
    discount_rate = 1.0 if is_admin else (0.15 if plan_id == "studio" else 0.0)
    final_total = 0 if is_admin else max(1, math.floor(raw_total * (1.0 - discount_rate)))

    return {
        "action": action,
        "raw_tokens": raw_total,
        "discount_rate": discount_rate,
        "total_tokens": final_total,
        "admin_free": is_admin,
        "breakdown": items,
    }


def serialize_plans() -> list[dict[str, Any]]:
    return [asdict(plan) for plan in SUBSCRIPTION_PLANS.values()]


def serialize_packs() -> list[dict[str, Any]]:
    return [asdict(pack) for pack in TOKEN_PACKS.values()]

"""MuScriptor Studio Pro — FastAPI Backend (DAW + Suno Studio + API.box Automation Hub + Admin Free Tokens)."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import time
from pathlib import Path
from typing import Annotated, Any

from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    Header,
    HTTPException,
    Request,
    Response,
    UploadFile,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend import database as db
from backend.firebase_auth import verify_firebase_id_token
from backend.music_engine.ai_assistant import (
    GENRE_PRESETS,
    analyze_and_advise,
    generate_ai_composition,
)
from backend.music_engine.audio_dsp import (
    SAMPLE_RATE,
    analyze_audio_metrics,
    apply_mastering_chain,
    decode_audio_bytes,
    detect_beat_grid,
    encode_wav_bytes,
    process_audio_pitch_tempo,
    separate_stems,
    synthesize_notes_to_stereo,
    transcribe_audio_stream,
)
from backend.music_engine.exporters import _encode_audio_via_ffmpeg, export_project_artifact
from backend.music_engine.midi_processor import (
    SCALES,
    humanize_notes,
    midi_bytes_to_notes,
    notes_to_midi_bytes,
    quantize_notes,
    transpose_notes,
)
from backend.music_engine.mt3_vocab import (
    ALL_INSTRUMENTS,
    INSTRUMENT_LABELS,
    MT3_INSTRUMENT_GM_PROGRAM,
)
from backend.music_engine.free_quota import FreeQuotaExceeded, reserve_free_generation, release_free_generation
from backend.music_engine.music_job_store import claim_music_job_finalization, create_music_job, get_music_job, update_music_job
from backend.music_engine.ace_step_provider import poll_ace_step_task, submit_ace_step_task
from backend.music_engine.suno_engine import (
    _generate_cover_svg,
    _try_apibox_upstream,
    generate_lyrics,
    generate_suno_song,
)
from backend.naming import (
    build_unique_export_filename,
    suggest_unique_username,
)
from backend.pricing import (
    TOKEN_PACKS,
    estimate_workload_cost,
    get_plan,
    serialize_packs,
    serialize_plans,
)

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
WEB_DIST_DIR = Path(__file__).resolve().parent.parent / "web" / "dist"


# ---- Pydantic Schemas -------------------------------------------------------


class RegisterRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32)
    email: str = Field(min_length=5, max_length=120)
    password: str = Field(min_length=6, max_length=128)
    display_name: str | None = None


class LoginRequest(BaseModel):
    identifier: str = Field(min_length=2, max_length=120)
    password: str = Field(min_length=1, max_length=128)


class FirebaseLinkRequest(BaseModel):
    id_token: str = Field(min_length=100, max_length=16384)


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(min_length=6, max_length=128)


class SubscribeRequest(BaseModel):
    plan_id: str


class TopupRequest(BaseModel):
    pack_id: str


class EstimateRequest(BaseModel):
    action: str
    params: dict[str, Any] = Field(default_factory=dict)


class CheckNameRequest(BaseModel):
    desired_name: str
    exclude_id: str | None = None


class SaveProjectRequest(BaseModel):
    project_id: str | None = None
    name: str = Field(default="Untitled Track", min_length=1, max_length=96)
    bpm: float = Field(default=120.0, ge=20, le=400)
    beats_per_bar: int = Field(default=4, ge=1, le=12)
    musical_key: str = "C"
    scale_type: str = "major"
    duration_s: float = Field(default=16.0, ge=1)
    notes: list[dict[str, Any]] = Field(default_factory=list)
    tracks: list[dict[str, Any]] = Field(default_factory=list)
    beat_grid: dict[str, Any] | None = None
    effects: dict[str, Any] = Field(default_factory=dict)
    ai_prompt: str = ""


class MidiProcessRequest(BaseModel):
    notes: list[dict[str, Any]]
    operation: str
    bpm: float = 120.0
    beats_per_bar: int = 4
    subdivision: int = 4
    strength: float = 1.0
    swing: float = 0.0
    fill_gaps: float = 0.0
    trim_leading_bars: bool = False
    semitones: int = 0
    musical_key: str = "C"
    scale_type: str = "major"


class ExportArtifactRequest(BaseModel):
    project_id: str | None = None
    title: str = "MuScriptor Track"
    format: str = "midi"
    bpm: float = 120.0
    beats_per_bar: int = 4
    musical_key: str = "C"
    scale_type: str = "major"
    notes: list[dict[str, Any]] = Field(default_factory=list)
    track_settings: dict[str, dict[str, Any]] = Field(default_factory=dict)
    effects: dict[str, Any] = Field(default_factory=dict)
    quantize: bool = False
    subdivision: int = 4
    strength: float = 1.0
    fill_gaps: float = 0.0
    trim_leading_bars: bool = False


class AiComposeRequest(BaseModel):
    prompt: str = ""
    genre: str | None = None
    bpm: float | None = Field(default=None, ge=40, le=240)
    musical_key: str | None = None
    scale_type: str | None = None
    bars: int = Field(default=16, ge=4, le=64)
    beats_per_bar: int = Field(default=4, ge=2, le=7)
    instruments: list[str] | None = None
    complexity: str = "standard"
    use_llm: bool = False
    gemini_api_key: str | None = None
    project_name: str | None = None


class AiCopilotRequest(BaseModel):
    notes: list[dict[str, Any]] = Field(default_factory=list)
    bpm: float = 120.0
    musical_key: str = "C"
    scale_type: str = "major"
    question: str = ""
    mode: str = "chat"


class SunoLyricsRequest(BaseModel):
    topic: str
    style: str = "V-Pop Ballad"
    language: str = "vi"
    gemini_api_key: str | None = None


class SunoGenerateRequest(BaseModel):
    prompt: str = ""
    title: str = ""
    style: str = ""
    exclude_styles: str = ""
    lyrics: str = ""
    custom_mode: bool = False
    instrumental: bool = False
    vocal_gender: str = "female"
    vocal_language: str = "vi"
    model_version: str = "suno-v5"
    duration_s: int = Field(default=32, ge=12, le=180)
    weirdness: float = Field(default=0.35, ge=0.0, le=1.0)
    style_influence: float = Field(default=0.75, ge=0.0, le=1.0)
    persona_id: str | None = None
    use_cloud_apibox: bool = False


class SunoExtendRequest(BaseModel):
    song_id: str
    prompt: str = "Tiếp tục cao trào điệp khúc bùng nổ và đoạn outro lắng đọng"
    lyrics_append: str = ""
    extra_seconds: int = Field(default=24, ge=12, le=120)


class SunoCoverRequest(BaseModel):
    song_id: str
    new_style: str = "EDM Synthwave 128 BPM"
    vocal_gender: str = "female"


class CreatePersonaRequest(BaseModel):
    name: str
    style: str
    vocal_gender: str = "female"
    bpm: float = 110.0
    musical_key: str = "C"
    instruments: list[str] = Field(default_factory=list)
    description: str = ""


class CreateApiKeyRequest(BaseModel):
    name: str = "Personal Automation Key"


class PlaygroundExecuteRequest(BaseModel):
    endpoint: str
    payload: dict[str, Any] = Field(default_factory=dict)
    mode: str = "local"  # local | apibox_proxy
    api_box_key: str | None = None
    api_box_url: str = "https://api.box/v1"


class AutomationPipelineRequest(BaseModel):
    topic: str
    style: str = "V-Pop Emotional Ballad"
    language: str = "vi"
    vocal_gender: str = "female"
    instrumental: bool = False
    export_formats: list[str] = Field(default_factory=lambda: ["midi", "wav", "pdf"])
    split_stems: bool = True
    webhook_url: str | None = None


class AdminGrantRequest(BaseModel):
    add_tokens: int = 0
    plan_id: str | None = None
    unlimited: bool | None = None


class AdminSettingsRequest(BaseModel):
    settings: dict[str, str]


class VideoRenderChargeRequest(BaseModel):
    title: str = "AuraSonic Visualizer Video"
    segments: int = Field(default=3, ge=1, le=30)
    duration_s: float = Field(default=20.0, ge=1.0, le=600.0)
    format: str = "webm"


class SongDownloadRequest(BaseModel):
    audio_b64: str
    title: str = "AuraSonic Song"
    format: str = "wav"  # wav | mp3
    source_format: str = "wav"


# ---- Auth Dependencies ------------------------------------------------------


def _extract_token(authorization: str | None, request: Request) -> str | None:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    return request.cookies.get("muscriptor_session")


async def get_current_user(
    request: Request,
    authorization: Annotated[str | None, Header()] = None,
    x_api_key: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    # Support personal API Keys (`X-API-Key: ms_live_...` or Bearer `ms_live_...`)
    if x_api_key and x_api_key.startswith("ms_live_"):
        user = db.get_user_by_api_key(x_api_key)
        if user is not None:
            return user
    if authorization and authorization.lower().startswith("bearer ms_live_"):
        raw = authorization.split(" ", 1)[1].strip()
        user = db.get_user_by_api_key(raw)
        if user is not None:
            return user

    token = _extract_token(authorization, request)
    # Firebase ID tokens are JWTs. Resolve them only through an existing
    # firebase_uid link; never create or elevate an account from token claims.
    if token and token.startswith("eyJ"):
        try:
            decoded = verify_firebase_id_token(token)
            firebase_user = db.get_user_by_firebase_uid(str(decoded.get("uid", "")))
            if firebase_user is not None:
                return firebase_user
        except Exception:
            pass

    user = db.get_user_by_session(token)
    if user is None:
        raise HTTPException(
            status_code=401,
            detail="Vui lòng đăng nhập hoặc cung cấp Firebase ID Token/API Key hợp lệ.",
        )
    return user


async def require_admin(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="Chỉ tài khoản Admin mới có quyền truy cập.")
    return user


def _is_user_free(user: dict[str, Any]) -> bool:
    return bool(user.get("is_admin") or user.get("unlimited_tokens"))


def _charge_tokens_or_402(
    user: dict[str, Any],
    action: str,
    params: dict[str, Any],
    description: str,
    project_id: str | None = None,
) -> dict[str, Any]:
    is_free = _is_user_free(user)
    est = estimate_workload_cost(
        action, params, plan_id=user["plan_id"], is_admin=is_free
    )
    ok, res = db.deduct_tokens(
        user["id"],
        est["total_tokens"],
        action,
        description,
        {"estimate": est, "params": params},
        project_id=project_id,
    )
    if not ok:
        raise HTTPException(
            status_code=402,
            detail={
                "message": (
                    f"Không đủ Token! Tác vụ cần {est['total_tokens']} token, "
                    f"bạn hiện còn {res.get('balance', 0)} token."
                ),
                "required_tokens": est["total_tokens"],
                "balance": res.get("balance", 0),
                "breakdown": est["breakdown"],
            },
        )
    return {**res, "breakdown": est["breakdown"]}


# ---- App Factory ------------------------------------------------------------


def create_app() -> FastAPI:
    db.init_db()
    app = FastAPI(title="AuraSonic Studio AI", version="4.0.0")

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health")
    @app.get("/health")
    async def health():
        return {
            "status": "ok",
            "service": "AuraSonic Studio AI",
            "owner": "rogerchen",
            "vercel": bool(os.environ.get("VERCEL")),
        }

    @app.get("/api/catalog")
    @app.get("/instruments")
    async def catalog():
        return {
            "instruments": ALL_INSTRUMENTS,
            "instrument_labels": INSTRUMENT_LABELS,
            "gm_programs": MT3_INSTRUMENT_GM_PROGRAM,
            "scales": list(SCALES.keys()),
            "genres": list(GENRE_PRESETS.keys()),
            "plans": serialize_plans(),
            "token_packs": serialize_packs(),
        }

    # ---- Auth & Account Routes ---------------------------------------------

    @app.post("/api/auth/check-username")
    async def check_username(body: CheckNameRequest):
        resolved, suggestions = suggest_unique_username(
            body.desired_name, db.username_exists
        )
        available = not db.username_exists(body.desired_name.strip())
        return {
            "available": available,
            "recommended": resolved,
            "suggestions": suggestions,
        }

    @app.post("/api/auth/register")
    async def register(body: RegisterRequest, response: Response):
        uname = body.username.strip()
        email = body.email.strip().lower()
        if not EMAIL_RE.match(email):
            raise HTTPException(status_code=400, detail="Email không hợp lệ.")
        if db.username_exists(uname):
            rec, suggestions = suggest_unique_username(uname, db.username_exists)
            raise HTTPException(
                status_code=409,
                detail={
                    "message": f"Tên tài khoản '{uname}' đã tồn tại.",
                    "suggested": rec,
                    "suggestions": suggestions,
                },
            )
        try:
            user = db.create_user(
                username=uname,
                email=email,
                password=body.password,
                display_name=body.display_name or uname,
                plan_id="free",
            )
        except Exception as exc:
            if "email" in str(exc).lower():
                raise HTTPException(status_code=409, detail="Email đã được đăng ký.") from exc
            raise HTTPException(status_code=400, detail=f"Lỗi đăng ký: {exc}") from exc

        token = db.create_session(user["id"])
        response.set_cookie("muscriptor_session", token, httponly=True, samesite="lax", max_age=14 * 86400)
        return {"token": token, "user": user, "plan": get_plan(user["plan_id"]).__dict__}

    @app.post("/api/auth/login")
    async def login(body: LoginRequest, response: Response):
        user = db.authenticate_user(body.identifier, body.password)
        if user is None:
            raise HTTPException(status_code=401, detail="Sai tên đăng nhập/email hoặc mật khẩu.")
        token = db.create_session(user["id"])
        response.set_cookie("muscriptor_session", token, httponly=True, samesite="lax", max_age=14 * 86400)
        return {"token": token, "user": user, "plan": get_plan(user["plan_id"]).__dict__}

    @app.post("/api/auth/logout")
    async def logout(
        request: Request,
        response: Response,
        authorization: Annotated[str | None, Header()] = None,
    ):
        token = _extract_token(authorization, request)
        db.delete_session(token)
        response.delete_cookie("muscriptor_session")
        return {"ok": True}

    @app.get("/api/auth/me")
    async def me(user: dict[str, Any] = Depends(get_current_user)):
        return {
            "user": user,
            "plan": get_plan(user["plan_id"]).__dict__,
        }

    @app.post("/api/auth/link-firebase")
    async def link_firebase_account(
        body: FirebaseLinkRequest,
        legacy_user: dict[str, Any] = Depends(get_current_user),
    ):
        """Link Firebase only after a valid legacy session proves account ownership."""
        try:
            decoded = verify_firebase_id_token(body.id_token)
        except Exception as exc:
            raise HTTPException(status_code=401, detail="Firebase ID Token không hợp lệ hoặc đã hết hạn.") from exc

        firebase_email = str(decoded.get("email", "")).strip().lower()
        firebase_uid = str(decoded.get("uid", "")).strip()
        if not firebase_uid or not firebase_email:
            raise HTTPException(status_code=400, detail="Firebase account must include UID and email.")
        try:
            linked_user = db.link_firebase_uid(legacy_user["id"], firebase_uid, firebase_email)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {
            "user": linked_user,
            "plan": get_plan(linked_user["plan_id"]).__dict__,
            "linked": True,
        }

    @app.post("/api/auth/change-password")
    async def change_password(
        body: ChangePasswordRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        ok = db.update_password(user["id"], body.current_password, body.new_password)
        if not ok:
            raise HTTPException(status_code=400, detail="Mật khẩu hiện tại không đúng.")
        return {"ok": True, "message": "Đổi mật khẩu thành công."}

    # ---- Subscriptions & Token Wallet -------------------------------------

    @app.post("/api/tokens/estimate")
    async def estimate_tokens(
        body: EstimateRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        is_free = _is_user_free(user)
        est = estimate_workload_cost(
            body.action, body.params, plan_id=user["plan_id"], is_admin=is_free
        )
        est["current_balance"] = user["tokens_balance"]
        est["sufficient"] = True if is_free else user["tokens_balance"] >= est["total_tokens"]
        return est

    @app.get("/api/tokens/history")
    async def token_history(user: dict[str, Any] = Depends(get_current_user)):
        return {
            "tokens_balance": user["tokens_balance"],
            "tokens_monthly_quota": user["tokens_monthly_quota"],
            "unlimited_tokens": _is_user_free(user),
            "plan": get_plan(user["plan_id"]).__dict__,
            "transactions": db.list_token_transactions(user["id"], limit=80),
        }

    @app.post("/api/subscriptions/subscribe")
    async def subscribe(
        body: SubscribeRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        if body.plan_id not in ("free", "creator", "studio"):
            raise HTTPException(status_code=400, detail="Gói đăng ký không hợp lệ.")
        updated = db.subscribe_plan(user["id"], body.plan_id)
        return {
            "user": updated,
            "plan": get_plan(updated["plan_id"]).__dict__,
            "message": f"Đã kích hoạt gói {get_plan(updated['plan_id']).name}!",
        }

    @app.post("/api/subscriptions/topup")
    async def topup(
        body: TopupRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        if body.pack_id not in TOKEN_PACKS:
            raise HTTPException(status_code=400, detail="Gói nạp token không hợp lệ.")
        updated = db.topup_tokens(user["id"], body.pack_id)
        return {
            "user": updated,
            "message": f"Đã nạp thành công {TOKEN_PACKS[body.pack_id].tokens:,} tokens!",
        }

    # ---- Collision-Free Naming & Projects CRUD -----------------------------

    @app.post("/api/projects/check-name")
    async def check_project_name(
        body: CheckNameRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        return db.preview_unique_project_name(user["id"], body.desired_name, body.exclude_id)

    @app.get("/api/projects")
    async def list_user_projects(user: dict[str, Any] = Depends(get_current_user)):
        return {
            "projects": db.list_projects(user["id"]),
            "exports": db.list_export_history(user["id"]),
        }

    @app.get("/api/projects/{project_id}")
    async def get_user_project(
        project_id: str,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        proj = db.get_project(user["id"], project_id)
        if proj is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy dự án.")
        return {"project": proj}

    @app.post("/api/projects")
    async def save_user_project(
        body: SaveProjectRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        plan = get_plan(user["plan_id"])
        existing_projects = db.list_projects(user["id"])
        if not _is_user_free(user) and body.project_id is None and len(existing_projects) >= plan.max_projects:
            raise HTTPException(
                status_code=403,
                detail=f"Gói {plan.name} giới hạn tối đa {plan.max_projects} dự án. Hãy nâng cấp gói để lưu thêm.",
            )
        proj = db.save_project(
            user["id"],
            project_id=body.project_id,
            name=body.name,
            bpm=body.bpm,
            beats_per_bar=body.beats_per_bar,
            musical_key=body.musical_key,
            scale_type=body.scale_type,
            duration_s=body.duration_s,
            notes=body.notes,
            tracks=body.tracks,
            beat_grid=body.beat_grid,
            effects=body.effects,
            ai_prompt=body.ai_prompt,
        )
        return {"project": proj}

    @app.post("/api/projects/{project_id}/duplicate")
    async def duplicate_project(
        project_id: str,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        orig = db.get_project(user["id"], project_id)
        if orig is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy dự án gốc.")
        copy = db.save_project(
            user["id"],
            name=orig["name"],
            bpm=orig["bpm"],
            beats_per_bar=orig["beats_per_bar"],
            musical_key=orig["musical_key"],
            scale_type=orig["scale_type"],
            duration_s=orig["duration_s"],
            notes=orig["notes"],
            tracks=orig["tracks"],
            beat_grid=orig["beat_grid"],
            effects=orig["effects"],
            ai_prompt=orig["ai_prompt"],
        )
        return {"project": copy}

    @app.delete("/api/projects/{project_id}")
    async def remove_project(
        project_id: str,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        if not db.delete_project(user["id"], project_id):
            raise HTTPException(status_code=404, detail="Không tìm thấy dự án.")
        return {"ok": True}

    # ---- Suno.com-Style AI Song Creation, Lyrics, Extend, Cover, Personas --

    @app.get("/api/songs")
    async def get_user_songs(user: dict[str, Any] = Depends(get_current_user)):
        return {"songs": db.list_songs(user["id"]), "personas": db.list_personas(user["id"])}

    @app.post("/api/personas")
    async def create_persona(
        body: CreatePersonaRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        persona = db.save_persona(
            user["id"],
            name=body.name,
            style=body.style,
            vocal_gender=body.vocal_gender,
            bpm=body.bpm,
            musical_key=body.musical_key,
            instruments=body.instruments,
            description=body.description,
        )
        return {"persona": persona}

    @app.post("/api/v1/music/lyrics")
    async def api_suno_lyrics(
        body: SunoLyricsRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        t0 = time.monotonic()
        charge = _charge_tokens_or_402(
            user,
            "suno_lyrics",
            {"topic": body.topic},
            f"AI viết lời bài hát: '{body.topic[:40]}'",
        )
        sys_cfg = db.get_system_settings()
        res = await generate_lyrics(
            body.topic,
            style=body.style,
            language=body.language,
            gemini_api_key=body.gemini_api_key or sys_cfg.get("GEMINI_API_KEY"),
        )
        latency = int((time.monotonic() - t0) * 1000)
        db.record_api_job(user["id"], "/api/v1/music/lyrics", "completed", body.model_dump(), res, latency, charge["tokens_cost"])
        return {**res, "token_charge": charge}

    @app.post("/api/v1/music/generate")
    @app.post("/api/v1/music/song")
    @app.post("/api/v1/music/instrumental")
    async def api_suno_generate(
        body: SunoGenerateRequest,
        request: Request,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        if request.url.path.endswith("/instrumental") and not body.instrumental:
            raise HTTPException(status_code=422, detail="Endpoint nhạc không lời yêu cầu instrumental=true.")
        if request.url.path.endswith("/song") and body.instrumental:
            raise HTTPException(status_code=422, detail="Endpoint ca khúc yêu cầu instrumental=false.")
        t0 = time.monotonic()
        sys_cfg = db.get_system_settings()
        style_full = body.style
        vocal_gender = body.vocal_gender
        if body.persona_id:
            personas = [p for p in db.list_personas(user["id"]) if p["id"] == body.persona_id]
            if personas:
                p0 = personas[0]
                style_full = f"{p0['style']} {style_full}".strip()
                vocal_gender = p0["vocal_gender"]

        try:
            quota = reserve_free_generation(user["id"])
        except FreeQuotaExceeded as exc:
            raise HTTPException(
                status_code=429,
                detail={
                    "message": str(exc),
                    "used": exc.used,
                    "daily_limit": exc.limit,
                    "remaining": 0,
                },
            ) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=503,
                detail="Không thể kiểm tra quota miễn phí trên Firestore. Tạm dừng tạo nhạc để tránh vượt hạn mức.",
            ) from exc

        # The agreed free tier is quota-limited; do not deduct paid app tokens.
        charge = {
            "tokens_cost": 0,
            "balance_after": user.get("tokens_balance", 0),
            "free_quota": True,
        }

        # New UI endpoints are asynchronous: the provider owns the shared queue,
        # and Vercel only submits/polls short requests rather than holding one function open.
        if request.url.path.endswith("/song") or request.url.path.endswith("/instrumental"):
            try:
                provider_task = await submit_ace_step_task(
                    prompt=f"{style_full} {body.prompt}".strip(),
                    lyrics=body.lyrics,
                    instrumental=body.instrumental,
                    vocal_gender=vocal_gender,
                    vocal_language=body.vocal_language,
                    duration_s=body.duration_s,
                )
                job_id = create_music_job(
                    user["id"],
                    provider_task,
                    {
                        "prompt": body.prompt,
                        "title": body.title or body.prompt[:36].title() or "AuraSonic Song",
                        "style": style_full,
                        "lyrics": body.lyrics,
                        "instrumental": body.instrumental,
                        "vocal_gender": vocal_gender,
                        "vocal_language": body.vocal_language,
                        "duration_s": body.duration_s,
                    },
                    quota,
                )
                return {"job_id": job_id, "status": "queued", "quota": quota, "token_charge": charge}
            except Exception as exc:
                try:
                    release_free_generation(user["id"])
                except Exception:
                    pass
                raise HTTPException(
                    status_code=503,
                    detail={
                        "message": "Không thể gửi tác vụ vào hàng đợi ACE-Step. Quota đã được trả lại.",
                        "provider_error": str(exc)[:500],
                    },
                ) from exc

        try:
            song_data = await generate_suno_song(
                prompt=body.prompt,
                title=body.title,
                style=style_full,
                lyrics=body.lyrics,
                custom_mode=body.custom_mode,
                instrumental=body.instrumental,
                vocal_gender=vocal_gender,
                vocal_language=body.vocal_language,
                model_version=body.model_version,
                duration_s=body.duration_s,
                weirdness=body.weirdness,
                style_influence=body.style_influence,
                gemini_api_key=sys_cfg.get("GEMINI_API_KEY"),
                api_box_key=sys_cfg.get("API_BOX_KEY") if body.use_cloud_apibox else None,
                api_box_url=sys_cfg.get("API_BOX_URL", "https://api.box/v1"),
            )
        except Exception as exc:
            try:
                release_free_generation(user["id"])
            except Exception:
                pass
            refunded = {"balance_after": user.get("tokens_balance", 0)}
            if int(charge.get("tokens_cost", 0)) > 0:
                refunded = db.refund_tokens(
                    user["id"],
                    int(charge["tokens_cost"]),
                    "Hoàn Token do ACE-Step không tạo được audio",
                    {"provider": "ACE-Step 1.5", "error": str(exc)[:300]},
                )
            raise HTTPException(
                status_code=503,
                detail={
                    "message": "Nhà cung cấp AI chưa sẵn sàng hoặc tác vụ tạo nhạc thất bại. Token đã được hoàn nếu đã thu.",
                    "provider_error": str(exc)[:500],
                    "balance_after": refunded.get("balance_after"),
                },
            ) from exc

        tracks_meta = [
            {"instrument": inst, "volume": 0.9, "pan": 0.0, "muted": False, "solo": False}
            for inst in song_data["instruments"]
        ]
        proj = db.save_project(
            user["id"],
            name=song_data["title"],
            bpm=song_data["bpm"],
            beats_per_bar=song_data["beats_per_bar"],
            musical_key=song_data["musical_key"],
            scale_type=song_data["scale_type"],
            duration_s=song_data["duration_s"],
            notes=song_data["notes"],
            tracks=tracks_meta,
            ai_prompt=body.prompt,
        )
        saved_song = db.save_song(
            user["id"],
            project_id=proj["id"],
            title=proj["name"],
            style=song_data["style"],
            lyrics=song_data["lyrics"],
            vocal_gender=song_data["vocal_gender"],
            model_version=song_data["model_version"],
            bpm=song_data["bpm"],
            musical_key=song_data["musical_key"],
            duration_s=song_data["duration_s"],
            audio_b64=song_data["audio_b64"],
            cover_svg=song_data["cover_svg"],
            metadata={"timestamps": song_data["timestamps"], "instruments": song_data["instruments"]},
        )

        latency = int((time.monotonic() - t0) * 1000)
        db.record_api_job(
            user["id"],
            "/api/v1/music/generate",
            "completed",
            body.model_dump(),
            {"song_id": saved_song["id"], "project_id": proj["id"], "title": saved_song["title"]},
            latency,
            charge["tokens_cost"],
        )
        return {"song": saved_song, "project": proj, "token_charge": charge, "quota": quota}

    @app.get("/api/v1/music/jobs/{job_id}")
    async def api_music_job_status(
        job_id: str,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        job = get_music_job(user["id"], job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy tác vụ hoặc bạn không có quyền truy cập.")
        if job.get("status") == "completed":
            return {"status": "completed", "already_completed": True}
        if job.get("status") == "failed":
            return {"status": "failed", "error": job.get("error", "Tác vụ đã thất bại.")}
        if job.get("status") == "finalizing":
            return {"status": "running", "message": "Đang lưu bản thu hoàn tất."}

        try:
            result = await poll_ace_step_task(
                str(job["provider_task_id"]),
                bool(job.get("provider_native_api")),
            )
        except Exception as exc:
            # Keep the durable job and quota reservation; a transient poll failure
            # must not create another upstream generation.
            update_music_job(job_id, {"status": "queued", "last_poll_error": str(exc)[:400]})
            return {"status": "queued", "message": "Chưa lấy được trạng thái từ ACE-Step; sẽ thử kiểm tra lại."}

        if result["status"] in ("queued", "running"):
            update_music_job(
                job_id,
                {
                    "status": result["status"],
                    "queue_position": result.get("queue_position"),
                    "eta_seconds": result.get("eta_seconds"),
                },
            )
            return {
                "status": result["status"],
                "queue_position": result.get("queue_position"),
                "eta_seconds": result.get("eta_seconds"),
                "quota": job.get("quota"),
            }

        if result["status"] == "failed":
            try:
                release_free_generation(user["id"], (job.get("quota") or {}).get("day_utc"))
            finally:
                update_music_job(job_id, {"status": "failed", "error": result.get("error", "ACE-Step generation failed.")})
            return {"status": "failed", "error": result.get("error", "ACE-Step generation failed.")}

        if not claim_music_job_finalization(job_id):
            return {"status": "running", "message": "Tác vụ đang được một tiến trình khác hoàn tất."}

        try:
            meta = job.get("metadata") or {}
            title = str(meta.get("title") or "AuraSonic Song")
            instrumental = bool(meta.get("instrumental"))
            lyrics = "" if instrumental else str(result.get("lyrics") or meta.get("lyrics") or "")
            audio_b64 = base64.b64encode(result["audio_bytes"]).decode("ascii")
            style = str(meta.get("style") or "ACE-Step 1.5")
            duration_s = float(result.get("duration_s") or meta.get("duration_s") or 32)
            bpm = int(result.get("bpm") or 110)
            musical_key = str(result.get("musical_key") or "C")
            cover_svg = _generate_cover_svg(title, style, str(meta.get("prompt") or title))
    
            project = db.save_project(
                user["id"],
                name=title,
                bpm=bpm,
                beats_per_bar=4,
                musical_key=musical_key,
                scale_type="major",
                duration_s=duration_s,
                notes=[],
                tracks=[],
                ai_prompt=str(meta.get("prompt") or ""),
            )
            song = db.save_song(
                user["id"],
                project_id=project["id"],
                title=project["name"],
                style=style,
                lyrics=lyrics,
                vocal_gender="instrumental" if instrumental else str(meta.get("vocal_gender") or "female"),
                model_version="ACE-Step 1.5",
                bpm=bpm,
                musical_key=musical_key,
                duration_s=duration_s,
                audio_b64=audio_b64,
                cover_svg=cover_svg,
                metadata={
                    "provider": "ACE-Step 1.5",
                    "provider_task_id": job["provider_task_id"],
                    "audio_format": result.get("audio_format", "mp3"),
                    "instruments": [],
                    "timestamps": [],
                },
            )
            update_music_job(job_id, {"status": "completed", "song_id": song["id"], "project_id": project["id"]})
    
        except Exception as exc:
            update_music_job(job_id, {"status": "queued", "last_finalize_error": str(exc)[:400]})
            raise HTTPException(status_code=503, detail="Đã tạo audio nhưng chưa lưu được bản thu; hãy tiếp tục kiểm tra tác vụ này.") from exc

        return {
            "status": "completed",
            "song": song,
            "project": project,
            "quota": job.get("quota"),
            "token_charge": {"tokens_cost": 0, "balance_after": user.get("tokens_balance", 0), "free_quota": True},
        }

    @app.post("/api/v1/music/extend")
    async def api_suno_extend(
        body: SunoExtendRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        orig = db.get_song(user["id"], body.song_id)
        if orig is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy bài hát gốc.")
        charge = _charge_tokens_or_402(
            user,
            "suno_extend",
            {"duration_s": body.extra_seconds, "instrumental": orig["vocal_gender"] == "instrumental", "model_version": orig["model_version"]},
            f"Extend bài hát '{orig['title']}' (+{body.extra_seconds}s)",
        )
        new_lyrics = f"{orig['lyrics']}\n\n[Extended Outro]\n{body.lyrics_append or body.prompt}"
        ext_data = await generate_suno_song(
            prompt=f"{orig['style']} — {body.prompt}",
            title=f"{orig['title']} (Extended)",
            style=orig["style"],
            lyrics=new_lyrics,
            custom_mode=True,
            instrumental=orig["vocal_gender"] == "instrumental",
            vocal_gender=orig["vocal_gender"],
            model_version=orig["model_version"],
            duration_s=int(orig["duration_s"]) + body.extra_seconds,
        )
        tracks_meta = [
            {"instrument": inst, "volume": 0.9, "pan": 0.0, "muted": False, "solo": False}
            for inst in ext_data["instruments"]
        ]
        proj = db.save_project(
            user["id"],
            name=ext_data["title"],
            bpm=ext_data["bpm"],
            beats_per_bar=ext_data["beats_per_bar"],
            musical_key=ext_data["musical_key"],
            scale_type=ext_data["scale_type"],
            duration_s=ext_data["duration_s"],
            notes=ext_data["notes"],
            tracks=tracks_meta,
        )
        saved = db.save_song(
            user["id"],
            project_id=proj["id"],
            title=proj["name"],
            style=ext_data["style"],
            lyrics=ext_data["lyrics"],
            vocal_gender=ext_data["vocal_gender"],
            model_version=ext_data["model_version"],
            bpm=ext_data["bpm"],
            musical_key=ext_data["musical_key"],
            duration_s=ext_data["duration_s"],
            audio_b64=ext_data["audio_b64"],
            cover_svg=ext_data["cover_svg"],
            metadata={"extended_from": orig["id"], "timestamps": ext_data["timestamps"]},
        )
        return {"song": saved, "project": proj, "token_charge": charge}

    @app.post("/api/v1/music/cover")
    async def api_suno_cover(
        body: SunoCoverRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        orig = db.get_song(user["id"], body.song_id)
        if orig is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy bài hát gốc.")
        charge = _charge_tokens_or_402(
            user,
            "suno_cover",
            {"duration_s": orig["duration_s"], "instrumental": orig["vocal_gender"] == "instrumental", "model_version": orig["model_version"]},
            f"Cover '{orig['title']}' sang phong cách {body.new_style}",
        )
        cov_data = await generate_suno_song(
            prompt=body.new_style,
            title=f"{orig['title']} ({body.new_style[:18]} Cover)",
            style=body.new_style,
            lyrics=orig["lyrics"],
            custom_mode=True,
            instrumental=body.vocal_gender == "instrumental",
            vocal_gender=body.vocal_gender,
            model_version=orig["model_version"],
            duration_s=max(20, int(orig["duration_s"])),
        )
        tracks_meta = [
            {"instrument": inst, "volume": 0.9, "pan": 0.0, "muted": False, "solo": False}
            for inst in cov_data["instruments"]
        ]
        proj = db.save_project(
            user["id"],
            name=cov_data["title"],
            bpm=cov_data["bpm"],
            beats_per_bar=cov_data["beats_per_bar"],
            musical_key=cov_data["musical_key"],
            scale_type=cov_data["scale_type"],
            duration_s=cov_data["duration_s"],
            notes=cov_data["notes"],
            tracks=tracks_meta,
        )
        saved = db.save_song(
            user["id"],
            project_id=proj["id"],
            title=proj["name"],
            style=cov_data["style"],
            lyrics=cov_data["lyrics"],
            vocal_gender=cov_data["vocal_gender"],
            model_version=cov_data["model_version"],
            bpm=cov_data["bpm"],
            musical_key=cov_data["musical_key"],
            duration_s=cov_data["duration_s"],
            audio_b64=cov_data["audio_b64"],
            cover_svg=cov_data["cover_svg"],
            metadata={"covered_from": orig["id"], "timestamps": cov_data["timestamps"]},
        )
        return {"song": saved, "project": proj, "token_charge": charge}

    # ---- API.box Playground, Personal API Keys & Full Automation Hub ------

    @app.get("/api/keys")
    async def get_keys(user: dict[str, Any] = Depends(get_current_user)):
        return {"keys": db.list_api_keys(user["id"])}

    @app.post("/api/keys")
    async def create_key(
        body: CreateApiKeyRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        return {"key": db.create_api_key(user["id"], body.name)}

    @app.delete("/api/keys/{key_id}")
    async def revoke_key(key_id: str, user: dict[str, Any] = Depends(get_current_user)):
        if not db.delete_api_key(user["id"], key_id):
            raise HTTPException(status_code=404, detail="Không tìm thấy API Key.")
        return {"ok": True}

    @app.get("/api/v1/jobs")
    async def get_jobs(user: dict[str, Any] = Depends(get_current_user)):
        return {"jobs": db.list_api_jobs(user["id"])}

    @app.post("/api/v1/playground/execute")
    async def playground_execute(
        body: PlaygroundExecuteRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        t0 = time.monotonic()
        sys_cfg = db.get_system_settings()

        if body.mode == "apibox_proxy":
            key_to_use = body.api_box_key or sys_cfg.get("API_BOX_KEY")
            if not key_to_use:
                raise HTTPException(
                    status_code=400,
                    detail="Chế độ API.box Cloud Proxy cần API_BOX_KEY (nhập trực tiếp hoặc cấu hình trong Admin).",
                )
            proxy_res = await _try_apibox_upstream(
                api_box_key=key_to_use,
                base_url=body.api_box_url or sys_cfg.get("API_BOX_URL", "https://api.box/v1"),
                endpoint=body.endpoint,
                payload=body.payload,
            )
            if proxy_res is None:
                raise HTTPException(status_code=502, detail="Không kết nối được tới API.box upstream endpoint.")
            latency = int((time.monotonic() - t0) * 1000)
            job = db.record_api_job(user["id"], body.endpoint, "completed", body.payload, proxy_res, latency, 0)
            return {"job": job, "result": proxy_res, "latency_ms": latency, "tokens_cost": 0}

        # Local Automation Execution
        ep = body.endpoint.strip()
        result: dict[str, Any] = {}
        cost_used = 0

        if ep == "/api/v1/music/lyrics":
            charge = _charge_tokens_or_402(user, "suno_lyrics", body.payload, f"Playground {ep}")
            cost_used = charge["tokens_cost"]
            result = await generate_lyrics(
                str(body.payload.get("topic", "Đêm nhạc Sài Gòn")),
                style=str(body.payload.get("style", "Lo-Fi Pop")),
                language=str(body.payload.get("language", "vi")),
                gemini_api_key=sys_cfg.get("GEMINI_API_KEY"),
            )
            result["token_charge"] = charge
        elif ep == "/api/v1/music/generate":
            charge = _charge_tokens_or_402(user, "suno_generate", body.payload, f"Playground {ep}")
            cost_used = charge["tokens_cost"]
            song = await generate_suno_song(
                prompt=str(body.payload.get("prompt", "Chill lofi beat")),
                title=str(body.payload.get("title", "")),
                style=str(body.payload.get("style", "")),
                lyrics=str(body.payload.get("lyrics", "")),
                custom_mode=bool(body.payload.get("custom_mode", False)),
                instrumental=bool(body.payload.get("instrumental", False)),
                vocal_gender=str(body.payload.get("vocal_gender", "female")),
                model_version=str(body.payload.get("model_version", "suno-v5")),
                duration_s=int(body.payload.get("duration_s", 24)),
                gemini_api_key=sys_cfg.get("GEMINI_API_KEY"),
            )
            result = {
                "title": song["title"],
                "style": song["style"],
                "bpm": song["bpm"],
                "musical_key": song["musical_key"],
                "duration_s": song["duration_s"],
                "lyrics": song["lyrics"],
                "timestamps": song["timestamps"],
                "audio_b64": song["audio_b64"],
                "note_count": len(song["notes"]),
                "token_charge": charge,
            }
        elif ep == "/api/ai/compose":
            charge = _charge_tokens_or_402(user, "ai_compose", body.payload, f"Playground {ep}")
            cost_used = charge["tokens_cost"]
            comp = await generate_ai_composition(
                prompt=str(body.payload.get("prompt", "Modern Pop")),
                bars=int(body.payload.get("bars", 16)),
                gemini_api_key=sys_cfg.get("GEMINI_API_KEY"),
            )
            result = {**comp, "notes": comp["notes"][:20], "total_notes": len(comp["notes"]), "token_charge": charge}
        else:
            raise HTTPException(status_code=400, detail=f"Endpoint '{ep}' chưa được cấu hình trong Playground.")

        latency = int((time.monotonic() - t0) * 1000)
        job = db.record_api_job(user["id"], ep, "completed", body.payload, {"summary": result.get("title", "ok")}, latency, cost_used)
        return {"job": job, "result": result, "latency_ms": latency, "tokens_cost": cost_used}

    @app.post("/api/v1/automation/pipeline")
    async def run_automation_pipeline(
        body: AutomationPipelineRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        """End-to-End Automation Pipeline: Lyrics -> Song + Vocals -> Stems -> Multi-Format Export -> Webhook."""
        t0 = time.monotonic()
        sys_cfg = db.get_system_settings()
        charge = _charge_tokens_or_402(
            user,
            "auto_pipeline",
            {"steps": 3 + len(body.export_formats)},
            f"Auto-Pipeline: '{body.topic[:36]}'",
        )

        # Step 1: Lyrics + Full Song + Vocals
        song_data = await generate_suno_song(
            prompt=body.topic,
            style=body.style,
            instrumental=body.instrumental,
            vocal_gender=body.vocal_gender,
            duration_s=28,
            gemini_api_key=sys_cfg.get("GEMINI_API_KEY"),
        )
        # Step 2: Save DAW Project + Song
        tracks_meta = [
            {"instrument": inst, "volume": 0.9, "pan": 0.0, "muted": False, "solo": False}
            for inst in song_data["instruments"]
        ]
        proj = db.save_project(
            user["id"],
            name=song_data["title"],
            bpm=song_data["bpm"],
            beats_per_bar=song_data["beats_per_bar"],
            musical_key=song_data["musical_key"],
            scale_type=song_data["scale_type"],
            duration_s=song_data["duration_s"],
            notes=song_data["notes"],
            tracks=tracks_meta,
            ai_prompt=body.topic,
        )
        saved_song = db.save_song(
            user["id"],
            project_id=proj["id"],
            title=proj["name"],
            style=song_data["style"],
            lyrics=song_data["lyrics"],
            vocal_gender=song_data["vocal_gender"],
            model_version="suno-v5",
            bpm=song_data["bpm"],
            musical_key=song_data["musical_key"],
            duration_s=song_data["duration_s"],
            audio_b64=song_data["audio_b64"],
            cover_svg=song_data["cover_svg"],
            metadata={"pipeline": True, "timestamps": song_data["timestamps"]},
        )

        # Step 3: Optional 4-Stem Split
        stem_keys: list[str] = []
        if body.split_stems:
            raw_wav = base64.b64decode(song_data["audio_b64"])
            stereo, sr = await asyncio.to_thread(decode_audio_bytes, raw_wav, 22050, False)
            stems = await asyncio.to_thread(separate_stems, stereo, sr)
            stem_keys = list(stems.keys())

        # Step 4: Automated Multi-Format Exports
        exported_files: list[dict[str, Any]] = []
        for fmt in body.export_formats:
            try:
                payload_bytes, _ = await asyncio.to_thread(
                    export_project_artifact,
                    fmt,
                    song_data["notes"],
                    title=proj["name"],
                    composer=user["display_name"],
                    bpm=song_data["bpm"],
                    beats_per_bar=song_data["beats_per_bar"],
                    musical_key=f"{song_data['musical_key']} {song_data['scale_type']}",
                )
                ext = "mid" if fmt == "midi" else fmt
                fname = build_unique_export_filename(proj["name"], ext, db.list_export_filenames(user["id"]))
                db.record_export(user["id"], proj["id"], fname, fmt, len(payload_bytes), 0)
                exported_files.append(
                    {
                        "format": fmt,
                        "filename": fname,
                        "size_bytes": len(payload_bytes),
                        "data_b64": base64.b64encode(payload_bytes).decode("ascii"),
                    }
                )
            except Exception as exc:
                exported_files.append({"format": fmt, "error": str(exc)})

        latency = int((time.monotonic() - t0) * 1000)
        summary = {
            "song": saved_song,
            "project_id": proj["id"],
            "stems_generated": stem_keys,
            "exports": exported_files,
            "latency_ms": latency,
            "token_charge": charge,
        }
        db.record_api_job(
            user["id"],
            "/api/v1/automation/pipeline",
            "completed",
            body.model_dump(),
            {"song_id": saved_song["id"], "exports_count": len(exported_files)},
            latency,
            charge["tokens_cost"],
        )
        return summary

    @app.post("/api/v1/music/download")
    async def api_suno_download(
        body: SongDownloadRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        """Convert generated song WAV audio to WAV or MP3 with Slug+Base36 filename."""
        fmt = body.format.lower().lstrip(".")
        if fmt not in ("wav", "mp3"):
            raise HTTPException(status_code=400, detail="Chỉ hỗ trợ tải định dạng WAV hoặc MP3.")
        try:
            wav_bytes = base64.b64decode(body.audio_b64)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Dữ liệu audio base64 không hợp lệ.") from exc

        try:
            source_format = body.source_format.lower().lstrip(".")
            if source_format == "mp3" and fmt == "mp3":
                out_bytes, mime = wav_bytes, "audio/mpeg"
            else:
                input_wav = wav_bytes
                if source_format == "mp3":
                    samples, sample_rate = decode_audio_bytes(wav_bytes, target_sr=SAMPLE_RATE, mono=False)
                    input_wav = encode_wav_bytes(samples, sample_rate)
                out_bytes, mime = await asyncio.to_thread(
                    _encode_audio_via_ffmpeg,
                    input_wav,
                    fmt,
                    title=body.title,
                    artist=user["display_name"],
                )
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Lỗi chuyển đổi {fmt.upper()}: {exc}") from exc

        fname = build_unique_export_filename(body.title, fmt, db.list_export_filenames(user["id"]))
        db.record_export(user["id"], None, fname, fmt, len(out_bytes), 0)
        return Response(
            content=out_bytes,
            media_type=mime,
            headers={
                "Content-Disposition": f'attachment; filename="{fname}"',
                "X-Export-Filename": fname,
            },
        )

    @app.post("/api/v1/video/charge")
    async def api_video_charge(
        body: VideoRenderChargeRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        """Charge workload tokens for AI Video & Auto-Merger render and generate collision-free filename."""
        charge = _charge_tokens_or_402(
            user,
            "video_render",
            {
                "segments": body.segments,
                "duration_s": body.duration_s,
                "format": body.format,
            },
            f"Xuất Video AI Auto-Merger ({body.segments} phân đoạn, {body.duration_s:.0f}s, .{body.format})",
        )
        ext = "mp4" if body.format.lower() == "mp4" else "webm"
        fname = build_unique_export_filename(body.title, ext, db.list_export_filenames(user["id"]))
        db.record_export(user["id"], None, fname, ext, 0, charge["tokens_cost"])
        return {
            "filename": fname,
            "token_charge": charge,
        }

    # ---- Audio Transcription (SSE Stream + MIDI Import) --------------------

    @app.post("/api/transcribe")
    @app.post("/transcribe")
    async def transcribe(
        file: Annotated[UploadFile, File()],
        instruments: Annotated[list[str], Form(default_factory=list)],
        model_size: Annotated[str, Form()] = "medium",
        user: dict[str, Any] = Depends(get_current_user),
    ):
        raw = await file.read()
        if not raw:
            raise HTTPException(status_code=400, detail="File âm thanh trống.")

        fname = (file.filename or "").lower()
        if fname.endswith((".mid", ".midi")):
            notes, bpm, bpb = midi_bytes_to_notes(raw)
            charge = _charge_tokens_or_402(
                user,
                "transcribe",
                {"duration_s": 10.0, "model_size": "small", "instrument_count": 0},
                f"Nhập & phân tích file MIDI '{file.filename}'",
            )

            async def midi_sse():
                yield f"data: {json.dumps({'type': 'progress', 'completed': 0, 'total': 1})}\n\n"
                for idx, n in enumerate(notes):
                    yield f"data: {json.dumps({'type': 'start', 'index': idx, 'pitch': n['pitch'], 'start_time': n['start'], 'instrument': n['instrument'], 'velocity': n.get('velocity', 95)})}\n\n"
                    yield f"data: {json.dumps({'type': 'end', 'start_event_index': idx, 'end_time': n['end']})}\n\n"
                midi_b64 = base64.b64encode(raw).decode("ascii")
                yield f"data: {json.dumps({'type': 'transcription_complete', 'data': midi_b64, 'beat_grid': {'bpm': bpm, 'beats_per_bar': bpb, 'first_downbeat': 0.0, 'onset_delay': 0.0, 'beat_subdivision': 4, 'steady': True, 'beats': None}, 'token_charge': charge})}\n\n"

            return StreamingResponse(midi_sse(), media_type="text/event-stream")

        try:
            mono, sr = await asyncio.to_thread(decode_audio_bytes, raw, 22050, True)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Không thể đọc file âm thanh: {exc}") from exc

        duration_s = len(mono) / max(1, sr)
        plan = get_plan(user["plan_id"])
        if not _is_user_free(user):
            if duration_s > plan.max_audio_seconds:
                raise HTTPException(
                    status_code=403,
                    detail=f"File dài {duration_s:.0f}s vượt quá giới hạn {plan.max_audio_seconds}s của gói {plan.name}.",
                )
            if model_size not in plan.allowed_models:
                raise HTTPException(
                    status_code=403,
                    detail=f"Mô hình '{model_size}' yêu cầu gói Creator Pro trở lên.",
                )

        unknown = [n for n in instruments if n not in ALL_INSTRUMENTS]
        if unknown:
            raise HTTPException(status_code=400, detail=f"Nhạc cụ không hợp lệ: {', '.join(unknown)}")

        charge = _charge_tokens_or_402(
            user,
            "transcribe",
            {"duration_s": duration_s, "model_size": model_size, "instrument_count": len(instruments)},
            f"Chuyển audio '{file.filename}' ({duration_s:.1f}s, {model_size}) sang MIDI",
        )

        def sse_gen():
            note_map: dict[int, dict[str, Any]] = {}
            completed_notes: list[dict[str, Any]] = []
            for ev in transcribe_audio_stream(mono, sr, instruments=instruments or None, model_size=model_size):
                if ev["type"] == "start":
                    note_map[ev["index"]] = {
                        "pitch": ev["pitch"],
                        "start": ev["start_time"],
                        "instrument": ev["instrument"],
                        "velocity": ev.get("velocity", 92),
                    }
                elif ev["type"] == "end":
                    s = note_map.pop(ev["start_event_index"], None)
                    if s:
                        s["end"] = ev["end_time"]
                        completed_notes.append(s)
                yield f"data: {json.dumps(ev)}\n\n"

            grid = detect_beat_grid(mono, sr)
            midi_bytes = notes_to_midi_bytes(
                completed_notes,
                bpm=grid["bpm"],
                beats_per_bar=grid["beats_per_bar"] or 4,
            )
            metrics = analyze_audio_metrics(mono, sr)
            payload = {
                "type": "transcription_complete",
                "data": base64.b64encode(midi_bytes).decode("ascii"),
                "beat_grid": grid,
                "audio_metrics": metrics,
                "token_charge": charge,
            }
            yield f"data: {json.dumps(payload)}\n\n"

        return StreamingResponse(
            sse_gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    # ---- Stem Separation (4 Stems) ----------------------------------------

    @app.post("/api/stems/separate")
    async def stem_separate(
        file: Annotated[UploadFile, File()],
        user: dict[str, Any] = Depends(get_current_user),
    ):
        raw = await file.read()
        try:
            stereo, sr = await asyncio.to_thread(decode_audio_bytes, raw, 22050, False)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Không thể đọc file âm thanh: {exc}") from exc

        duration_s = len(stereo) / max(1, sr)
        plan = get_plan(user["plan_id"])
        if not _is_user_free(user) and duration_s > plan.max_audio_seconds:
            raise HTTPException(
                status_code=403,
                detail=f"Audio {duration_s:.0f}s vượt giới hạn {plan.max_audio_seconds}s của gói {plan.name}.",
            )

        charge = _charge_tokens_or_402(
            user,
            "stem_separate",
            {"duration_s": duration_s, "stems": 4},
            f"Tách 4 stems cho '{file.filename}' ({duration_s:.1f}s)",
        )

        stems = await asyncio.to_thread(separate_stems, stereo, sr)
        stem_payload = {
            name: base64.b64encode(encode_wav_bytes(pcm, sr)).decode("ascii")
            for name, pcm in stems.items()
        }
        return {
            "stems": stem_payload,
            "duration_s": round(duration_s, 2),
            "sample_rate": sr,
            "token_charge": charge,
        }

    # ---- DSP Audio Processing & Mastering ---------------------------------

    @app.post("/api/audio/process")
    async def process_audio(
        file: Annotated[UploadFile, File()],
        pitch_semitones: Annotated[float, Form()] = 0.0,
        tempo_factor: Annotated[float, Form()] = 1.0,
        eq_low_db: Annotated[float, Form()] = 0.0,
        eq_high_db: Annotated[float, Form()] = 0.0,
        reverb_mix: Annotated[float, Form()] = 0.0,
        delay_mix: Annotated[float, Form()] = 0.0,
        stereo_width: Annotated[float, Form()] = 1.0,
        compression: Annotated[float, Form()] = 0.25,
        normalize: Annotated[bool, Form()] = True,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        raw = await file.read()
        try:
            mono, sr = await asyncio.to_thread(decode_audio_bytes, raw, 22050, True)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Lỗi giải mã audio: {exc}") from exc

        duration_s = len(mono) / max(1, sr)
        active_effects = []
        if abs(pitch_semitones) > 0.05:
            active_effects.append("pitch")
        if abs(tempo_factor - 1.0) > 0.02:
            active_effects.append("tempo")
        if abs(eq_low_db) > 0.2 or abs(eq_high_db) > 0.2:
            active_effects.append("eq")
        if reverb_mix > 0.02:
            active_effects.append("reverb")
        if delay_mix > 0.02:
            active_effects.append("delay")
        if compression > 0.05:
            active_effects.append("compressor")

        charge = _charge_tokens_or_402(
            user,
            "audio_process",
            {"duration_s": duration_s, "effects": active_effects or ["master"]},
            f"Xử lý DSP & Mastering '{file.filename}' ({duration_s:.1f}s)",
        )

        effects = {
            "eq_low_db": eq_low_db,
            "eq_high_db": eq_high_db,
            "reverb_mix": reverb_mix,
            "delay_mix": delay_mix,
            "stereo_width": stereo_width,
            "compression": compression,
            "normalize": normalize,
        }
        wav_bytes, metrics = await asyncio.to_thread(
            process_audio_pitch_tempo,
            raw,
            pitch_semitones=pitch_semitones,
            tempo_factor=tempo_factor,
            effects=effects,
        )
        return {
            "audio_wav_b64": base64.b64encode(wav_bytes).decode("ascii"),
            "metrics": metrics,
            "token_charge": charge,
        }

    # ---- MIDI Algorithmic Processing & Synthesis Preview -------------------

    @app.post("/api/midi/process")
    async def process_midi(
        body: MidiProcessRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        notes = list(body.notes)
        if body.operation == "quantize":
            notes = quantize_notes(
                notes,
                bpm=body.bpm,
                subdivision=body.subdivision,
                strength=body.strength,
                swing=body.swing,
                fill_gaps_beats=body.fill_gaps,
                trim_leading_bars=body.trim_leading_bars,
                beats_per_bar=body.beats_per_bar,
            )
        elif body.operation == "humanize":
            notes = humanize_notes(notes, timing_jitter_ms=14.0, velocity_jitter=14)
        elif body.operation == "transpose":
            notes = transpose_notes(notes, body.semitones)
        elif body.operation == "snap_scale":
            notes = transpose_notes(notes, 0, snap_root=body.musical_key, snap_scale=body.scale_type)
        else:
            raise HTTPException(status_code=400, detail=f"Phép xử lý MIDI không hợp lệ: {body.operation}")
        return {"notes": notes}

    @app.post("/api/render-preview")
    async def render_preview(
        body: ExportArtifactRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        stereo = await asyncio.to_thread(
            synthesize_notes_to_stereo, body.notes, SAMPLE_RATE, body.track_settings
        )
        mastered = await asyncio.to_thread(
            apply_mastering_chain, stereo, SAMPLE_RATE, body.effects
        )
        metrics = analyze_audio_metrics(mastered, SAMPLE_RATE)
        wav_bytes = encode_wav_bytes(mastered, SAMPLE_RATE)
        return {
            "audio_wav_b64": base64.b64encode(wav_bytes).decode("ascii"),
            "metrics": metrics,
        }

    # ---- AI Music Composer & Copilot ---------------------------------------

    @app.post("/api/ai/compose")
    async def ai_compose(
        body: AiComposeRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        tracks_cnt = len(body.instruments) if body.instruments else 4
        charge = _charge_tokens_or_402(
            user,
            "ai_compose",
            {
                "bars": body.bars,
                "tracks_count": tracks_cnt,
                "complexity": body.complexity,
                "use_llm": body.use_llm,
            },
            f"AI Sáng tác nhạc ({body.bars} ô nhịp, {tracks_cnt} tracks)",
        )
        sys_cfg = db.get_system_settings()
        comp = await generate_ai_composition(
            prompt=body.prompt,
            genre=body.genre,
            bpm=body.bpm,
            musical_key=body.musical_key,
            scale_type=body.scale_type,
            bars=body.bars,
            beats_per_bar=body.beats_per_bar,
            instruments=body.instruments,
            complexity=body.complexity,
            use_llm=body.use_llm,
            gemini_api_key=body.gemini_api_key or sys_cfg.get("GEMINI_API_KEY"),
        )

        desired = body.project_name or comp["title"]
        tracks_meta = [
            {"instrument": inst, "volume": 0.9, "pan": 0.0, "muted": False, "solo": False}
            for inst in comp["instruments"]
        ]
        proj = db.save_project(
            user["id"],
            name=desired,
            bpm=comp["bpm"],
            beats_per_bar=comp["beats_per_bar"],
            musical_key=comp["musical_key"],
            scale_type=comp["scale_type"],
            duration_s=comp["duration_s"],
            notes=comp["notes"],
            tracks=tracks_meta,
            beat_grid={
                "bpm": comp["bpm"],
                "beats_per_bar": comp["beats_per_bar"],
                "first_downbeat": 0.0,
                "onset_delay": 0.0,
                "beat_subdivision": 4,
                "steady": True,
                "beats": None,
            },
            ai_prompt=body.prompt,
        )
        return {"composition": comp, "project": proj, "token_charge": charge}

    @app.post("/api/ai/copilot")
    async def ai_copilot(
        body: AiCopilotRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        charge = _charge_tokens_or_402(
            user,
            "ai_copilot",
            {"prompt_chars": len(body.question), "mode": body.mode},
            f"AI Copilot ({body.mode})",
        )
        advice = analyze_and_advise(
            body.notes,
            bpm=body.bpm,
            musical_key=body.musical_key,
            scale_type=body.scale_type,
            question=body.question,
        )
        return {**advice, "token_charge": charge}

    # ---- Multi-Format Export (with Collision-Free Naming + Token Billing) --

    @app.post("/api/export")
    async def export_artifact(
        body: ExportArtifactRequest,
        user: dict[str, Any] = Depends(get_current_user),
    ):
        fmt = body.format.lower().lstrip(".")
        if fmt == "mid":
            fmt = "midi"
        plan = get_plan(user["plan_id"])
        if not _is_user_free(user) and fmt not in plan.allowed_formats:
            raise HTTPException(
                status_code=403,
                detail=f"Xuất định dạng .{fmt} yêu cầu gói Creator Pro trở lên.",
            )

        notes = list(body.notes)
        if body.quantize and notes:
            notes = quantize_notes(
                notes,
                bpm=body.bpm,
                subdivision=body.subdivision,
                strength=body.strength,
                fill_gaps_beats=body.fill_gaps,
                trim_leading_bars=body.trim_leading_bars,
                beats_per_bar=body.beats_per_bar,
            )

        duration_s = max((float(n["end"]) for n in notes), default=10.0)
        tracks_cnt = max(1, len({n.get("instrument", "acoustic_piano") for n in notes}))

        charge = _charge_tokens_or_402(
            user,
            "export",
            {"format": fmt, "duration_s": duration_s, "tracks_count": tracks_cnt},
            f"Xuất file .{fmt.upper()} cho '{body.title}'",
            project_id=body.project_id,
        )

        ext = "mid" if fmt == "midi" else fmt
        existing_exports = db.list_export_filenames(user["id"])
        unique_filename = build_unique_export_filename(
            body.title, ext, existing_exports, include_timestamp=True
        )

        try:
            payload_bytes, media_type = await asyncio.to_thread(
                export_project_artifact,
                fmt,
                notes,
                title=body.title,
                composer=user["display_name"],
                bpm=body.bpm,
                beats_per_bar=body.beats_per_bar,
                musical_key=f"{body.musical_key} {body.scale_type}",
                track_settings=body.track_settings,
                effects=body.effects,
            )
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Lỗi xuất file .{ext}: {exc}") from exc

        db.record_export(
            user["id"],
            body.project_id,
            unique_filename,
            fmt,
            len(payload_bytes),
            charge["tokens_cost"],
        )

        return Response(
            content=payload_bytes,
            media_type=media_type,
            headers={
                "Content-Disposition": f'attachment; filename="{unique_filename}"',
                "X-Export-Filename": unique_filename,
                "X-Tokens-Cost": str(charge["tokens_cost"]),
                "X-Tokens-Balance": str(charge["balance_after"]),
            },
        )

    # ---- Admin Management Console (tranthanh071990qt@gmail.com) ------------

    @app.get("/api/admin/overview")
    async def admin_overview(admin: dict[str, Any] = Depends(require_admin)):
        return {
            "admin": admin,
            "users": db.admin_list_users(),
            "settings": db.get_system_settings(),
            "recent_jobs": db.list_api_jobs(admin["id"], limit=30),
        }

    @app.post("/api/admin/users/{target_id}/grant")
    async def admin_grant(
        target_id: str,
        body: AdminGrantRequest,
        _admin: dict[str, Any] = Depends(require_admin),
    ):
        updated = db.admin_grant_user(
            target_id,
            add_tokens=body.add_tokens,
            plan_id=body.plan_id,
            unlimited=body.unlimited,
        )
        return {"user": updated}

    @app.post("/api/admin/settings")
    async def admin_update_settings(
        body: AdminSettingsRequest,
        _admin: dict[str, Any] = Depends(require_admin),
    ):
        saved = db.set_system_settings(body.settings)
        return {"settings": saved}

    # Serve built Vite frontend if present (local full-stack mode)
    if WEB_DIST_DIR.is_dir():
        app.mount("/", StaticFiles(directory=WEB_DIST_DIR, html=True), name="web")

    return app


app = create_app()

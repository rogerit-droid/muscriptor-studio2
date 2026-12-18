"""End-to-end verification tests for MuScriptor Studio Pro (DAW, Suno, API.box, Admin Free, Vercel)."""

from __future__ import annotations

import io
import os
import sys
import tempfile
import zipfile
from pathlib import Path

# Use isolated temporary database for tests
_TMP_DB = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
_TMP_DB.close()
os.environ["MUSCRIPTOR_DB_PATH"] = _TMP_DB.name

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402
from api.index import app as vercel_app  # noqa: E402
from backend.naming import build_unique_export_filename, resolve_unique_name, slugify  # noqa: E402
from backend.server import app  # noqa: E402


def run_all_tests():
    assert vercel_app is app

    # 1. Test collision-free naming algorithms (Slug + Base36)
    assert slugify("Bản Nhạc Đà Lạt Mùa Đông!") == "ban-nhac-da-lat-mua-dong"
    assert slugify("東京の夜") .startswith("aurasonic-track-")
    n1, adj1 = resolve_unique_name("Lofi Chill", ["Lofi Chill", "lofi chill (2)"])
    assert adj1 and n1 == "Lofi Chill (3)", f"Got {n1}"
    f1 = build_unique_export_filename("Bài Hát Mới", "mp3", [])
    f2 = build_unique_export_filename("Bài Hát Mới", "mp3", [f1])
    assert f1 != f2 and f1.endswith(".mp3") and f2.endswith(".mp3")

    with TestClient(app) as client:
        # 2. Health & Catalog
        r = client.get("/api/health")
        assert r.status_code == 200
        assert r.json()["service"] == "AuraSonic Studio AI"
        cat = client.get("/api/catalog").json()
        assert len(cat["instruments"]) == 35
        assert len(cat["plans"]) == 3

        # 3. Owner/Admin account rogerchen (tranthanh071990pro@gmail.com) gets unlimited FREE tokens
        adm_reg = client.post(
            "/api/auth/register",
            json={
                "username": "rogerchen",
                "email": "tranthanh071990pro@gmail.com",
                "password": "AdminPassword123",
                "display_name": "rogerchen",
            },
        )
        assert adm_reg.status_code == 200, adm_reg.text
        adm_user = adm_reg.json()["user"]
        assert adm_user["is_admin"] is True
        assert adm_user["unlimited_tokens"] is True
        assert adm_user["plan_id"] == "studio"
        adm_headers = {"Authorization": f"Bearer {adm_reg.json()['token']}"}

        # Multilingual lyrics test (vi, en, ja, ko, zh)
        for lg in ("vi", "en", "ja", "ko", "zh"):
            lyr_lang = client.post(
                "/api/v1/music/lyrics",
                json={"topic": "Midnight City", "style": "Pop", "language": lg},
                headers=adm_headers,
            )
            assert lyr_lang.status_code == 200 and lyr_lang.json()["token_charge"]["tokens_cost"] == 0

        # Video Auto-Merger token & Slug+Base36 filename route
        vid_ch = client.post(
            "/api/v1/video/charge",
            json={"title": "AuraSonic Showreel", "segments": 3, "duration_s": 13, "format": "webm"},
            headers=adm_headers,
        )
        assert vid_ch.status_code == 200
        assert vid_ch.json()["filename"].endswith(".webm")
        assert vid_ch.json()["token_charge"]["tokens_cost"] == 0

        # Admin estimate shows 0 tokens
        est = client.post(
            "/api/tokens/estimate",
            json={"action": "suno_generate", "params": {"duration_s": 60}},
            headers=adm_headers,
        ).json()
        assert est["total_tokens"] == 0 and est["admin_free"] is True

        # 4. Suno.com features: Lyrics -> Song Generate -> Extend -> Cover -> Persona (0 token cost for Admin)
        lyr = client.post(
            "/api/v1/music/lyrics",
            json={"topic": "Đêm mưa phố cổ", "style": "V-Pop Ballad", "language": "vi"},
            headers=adm_headers,
        )
        assert lyr.status_code == 200, lyr.text
        assert lyr.json()["token_charge"]["tokens_cost"] == 0
        assert "[Chorus]" in lyr.json()["lyrics"]

        suno_gen = client.post(
            "/api/v1/music/generate",
            json={
                "prompt": "Bản ballad cảm xúc về thành phố về đêm",
                "title": "Đêm Thành Phố",
                "style": "V-Pop Ballad, Piano, Strings",
                "lyrics": lyr.json()["lyrics"],
                "custom_mode": True,
                "instrumental": True,  # Fast deterministic synthesis in offline test
                "model_version": "suno-v5",
                "duration_s": 20,
            },
            headers=adm_headers,
        )
        assert suno_gen.status_code == 200, suno_gen.text
        song = suno_gen.json()["song"]
        assert suno_gen.json()["token_charge"]["tokens_cost"] == 0
        assert len(song["audio_b64"]) > 1000
        assert "<svg" in song["cover_svg"]

        # Real WAV & MP3 download for Suno song
        for dl_fmt in ("wav", "mp3"):
            dl = client.post(
                "/api/v1/music/download",
                json={"audio_b64": song["audio_b64"], "title": song["title"], "format": dl_fmt},
                headers=adm_headers,
            )
            assert dl.status_code == 200, f"Song download {dl_fmt} failed: {dl.text}"
            assert len(dl.content) > 500

        ext = client.post(
            "/api/v1/music/extend",
            json={"song_id": song["id"], "extra_seconds": 16},
            headers=adm_headers,
        )
        assert ext.status_code == 200 and ext.json()["token_charge"]["tokens_cost"] == 0

        cov = client.post(
            "/api/v1/music/cover",
            json={"song_id": song["id"], "new_style": "EDM Synthwave 128 BPM", "vocal_gender": "instrumental"},
            headers=adm_headers,
        )
        assert cov.status_code == 200 and cov.json()["token_charge"]["tokens_cost"] == 0

        persona = client.post(
            "/api/personas",
            json={"name": "Thanh Ballad DNA", "style": "V-Pop Piano Ballad", "bpm": 76, "musical_key": "G"},
            headers=adm_headers,
        )
        assert persona.status_code == 200

        # 5. API.box Personal API Key + Playground + End-to-End Automation Pipeline
        key_res = client.post(
            "/api/keys",
            json={"name": "Vercel Personal Automation"},
            headers=adm_headers,
        )
        assert key_res.status_code == 200
        raw_api_key = key_res.json()["key"]["raw_key"]
        api_key_headers = {"X-API-Key": raw_api_key}

        pg = client.post(
            "/api/v1/playground/execute",
            json={
                "endpoint": "/api/ai/compose",
                "payload": {"prompt": "Lo-Fi chill 82 BPM", "bars": 8},
                "mode": "local",
            },
            headers=api_key_headers,
        )
        assert pg.status_code == 200, pg.text
        assert pg.json()["tokens_cost"] == 0

        pipe = client.post(
            "/api/v1/automation/pipeline",
            json={
                "topic": "Ánh sáng bình minh",
                "style": "Lo-Fi Chillhop",
                "instrumental": True,
                "export_formats": ["midi", "wav", "pdf", "musicxml", "json"],
                "split_stems": True,
            },
            headers=api_key_headers,
        )
        assert pipe.status_code == 200, pipe.text
        pipe_json = pipe.json()
        assert len(pipe_json["stems_generated"]) == 4
        assert len(pipe_json["exports"]) == 5
        assert pipe_json["token_charge"]["tokens_cost"] == 0

        # 6. Admin Console Overview & Grant
        adm_ov = client.get("/api/admin/overview", headers=adm_headers)
        assert adm_ov.status_code == 200
        assert len(adm_ov.json()["users"]) >= 1

        # 7. Standard User Registration + Token Deduction + Duplicate Name Check
        reg = client.post(
            "/api/auth/register",
            json={
                "username": "producer_test",
                "email": "producer@test.vn",
                "password": "StrongPassword123",
                "display_name": "Producer VN",
            },
        )
        assert reg.status_code == 200, reg.text
        user = reg.json()["user"]
        assert user["tokens_balance"] == 500
        assert user["is_admin"] is False
        headers = {"Authorization": f"Bearer {reg.json()['token']}"}

        # Standard user pays tokens when composing
        comp = client.post(
            "/api/ai/compose",
            json={
                "prompt": "Tạo bản Lofi chill nhẹ 85 BPM",
                "genre": "lofi",
                "bars": 8,
                "beats_per_bar": 4,
                "complexity": "standard",
                "project_name": "Đêm Mưa Sài Gòn",
            },
            headers=headers,
        )
        assert comp.status_code == 200, comp.text
        proj = comp.json()["project"]
        assert comp.json()["token_charge"]["tokens_cost"] > 0
        assert comp.json()["token_charge"]["balance_after"] < 500

        # Duplicate project -> auto-resolved to "Đêm Mưa Sài Gòn (2)"
        dup_proj = client.post(f"/api/projects/{proj['id']}/duplicate", headers=headers)
        assert dup_proj.status_code == 200
        assert dup_proj.json()["project"]["name"] == "Đêm Mưa Sài Gòn (2)"

        # Upgrade standard user to Studio Master to test all 11 export formats
        sub = client.post("/api/subscriptions/subscribe", json={"plan_id": "studio"}, headers=headers)
        assert sub.status_code == 200

        all_formats = ["midi", "wav", "mp3", "flac", "ogg", "m4a", "musicxml", "pdf", "json", "jsonl", "zip"]
        wav_sample = b""
        for fmt in all_formats:
            ex = client.post(
                "/api/export",
                json={
                    "project_id": proj["id"],
                    "title": proj["name"],
                    "format": fmt,
                    "bpm": proj["bpm"],
                    "beats_per_bar": 4,
                    "musical_key": proj["musical_key"],
                    "scale_type": proj["scale_type"],
                    "notes": proj["notes"][:24],
                    "track_settings": {},
                    "effects": {"normalize": True},
                },
                headers=headers,
            )
            assert ex.status_code == 200, f"Export {fmt} failed: {ex.text}"
            assert len(ex.content) > 100
            if fmt == "wav":
                wav_sample = ex.content
            if fmt == "zip":
                with zipfile.ZipFile(io.BytesIO(ex.content)) as zf:
                    assert "full_mix.mid" in zf.namelist()
                    assert "full_score.pdf" in zf.namelist()

        # 8. Audio-to-MIDI SSE Transcription & 4-Stem Separation
        tr = client.post(
            "/api/transcribe",
            files={"file": ("test.wav", wav_sample, "audio/wav")},
            data={"model_size": "small"},
            headers=headers,
        )
        assert tr.status_code == 200 and "transcription_complete" in tr.text

        st = client.post(
            "/api/stems/separate",
            files={"file": ("test.wav", wav_sample, "audio/wav")},
            headers=headers,
        )
        assert st.status_code == 200
        assert set(st.json()["stems"].keys()) == {"vocals", "drums", "bass", "other"}

    os.unlink(_TMP_DB.name)
    print("ALL END-TO-END TESTS (ADMIN FREE + SUNO + API.BOX + VERCEL + 11 FORMATS) PASSED!")


if __name__ == "__main__":
    run_all_tests()

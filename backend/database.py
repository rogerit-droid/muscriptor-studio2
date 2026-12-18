"""SQLite persistence layer: accounts, sessions, admin unlimited tokens, API keys, personas, songs, jobs, projects & exports."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import threading
import uuid

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:  # SQLite-only local environments may omit the PostgreSQL driver
    psycopg = None
    dict_row = None
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from backend.naming import generate_base36_tag, resolve_unique_name, slugify
from backend.pricing import TOKEN_PACKS, get_plan

ADMIN_EMAILS = {
    "tranthanh071990pro@gmail.com",
    "tranthanh071990qt@gmail.com",
}


def _resolve_db_path() -> Path:
    env_path = os.environ.get("MUSCRIPTOR_DB_PATH")
    if env_path:
        return Path(env_path)
    # On Vercel or read-only deployments, SQLite must live in /tmp
    if os.environ.get("VERCEL") or os.environ.get("AWS_LAMBDA_FUNCTION_NAME"):
        return Path("/tmp/muscriptor_studio.db")
    local_dir = Path(__file__).resolve().parent.parent / "data"
    try:
        local_dir.mkdir(parents=True, exist_ok=True)
        probe = local_dir / ".write_probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return local_dir / "studio.db"
    except Exception:
        return Path("/tmp/muscriptor_studio.db")


DB_PATH = _resolve_db_path()
SESSION_SECRET = os.environ.get(
    "MUSCRIPTOR_SESSION_SECRET", "muscriptor-studio-local-secret-key-2026"
).encode("utf-8")

_WRITE_LOCK = threading.Lock()


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _utc_iso(dt: datetime | None = None) -> str:
    return (dt or _utc_now()).isoformat()


def is_admin_email(email: str | None) -> bool:
    return (email or "").strip().lower() in ADMIN_EMAILS


def hash_password(password: str) -> str:
    """Hash password with PBKDF2-HMAC-SHA256 and a random 16-byte salt."""
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 200_000)
    return f"pbkdf2_sha256$200000${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, iters_s, salt_hex, dk_hex = stored_hash.split("$")
        if algo != "pbkdf2_sha256":
            return False
        iters = int(iters_s)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _hash_token(token: str) -> str:
    return hmac.new(SESSION_SECRET, token.encode("utf-8"), hashlib.sha256).hexdigest()


class _PostgresConnection:
    """Small DB-API compatibility layer for the existing qmark-based SQL code."""

    def __init__(self, conn):
        self._conn = conn

    def execute(self, sql: str, params=()):
        # Existing application queries use SQLite's qmark placeholders.
        return self._conn.execute(sql.replace("?", "%s"), params or ())

    def executescript(self, script: str):
        # The schema script contains ordinary DDL statements separated by semicolons.
        for statement in script.split(";"):
            statement = statement.strip()
            if statement:
                self._conn.execute(statement)

    def commit(self):
        self._conn.commit()

    def close(self):
        self._conn.close()


@contextmanager
def get_conn():
    database_url = (os.environ.get("MUSCRIPTOR_POSTGRES_URL") or os.environ.get("DATABASE_URL", "")).strip()
    backend = os.environ.get("MUSCRIPTOR_DATABASE_BACKEND", "postgres").strip().lower()
    if database_url and backend == "postgres":
        if psycopg is None:
            raise RuntimeError("DATABASE_URL is set but psycopg is not installed")
        # Supabase Transaction Pooler: disable prepared statements for port 6543.
        raw = psycopg.connect(
            database_url,
            row_factory=dict_row,
            prepare_threshold=None,
            connect_timeout=10,
        )
        conn = _PostgresConnection(raw)
        try:
            yield conn
        finally:
            conn.close()
        return

    # Keep SQLite for local development and isolated unit tests.
    db_path = _resolve_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        yield conn
    finally:
        conn.close()


def init_db() -> None:
    with _WRITE_LOCK, get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT UNIQUE NOT NULL,
                email TEXT UNIQUE NOT NULL,
                firebase_uid TEXT UNIQUE,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                plan_id TEXT NOT NULL DEFAULT 'free',
                tokens_balance INTEGER NOT NULL DEFAULT 500,
                tokens_monthly_quota INTEGER NOT NULL DEFAULT 500,
                is_admin INTEGER NOT NULL DEFAULT 0,
                unlimited_tokens INTEGER NOT NULL DEFAULT 0,
                subscription_status TEXT NOT NULL DEFAULT 'active',
                subscription_expires_at TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS api_keys (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                key_prefix TEXT NOT NULL,
                key_hash TEXT UNIQUE NOT NULL,
                last_used_at TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS token_transactions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                action_type TEXT NOT NULL,
                description TEXT NOT NULL,
                workload_json TEXT NOT NULL,
                tokens_delta INTEGER NOT NULL,
                balance_before INTEGER NOT NULL,
                balance_after INTEGER NOT NULL,
                project_id TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                slug TEXT NOT NULL,
                bpm REAL NOT NULL DEFAULT 120.0,
                beats_per_bar INTEGER NOT NULL DEFAULT 4,
                musical_key TEXT NOT NULL DEFAULT 'C',
                scale_type TEXT NOT NULL DEFAULT 'major',
                duration_s REAL NOT NULL DEFAULT 16.0,
                notes_json TEXT NOT NULL DEFAULT '[]',
                tracks_json TEXT NOT NULL DEFAULT '[]',
                beat_grid_json TEXT,
                effects_json TEXT NOT NULL DEFAULT '{}',
                ai_prompt TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_user_name_nocase
                ON projects (user_id, LOWER(name));

            CREATE TABLE IF NOT EXISTS songs (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                project_id TEXT,
                title TEXT NOT NULL,
                style TEXT NOT NULL,
                lyrics TEXT NOT NULL DEFAULT '',
                vocal_gender TEXT NOT NULL DEFAULT 'female',
                model_version TEXT NOT NULL DEFAULT 'suno-v5',
                bpm REAL NOT NULL DEFAULT 110.0,
                musical_key TEXT NOT NULL DEFAULT 'C',
                duration_s REAL NOT NULL DEFAULT 30.0,
                audio_b64 TEXT NOT NULL DEFAULT '',
                cover_svg TEXT NOT NULL DEFAULT '',
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS personas (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                style TEXT NOT NULL,
                vocal_gender TEXT NOT NULL DEFAULT 'female',
                bpm REAL NOT NULL DEFAULT 110.0,
                musical_key TEXT NOT NULL DEFAULT 'C',
                instruments_json TEXT NOT NULL DEFAULT '[]',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS api_jobs (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                endpoint TEXT NOT NULL,
                status TEXT NOT NULL,
                request_json TEXT NOT NULL,
                response_json TEXT NOT NULL,
                latency_ms INTEGER NOT NULL DEFAULT 0,
                tokens_cost INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS system_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS export_history (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                project_id TEXT,
                filename TEXT NOT NULL,
                format TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                tokens_cost INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )

        # Safe column migration if upgrading existing local DB
        if isinstance(conn, _PostgresConnection):
            cols = {
                r["column_name"]
                for r in conn.execute(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = current_schema() AND table_name = 'users'"
                ).fetchall()
            }
        else:
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "firebase_uid" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN firebase_uid TEXT")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid)")
        if "is_admin" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0")
        if "unlimited_tokens" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN unlimited_tokens INTEGER NOT NULL DEFAULT 0")

        # Auto-elevate any existing admin email
        for adm in ADMIN_EMAILS:
            conn.execute(
                """
                UPDATE users
                SET is_admin = 1, unlimited_tokens = 1, plan_id = 'studio',
                    tokens_balance = 999999999, tokens_monthly_quota = 999999999
                WHERE LOWER(email) = LOWER(?)
                """,
                (adm,),
            )

        conn.commit()


def _user_dict(row: Any | None) -> dict[str, Any] | None:
    if row is None:
        return None
    d = dict(row)
    d.pop("password_hash", None)
    d["is_admin"] = bool(d.get("is_admin")) or is_admin_email(d.get("email"))
    d["unlimited_tokens"] = bool(d.get("unlimited_tokens")) or d["is_admin"]
    if d["unlimited_tokens"]:
        d["plan_id"] = "studio"
        d["tokens_balance"] = 999_999_999
    return d


def username_exists(username: str) -> bool:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)", (username.strip(),)
        ).fetchone()
        return row is not None


def create_user(
    username: str,
    email: str,
    password: str,
    display_name: str | None = None,
    plan_id: str = "free",
) -> dict[str, Any]:
    mail = email.strip().lower()
    admin_flag = is_admin_email(mail)
    plan = get_plan("studio" if admin_flag else plan_id)
    user_id = str(uuid.uuid4())
    now = _utc_iso()
    expires = _utc_iso(_utc_now() + timedelta(days=3650 if admin_flag else 30))
    pw_hash = hash_password(password)
    uname = username.strip()
    dname = (display_name or uname).strip()
    init_tokens = 999_999_999 if admin_flag else plan.monthly_tokens

    with _WRITE_LOCK, get_conn() as conn:
        conn.execute(
            """
            INSERT INTO users (
                id, username, email, display_name, password_hash,
                plan_id, tokens_balance, tokens_monthly_quota,
                is_admin, unlimited_tokens,
                subscription_status, subscription_expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
            """,
            (
                user_id,
                uname,
                mail,
                dname,
                pw_hash,
                plan.id,
                init_tokens,
                init_tokens,
                1 if admin_flag else 0,
                1 if admin_flag else 0,
                expires,
                now,
            ),
        )
        conn.execute(
            """
            INSERT INTO token_transactions (
                id, user_id, action_type, description, workload_json,
                tokens_delta, balance_before, balance_after, project_id, created_at
            ) VALUES (?, ?, 'grant_signup', ?, ?, ?, 0, ?, NULL, ?)
            """,
            (
                str(uuid.uuid4()),
                user_id,
                (
                    "Kích hoạt tài khoản Admin — Token miễn phí vĩnh viễn"
                    if admin_flag
                    else f"Cấp {init_tokens} token khởi tạo gói {plan.name}"
                ),
                json.dumps({"plan": plan.id, "is_admin": admin_flag}),
                init_tokens,
                init_tokens,
                now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return _user_dict(row)  # type: ignore[return-value]


def authenticate_user(identifier: str, password: str) -> dict[str, Any] | None:
    ident = identifier.strip()
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)",
            (ident, ident),
        ).fetchone()
        if row is None or not verify_password(password, row["password_hash"]):
            return None
        # Ensure admin privileges stay synchronized on login
        if is_admin_email(row["email"]) and (not row["is_admin"] or not row["unlimited_tokens"]):
            conn.execute(
                """
                UPDATE users
                SET is_admin = 1, unlimited_tokens = 1, plan_id = 'studio',
                    tokens_balance = 999999999, tokens_monthly_quota = 999999999
                WHERE id = ?
                """,
                (row["id"],),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
    return _user_dict(row)


def create_session(user_id: str, days: int = 14) -> str:
    raw_token = secrets.token_urlsafe(32)
    token_hash = _hash_token(raw_token)
    now = _utc_now()
    expires = now + timedelta(days=days)
    with _WRITE_LOCK, get_conn() as conn:
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
            (token_hash, user_id, _utc_iso(expires), _utc_iso(now)),
        )
        conn.commit()
    return raw_token



def get_user_by_firebase_uid(firebase_uid: str) -> dict[str, Any] | None:
    uid = firebase_uid.strip()
    if not uid:
        return None
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE firebase_uid = ?", (uid,)).fetchone()
    return _user_dict(row)


def link_firebase_uid(user_id: str, firebase_uid: str, firebase_email: str) -> dict[str, Any]:
    """Link a verified Firebase identity to an existing account without changing wallet/plan/admin fields."""
    uid = firebase_uid.strip()
    mail = firebase_email.strip().lower()
    if not uid or not mail:
        raise ValueError("Firebase UID and email are required")
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise ValueError("User not found")
        if (row["email"] or "").strip().lower() != mail:
            raise ValueError("Firebase email does not match the existing account email")
        owner = conn.execute("SELECT id FROM users WHERE firebase_uid = ?", (uid,)).fetchone()
        if owner is not None and owner["id"] != user_id:
            raise ValueError("This Firebase account is already linked to another user")
        existing_uid = row["firebase_uid"]
        if existing_uid and existing_uid != uid:
            raise ValueError("This user is already linked to a different Firebase account")
        conn.execute("UPDATE users SET firebase_uid = ? WHERE id = ?", (uid, user_id))
        conn.commit()
        linked = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return _user_dict(linked)  # type: ignore[return-value]


def get_user_by_session(raw_token: str | None) -> dict[str, Any] | None:
    if not raw_token:
        return None
    token_hash = _hash_token(raw_token)
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT u.* FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ? AND s.expires_at > ?
            """,
            (token_hash, _utc_iso()),
        ).fetchone()
    return _user_dict(row)


def delete_session(raw_token: str | None) -> None:
    if not raw_token:
        return
    with _WRITE_LOCK, get_conn() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(raw_token),))
        conn.commit()


def update_password(user_id: str, current_password: str, new_password: str) -> bool:
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None or not verify_password(current_password, row["password_hash"]):
            return False
        conn.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            (hash_password(new_password), user_id),
        )
        conn.commit()
        return True


# ---- Personal API Keys (for API.box style automation) -----------------------


def create_api_key(user_id: str, name: str) -> dict[str, Any]:
    raw_key = f"ms_live_{secrets.token_urlsafe(24)}"
    key_hash = _hash_token(raw_key)
    key_prefix = raw_key[:15] + "..."
    kid = str(uuid.uuid4())
    now = _utc_iso()
    with _WRITE_LOCK, get_conn() as conn:
        conn.execute(
            "INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (kid, user_id, name.strip() or "Automation Key", key_prefix, key_hash, now),
        )
        conn.commit()
    return {"id": kid, "name": name, "key_prefix": key_prefix, "raw_key": raw_key, "created_at": now}


def list_api_keys(user_id: str) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, name, key_prefix, last_used_at, created_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def delete_api_key(user_id: str, key_id: str) -> bool:
    with _WRITE_LOCK, get_conn() as conn:
        cur = conn.execute("DELETE FROM api_keys WHERE id = ? AND user_id = ?", (key_id, user_id))
        conn.commit()
        return cur.rowcount > 0


def get_user_by_api_key(raw_key: str | None) -> dict[str, Any] | None:
    if not raw_key or not raw_key.startswith("ms_live_"):
        return None
    key_hash = _hash_token(raw_key.strip())
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute(
            """
            SELECT u.*, k.id AS _kid FROM api_keys k
            JOIN users u ON u.id = k.user_id
            WHERE k.key_hash = ?
            """,
            (key_hash,),
        ).fetchone()
        if row is None:
            return None
        conn.execute("UPDATE api_keys SET last_used_at = ? WHERE id = ?", (_utc_iso(), row["_kid"]))
        conn.commit()
    return _user_dict(row)


# ---- Atomic Token Deduction (Admin = 0 Tokens Forever) -----------------------


def deduct_tokens(
    user_id: str,
    amount: int,
    action_type: str,
    description: str,
    workload: dict[str, Any],
    project_id: str | None = None,
) -> tuple[bool, dict[str, Any]]:
    """Atomically verify balance >= amount and deduct tokens; Admin/unlimited accounts pay 0."""
    amount = max(0, int(amount))
    now = _utc_iso()
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute(
            "SELECT email, tokens_balance, is_admin, unlimited_tokens FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        if row is None:
            return False, {"error": "User not found"}

        is_free_admin = (
            bool(row["is_admin"])
            or bool(row["unlimited_tokens"])
            or is_admin_email(row["email"])
        )
        before = int(row["tokens_balance"])

        if is_free_admin:
            tx_id = str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO token_transactions (
                    id, user_id, action_type, description, workload_json,
                    tokens_delta, balance_before, balance_after, project_id, created_at
                ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
                """,
                (
                    tx_id,
                    user_id,
                    action_type,
                    f"[ADMIN FREE] {description}",
                    json.dumps({**workload, "waived_tokens": amount}, ensure_ascii=False),
                    before,
                    before,
                    project_id,
                    now,
                ),
            )
            conn.commit()
            return True, {
                "transaction_id": tx_id,
                "tokens_cost": 0,
                "waived_tokens": amount,
                "balance_before": before,
                "balance_after": before,
                "admin_free": True,
            }

        if before < amount:
            return False, {
                "error": "insufficient_tokens",
                "required": amount,
                "balance": before,
            }
        cur = conn.execute(
            "UPDATE users SET tokens_balance = tokens_balance - ? WHERE id = ? AND tokens_balance >= ?",
            (amount, user_id, amount),
        )
        if cur.rowcount == 0:
            conn.rollback()
            return False, {"error": "insufficient_tokens", "required": amount, "balance": before}

        after = before - amount
        tx_id = str(uuid.uuid4())
        conn.execute(
            """
            INSERT INTO token_transactions (
                id, user_id, action_type, description, workload_json,
                tokens_delta, balance_before, balance_after, project_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tx_id,
                user_id,
                action_type,
                description,
                json.dumps(workload, ensure_ascii=False),
                -amount,
                before,
                after,
                project_id,
                now,
            ),
        )
        conn.commit()
        return True, {
            "transaction_id": tx_id,
            "tokens_cost": amount,
            "balance_before": before,
            "balance_after": after,
            "admin_free": False,
        }



def refund_tokens(
    user_id: str,
    amount: int,
    description: str,
    workload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Refund a previously charged generation when the upstream provider fails."""
    amount = max(0, int(amount))
    now = _utc_iso()
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute("SELECT tokens_balance FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise ValueError("User not found")
        before = int(row["tokens_balance"])
        after = before + amount
        conn.execute("UPDATE users SET tokens_balance = ? WHERE id = ?", (after, user_id))
        conn.execute(
            """
            INSERT INTO token_transactions (
                id, user_id, action_type, description, workload_json,
                tokens_delta, balance_before, balance_after, project_id, created_at
            ) VALUES (?, ?, 'refund', ?, ?, ?, ?, ?, NULL, ?)
            """,
            (
                str(uuid.uuid4()),
                user_id,
                description,
                json.dumps(workload or {}, ensure_ascii=False),
                amount,
                before,
                after,
                now,
            ),
        )
        conn.commit()
    return {"tokens_refunded": amount, "balance_after": after}


def subscribe_plan(user_id: str, plan_id: str) -> dict[str, Any]:
    plan = get_plan(plan_id)
    now = _utc_now()
    expires = now + timedelta(days=30)
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute("SELECT tokens_balance FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise ValueError("User not found")
        before = int(row["tokens_balance"])
        added = plan.monthly_tokens
        after = before + added
        conn.execute(
            """
            UPDATE users
            SET plan_id = ?, tokens_balance = ?, tokens_monthly_quota = ?,
                subscription_status = 'active', subscription_expires_at = ?
            WHERE id = ?
            """,
            (plan.id, after, plan.monthly_tokens, _utc_iso(expires), user_id),
        )
        conn.execute(
            """
            INSERT INTO token_transactions (
                id, user_id, action_type, description, workload_json,
                tokens_delta, balance_before, balance_after, project_id, created_at
            ) VALUES (?, ?, 'subscription', ?, ?, ?, ?, ?, NULL, ?)
            """,
            (
                str(uuid.uuid4()),
                user_id,
                f"Đăng ký / Gia hạn gói {plan.name} (+{added:,} tokens)",
                json.dumps({"plan_id": plan.id, "price_vnd": plan.price_vnd}),
                added,
                before,
                after,
                _utc_iso(now),
            ),
        )
        conn.commit()
        user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return _user_dict(user_row)  # type: ignore[return-value]


def topup_tokens(user_id: str, pack_id: str) -> dict[str, Any]:
    if pack_id not in TOKEN_PACKS:
        raise ValueError(f"Unknown token pack: {pack_id}")
    pack = TOKEN_PACKS[pack_id]
    now = _utc_iso()
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute("SELECT tokens_balance FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise ValueError("User not found")
        before = int(row["tokens_balance"])
        after = before + pack.tokens
        conn.execute("UPDATE users SET tokens_balance = ? WHERE id = ?", (after, user_id))
        conn.execute(
            """
            INSERT INTO token_transactions (
                id, user_id, action_type, description, workload_json,
                tokens_delta, balance_before, balance_after, project_id, created_at
            ) VALUES (?, ?, 'topup', ?, ?, ?, ?, ?, NULL, ?)
            """,
            (
                str(uuid.uuid4()),
                user_id,
                f"Nạp {pack.name} (+{pack.tokens:,} tokens)",
                json.dumps({"pack_id": pack.id, "price_vnd": pack.price_vnd}),
                pack.tokens,
                before,
                after,
                now,
            ),
        )
        conn.commit()
        user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return _user_dict(user_row)  # type: ignore[return-value]


def list_token_transactions(user_id: str, limit: int = 60) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM token_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["workload"] = json.loads(d.pop("workload_json"))
        except Exception:
            d["workload"] = {}
        out.append(d)
    return out


# ---- Admin & System Settings -------------------------------------------------


def admin_list_users() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY created_at DESC").fetchall()
    return [_user_dict(r) for r in rows if r is not None]  # type: ignore[misc]


def admin_grant_user(
    target_user_id: str,
    *,
    add_tokens: int = 0,
    plan_id: str | None = None,
    unlimited: bool | None = None,
) -> dict[str, Any]:
    with _WRITE_LOCK, get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (target_user_id,)).fetchone()
        if row is None:
            raise ValueError("User not found")
        before = int(row["tokens_balance"])
        after = before + max(0, int(add_tokens))
        new_plan = plan_id if plan_id in ("free", "creator", "studio") else row["plan_id"]
        new_unlim = int(unlimited) if unlimited is not None else row["unlimited_tokens"]
        conn.execute(
            "UPDATE users SET tokens_balance = ?, plan_id = ?, unlimited_tokens = ? WHERE id = ?",
            (after, new_plan, new_unlim, target_user_id),
        )
        if add_tokens > 0:
            conn.execute(
                """
                INSERT INTO token_transactions (
                    id, user_id, action_type, description, workload_json,
                    tokens_delta, balance_before, balance_after, project_id, created_at
                ) VALUES (?, ?, 'admin_grant', ?, '{}', ?, ?, ?, NULL, ?)
                """,
                (
                    str(uuid.uuid4()),
                    target_user_id,
                    f"Admin cấp +{add_tokens:,} tokens",
                    add_tokens,
                    before,
                    after,
                    _utc_iso(),
                ),
            )
        conn.commit()
        updated = conn.execute("SELECT * FROM users WHERE id = ?", (target_user_id,)).fetchone()
        return _user_dict(updated)  # type: ignore[return-value]


def get_system_settings() -> dict[str, str]:
    with get_conn() as conn:
        rows = conn.execute("SELECT key, value FROM system_settings").fetchall()
    return {r["key"]: r["value"] for r in rows}


def set_system_settings(updates: dict[str, str]) -> dict[str, str]:
    now = _utc_iso()
    with _WRITE_LOCK, get_conn() as conn:
        for k, v in updates.items():
            conn.execute(
                """
                INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (k, str(v), now),
            )
        conn.commit()
    return get_system_settings()


# ---- Suno Songs, Personas & API Jobs ----------------------------------------


def save_song(
    user_id: str,
    *,
    project_id: str | None,
    title: str,
    style: str,
    lyrics: str,
    vocal_gender: str,
    model_version: str,
    bpm: float,
    musical_key: str,
    duration_s: float,
    audio_b64: str,
    cover_svg: str,
    metadata: dict[str, Any],
) -> dict[str, Any]:
    sid = str(uuid.uuid4())
    now = _utc_iso()
    with _WRITE_LOCK, get_conn() as conn:
        existing = [r["title"] for r in conn.execute("SELECT title FROM songs WHERE user_id = ?", (user_id,)).fetchall()]
        unique_title, _ = resolve_unique_name(title, existing, fallback="Untitled Song")
        conn.execute(
            """
            INSERT INTO songs (
                id, user_id, project_id, title, style, lyrics, vocal_gender,
                model_version, bpm, musical_key, duration_s, audio_b64,
                cover_svg, metadata_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sid,
                user_id,
                project_id,
                unique_title,
                style,
                lyrics,
                vocal_gender,
                model_version,
                float(bpm),
                musical_key,
                float(duration_s),
                audio_b64,
                cover_svg,
                json.dumps(metadata, ensure_ascii=False),
                now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM songs WHERE id = ?", (sid,)).fetchone()
    d = dict(row)
    d["metadata"] = json.loads(d.pop("metadata_json") or "{}")
    return d


def list_songs(user_id: str, limit: int = 30) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM songs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["metadata"] = json.loads(d.pop("metadata_json") or "{}")
        out.append(d)
    return out


def get_song(user_id: str, song_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM songs WHERE id = ? AND user_id = ?", (song_id, user_id)).fetchone()
    if row is None:
        return None
    d = dict(row)
    d["metadata"] = json.loads(d.pop("metadata_json") or "{}")
    return d


def save_persona(
    user_id: str,
    *,
    name: str,
    style: str,
    vocal_gender: str,
    bpm: float,
    musical_key: str,
    instruments: list[str],
    description: str = "",
) -> dict[str, Any]:
    pid = str(uuid.uuid4())
    now = _utc_iso()
    with _WRITE_LOCK, get_conn() as conn:
        existing = [r["name"] for r in conn.execute("SELECT name FROM personas WHERE user_id = ?", (user_id,)).fetchall()]
        unique_name, _ = resolve_unique_name(name, existing, fallback="Studio Persona")
        conn.execute(
            """
            INSERT INTO personas (
                id, user_id, name, style, vocal_gender, bpm, musical_key,
                instruments_json, description, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pid,
                user_id,
                unique_name,
                style,
                vocal_gender,
                float(bpm),
                musical_key,
                json.dumps(instruments),
                description,
                now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM personas WHERE id = ?", (pid,)).fetchone()
    d = dict(row)
    d["instruments"] = json.loads(d.pop("instruments_json") or "[]")
    return d


def list_personas(user_id: str) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM personas WHERE user_id = ? ORDER BY created_at DESC", (user_id,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["instruments"] = json.loads(d.pop("instruments_json") or "[]")
        out.append(d)
    return out


def record_api_job(
    user_id: str,
    endpoint: str,
    status: str,
    request_payload: dict[str, Any],
    response_payload: dict[str, Any],
    latency_ms: int,
    tokens_cost: int,
) -> dict[str, Any]:
    jid = f"job_{secrets.token_hex(6)}"
    now = _utc_iso()
    with _WRITE_LOCK, get_conn() as conn:
        conn.execute(
            """
            INSERT INTO api_jobs (
                id, user_id, endpoint, status, request_json, response_json,
                latency_ms, tokens_cost, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                jid,
                user_id,
                endpoint,
                status,
                json.dumps(request_payload, ensure_ascii=False),
                json.dumps(response_payload, ensure_ascii=False)[:32000],
                int(latency_ms),
                int(tokens_cost),
                now,
            ),
        )
        conn.commit()
    return {
        "job_id": jid,
        "endpoint": endpoint,
        "status": status,
        "latency_ms": latency_ms,
        "tokens_cost": tokens_cost,
        "created_at": now,
    }


def list_api_jobs(user_id: str, limit: int = 30) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, endpoint, status, latency_ms, tokens_cost, created_at, response_json FROM api_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["response"] = json.loads(d.pop("response_json") or "{}")
        except Exception:
            d["response"] = {}
        out.append(d)
    return out


# ---- Projects CRUD with Collision-Free Naming --------------------------------


def list_projects(user_id: str) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT id, user_id, name, slug, bpm, beats_per_bar, musical_key,
                   scale_type, duration_s, ai_prompt, created_at, updated_at,
                   notes_json, tracks_json
            FROM projects
            WHERE user_id = ?
            ORDER BY updated_at DESC
            """,
            (user_id,),
        ).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        notes = json.loads(d.pop("notes_json") or "[]")
        tracks = json.loads(d.pop("tracks_json") or "[]")
        d["note_count"] = len(notes)
        d["track_count"] = len(tracks)
        result.append(d)
    return result


def get_project(user_id: str, project_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM projects WHERE id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
    if row is None:
        return None
    d = dict(row)
    d["notes"] = json.loads(d.pop("notes_json") or "[]")
    d["tracks"] = json.loads(d.pop("tracks_json") or "[]")
    d["beat_grid"] = json.loads(d.pop("beat_grid_json")) if d.get("beat_grid_json") else None
    d["effects"] = json.loads(d.pop("effects_json") or "{}")
    return d


def preview_unique_project_name(user_id: str, desired_name: str, exclude_id: str | None = None) -> dict[str, Any]:
    with get_conn() as conn:
        if exclude_id:
            rows = conn.execute(
                "SELECT name FROM projects WHERE user_id = ? AND id != ?",
                (user_id, exclude_id),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT name FROM projects WHERE user_id = ?", (user_id,)
            ).fetchall()
    existing = [r["name"] for r in rows]
    resolved, adjusted = resolve_unique_name(desired_name, existing)
    return {
        "desired": desired_name,
        "resolved": resolved,
        "slug": slugify(resolved),
        "base36_tag": generate_base36_tag(resolved),
        "adjusted": adjusted,
    }


def save_project(
    user_id: str,
    *,
    project_id: str | None = None,
    name: str = "Untitled Track",
    bpm: float = 120.0,
    beats_per_bar: int = 4,
    musical_key: str = "C",
    scale_type: str = "major",
    duration_s: float = 16.0,
    notes: list[dict[str, Any]] | None = None,
    tracks: list[dict[str, Any]] | None = None,
    beat_grid: dict[str, Any] | None = None,
    effects: dict[str, Any] | None = None,
    ai_prompt: str = "",
) -> dict[str, Any]:
    now = _utc_iso()
    notes_str = json.dumps(notes or [])
    tracks_str = json.dumps(tracks or [])
    grid_str = json.dumps(beat_grid) if beat_grid is not None else None
    eff_str = json.dumps(effects or {})

    with _WRITE_LOCK, get_conn() as conn:
        if project_id:
            existing_row = conn.execute(
                "SELECT id FROM projects WHERE id = ? AND user_id = ?",
                (project_id, user_id),
            ).fetchone()
        else:
            existing_row = None

        exclude = project_id if existing_row else None
        other_rows = conn.execute(
            "SELECT name FROM projects WHERE user_id = ?" + (" AND id != ?" if exclude else ""),
            (user_id, exclude) if exclude else (user_id,),
        ).fetchall()
        unique_name, _ = resolve_unique_name(name, [r["name"] for r in other_rows])
        unique_slug = slugify(unique_name)

        if existing_row:
            conn.execute(
                """
                UPDATE projects
                SET name = ?, slug = ?, bpm = ?, beats_per_bar = ?, musical_key = ?,
                    scale_type = ?, duration_s = ?, notes_json = ?, tracks_json = ?,
                    beat_grid_json = ?, effects_json = ?, ai_prompt = ?, updated_at = ?
                WHERE id = ? AND user_id = ?
                """,
                (
                    unique_name,
                    unique_slug,
                    float(bpm),
                    int(beats_per_bar),
                    musical_key,
                    scale_type,
                    float(duration_s),
                    notes_str,
                    tracks_str,
                    grid_str,
                    eff_str,
                    ai_prompt,
                    now,
                    project_id,
                    user_id,
                ),
            )
            pid = project_id
        else:
            pid = str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO projects (
                    id, user_id, name, slug, bpm, beats_per_bar, musical_key,
                    scale_type, duration_s, notes_json, tracks_json,
                    beat_grid_json, effects_json, ai_prompt, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pid,
                    user_id,
                    unique_name,
                    unique_slug,
                    float(bpm),
                    int(beats_per_bar),
                    musical_key,
                    scale_type,
                    float(duration_s),
                    notes_str,
                    tracks_str,
                    grid_str,
                    eff_str,
                    ai_prompt,
                    now,
                    now,
                ),
            )
        conn.commit()
    return get_project(user_id, pid)  # type: ignore[return-value]


def delete_project(user_id: str, project_id: str) -> bool:
    with _WRITE_LOCK, get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM projects WHERE id = ? AND user_id = ?", (project_id, user_id)
        )
        conn.commit()
        return cur.rowcount > 0


def list_export_filenames(user_id: str) -> list[str]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT filename FROM export_history WHERE user_id = ?", (user_id,)
        ).fetchall()
        return [r["filename"] for r in rows]


def record_export(
    user_id: str,
    project_id: str | None,
    filename: str,
    fmt: str,
    file_size: int,
    tokens_cost: int,
) -> None:
    with _WRITE_LOCK, get_conn() as conn:
        conn.execute(
            """
            INSERT INTO export_history (
                id, user_id, project_id, filename, format, file_size, tokens_cost, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (str(uuid.uuid4()), user_id, project_id, filename, fmt, file_size, tokens_cost, _utc_iso()),
        )
        conn.commit()


def list_export_history(user_id: str, limit: int = 30) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM export_history WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]

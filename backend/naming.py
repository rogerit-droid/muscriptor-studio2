"""Collision-free unique naming algorithms using Unicode Slug + Base36 & Counter Disambiguation."""

from __future__ import annotations

import hashlib
import re
import secrets
import time
import unicodedata
from datetime import datetime, timezone
from typing import Callable, Iterable

_VIETNAMESE_MAP = str.maketrans({"đ": "d", "Đ": "D"})
_UNSAFE_FS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_NON_SLUG_RE = re.compile(r"[^a-z0-9]+")
_MULTI_SPACE_RE = re.compile(r"\s+")
_SUFFIX_NUM_RE = re.compile(r"^(.*?)\s*\((\d+)\)$")
_BASE36_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"


def to_base36(number: int) -> str:
    """Encode a non-negative integer into compact lowercase Base36."""
    if number <= 0:
        return "0"
    chars: list[str] = []
    n = int(number)
    while n > 0:
        n, rem = divmod(n, 36)
        chars.append(_BASE36_ALPHABET[rem])
    return "".join(reversed(chars))


def generate_base36_tag(seed: str = "") -> str:
    """Generate a compact Base36 collision-proof tag from millisecond clock + entropy."""
    ts_ms = int(time.time() * 1000)
    salt = int.from_bytes(secrets.token_bytes(2), "big")
    if seed:
        h = int(hashlib.sha256(seed.encode("utf-8")).hexdigest()[:6], 16)
        combined = (ts_ms ^ h ^ salt) & 0xFFFFFFFFFFFF
    else:
        combined = (ts_ms ^ salt) & 0xFFFFFFFFFFFF
    return f"{to_base36(ts_ms)[-6:]}{to_base36(combined)[-3:]}"


def strip_vietnamese_accents(text: str) -> str:
    """Transliterate Vietnamese/Unicode diacritics to ASCII equivalents."""
    text = text.translate(_VIETNAMESE_MAP)
    normalized = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in normalized if not unicodedata.combining(ch))


def slugify(text: str, fallback: str = "aurasonic-track") -> str:
    """Convert any Unicode/CJK/Vietnamese string into a clean URL/file-safe slug."""
    ascii_text = strip_vietnamese_accents(text).lower().strip()
    slug = _NON_SLUG_RE.sub("-", ascii_text).strip("-")
    if not slug:
        # For non-Latin scripts (ja/ko/zh) without ASCII letters, hash into stable base36 slug
        digest = int(hashlib.sha256(text.encode("utf-8")).hexdigest()[:10], 16)
        return f"{fallback}-{to_base36(digest)}"
    return slug[:64]


def sanitize_display_name(name: str, fallback: str = "AuraSonic Track") -> str:
    cleaned = _UNSAFE_FS_RE.sub(" ", name or "")
    cleaned = _MULTI_SPACE_RE.sub(" ", cleaned).strip()
    return cleaned[:96] or fallback


def resolve_unique_name(
    desired: str,
    existing: Iterable[str],
    *,
    fallback: str = "AuraSonic Project",
    max_len: int = 96,
) -> tuple[str, bool]:
    """Return `(unique_name, was_adjusted)` avoiding case-insensitive collisions."""
    clean = sanitize_display_name(desired, fallback=fallback)
    taken = {item.strip().lower() for item in existing if item and item.strip()}
    if clean.lower() not in taken:
        return clean, False

    match = _SUFFIX_NUM_RE.match(clean)
    base = match.group(1).strip() if match else clean
    counter = int(match.group(2)) + 1 if match else 2
    base = base[: max(8, max_len - 12)].strip()

    while True:
        candidate = f"{base} ({counter})"
        if candidate.lower() not in taken:
            return candidate, True
        counter += 1


def build_unique_export_filename(
    base_name: str,
    extension: str,
    existing_filenames: Iterable[str] = (),
    *,
    include_timestamp: bool = True,
) -> str:
    """Generate collision-free export filename using `Slug + Base36` disambiguation."""
    ext = extension.lstrip(".").lower() or "bin"
    stem = slugify(base_name, fallback="aurasonic-track")
    taken = {name.lower() for name in existing_filenames}

    if not include_timestamp:
        plain = f"{stem}.{ext}"
        if plain.lower() not in taken:
            return plain

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    for _ in range(16):
        b36 = generate_base36_tag(stem)
        candidate = f"{stem}-{stamp}-{b36}.{ext}"
        if candidate.lower() not in taken:
            return candidate

    fallback_b36 = to_base36(int.from_bytes(secrets.token_bytes(6), "big"))
    return f"{stem}-{stamp}-{fallback_b36}.{ext}"


def suggest_unique_username(
    desired: str,
    is_taken: Callable[[str], bool],
) -> tuple[str, list[str]]:
    """Sanitize username and provide non-colliding Base36/numeric suggestions."""
    raw = strip_vietnamese_accents(desired or "").lower()
    clean = re.sub(r"[^a-z0-9_.-]+", "", raw).strip("._-")
    if len(clean) < 3:
        clean = f"creator_{generate_base36_tag()}"
    clean = clean[:28]

    if not is_taken(clean):
        return clean, []

    suggestions: list[str] = []
    for num in range(2, 30):
        cand = f"{clean[:24]}_{num}"
        if not is_taken(cand):
            suggestions.append(cand)
            if len(suggestions) >= 2:
                break
    while len(suggestions) < 4:
        cand = f"{clean[:20]}_{generate_base36_tag(clean)[-4:]}"
        if cand not in suggestions and not is_taken(cand):
            suggestions.append(cand)

    return suggestions[0], suggestions

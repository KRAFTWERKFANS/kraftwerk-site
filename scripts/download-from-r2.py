#!/usr/bin/env python3
"""
download-from-r2.py — Pure Python 3 standard library downloader for kraftwerk.site daily R2 artwork.

Fetches `<R2_PUBLIC_BASE>/daily/<date>/manifest.json` and sequentially downloads verified
original images in strict order:
  1. hero (`kind: "hero"` or top-level `hero`)
  2. article illustrations (`kind: "article"`/`"pick"`, or `picks` / `articles` dict/array)
  3. history mural panels (`kind: "panel"`/`"mural"`, or `mural.panels` / `panels` dict/array)

Supports both the live R2 flat schema `{ date, issue, images: [{ file, kind, url }] }`
and structured `{ hero, picks/articles, mural.panels/panels }` manifests.

Outputs verified images and a normalized `manifest.json` to `--out-dir` (default: `assets/daily/<date>`).

Exit codes:
  0 — All images downloaded, magic-byte verified, and normalized manifest.json written.
  2 — Remote manifest.json returned HTTP 404 (waiting for manifest to be ready; no files written).
  1 — Any other error (invalid arguments, network/HTTP error, invalid JSON, empty file,
      or invalid magic bytes such as an HTML error page).
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

DEFAULT_R2_PUBLIC_BASE = "https://images.kraftwerk.site"
DEFAULT_TIMEOUT_SEC = 30.0
DEFAULT_RETRIES = 2
USER_AGENT = "kraftwerk-r2-downloader/1.0 (+https://kraftwerk.site)"

EXIT_OK = 0
EXIT_ERROR = 1
EXIT_MANIFEST_NOT_READY = 2

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
URL_DATE_RE = re.compile(r"(?:^|/)(\d{4}-\d{2}-\d{2})(?:/|$)")
MURAL_KEY_NUM_RE = re.compile(r"^(?:(?:mural[-_]?panel|mural|panel)[-_]?)?0*(\d+)(?:[-_].*)?$", re.IGNORECASE)
MURAL_NOW_RE = re.compile(r"^(?:(?:mural[-_]?panel|mural|panel)[-_]?)?now$", re.IGNORECASE)
WINDOWS_BAD_CHARS_RE = re.compile(r'[<>:"|?*\x00-\x1f]')
IMAGE_EXTENSIONS = (".png", ".webp", ".jpg", ".jpeg")
HERO_KINDS = frozenset({"hero"})
ARTICLE_KINDS = frozenset({"article", "articles", "pick", "picks"})
PANEL_KINDS = frozenset({"panel", "panels", "mural", "mural-panel", "mural_panel"})
GROUP_TO_KIND = {"hero": "hero", "pick": "article", "mural": "panel"}

REPO_ROOT = Path(__file__).resolve().parent.parent


class DownloadError(Exception):
    """Structured error carrying an error code and process exit code."""

    def __init__(
        self,
        error_code: str,
        message: str,
        *,
        exit_code: int = EXIT_ERROR,
        http_status: Optional[int] = None,
        url: Optional[str] = None,
        details: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.exit_code = exit_code
        self.http_status = http_status
        self.url = url
        self.details = details or {}


class ManifestNotReadyError(DownloadError):
    """Raised strictly when remote manifest.json responds with HTTP 404."""

    def __init__(self, url: str) -> None:
        super().__init__(
            "MANIFEST_NOT_READY",
            f"Manifest not ready yet (HTTP 404): {url}. Waiting for R2 manifest; no files written.",
            exit_code=EXIT_MANIFEST_NOT_READY,
            http_status=404,
            url=url,
        )


class StrictArgumentParser(argparse.ArgumentParser):
    """ArgumentParser that exits with code 1 so exit code 2 stays unambiguously reserved for HTTP 404."""

    def error(self, message: str) -> None:
        raise DownloadError("INVALID_ARGS", f"Invalid CLI arguments: {message}", exit_code=EXIT_ERROR)


def _configure_stdio_utf8() -> None:
    """Ensure Windows consoles never crash on UTF-8 / CJK output."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def _is_within(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _beijing_today_iso() -> str:
    tz = datetime.timezone(datetime.timedelta(hours=8))
    return datetime.datetime.now(tz).strftime("%Y-%m-%d")


def validate_date_str(date_str: str) -> str:
    trimmed = date_str.strip()
    if not DATE_RE.match(trimmed):
        raise DownloadError("INVALID_ARGS", f"Invalid --date '{date_str}': expected YYYY-MM-DD.")
    try:
        datetime.date.fromisoformat(trimmed)
    except ValueError as exc:
        raise DownloadError("INVALID_ARGS", f"Invalid calendar date '{date_str}': {exc}") from exc
    return trimmed


def normalize_base_url(url: str) -> str:
    trimmed = url.strip().rstrip("/")
    parsed = urllib.parse.urlparse(trimmed)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise DownloadError(
            "INVALID_ARGS",
            f"Invalid base URL '{url}': must be an http:// or https:// URL with host.",
        )
    return trimmed


def parse_dotenv_value(env_path: Path, target_key: str) -> Optional[str]:
    """Parse a single key from a local .env file using pure stdlib."""
    if not env_path.is_file():
        return None
    try:
        content = env_path.read_text(encoding="utf-8-sig")
    except OSError:
        return None

    result: Optional[str] = None
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if "=" not in line:
            continue
        key, raw_val = line.split("=", 1)
        if key.strip() != target_key:
            continue
        val = raw_val.strip()
        if not val:
            result = ""
            continue
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
            quote = val[0]
            inner = val[1:-1]
            if quote == '"':
                inner = inner.replace('\\"', '"').replace("\\\\", "\\")
            result = inner.strip()
        else:
            # Strip trailing inline comments preceded by whitespace
            val = re.split(r"\s+#", val, maxsplit=1)[0].strip()
            result = val
    return result


def resolve_base_url(
    cli_base_url: Optional[str] = None,
    *,
    env: Optional[Mapping[str, str]] = None,
    cwd: Optional[Path] = None,
    env_file: Optional[Path] = None,
) -> Tuple[str, str]:
    """
    Resolve R2 public base URL in strict precedence:
      1. --base-url CLI flag
      2. R2_PUBLIC_BASE environment variable
      3. R2_PUBLIC_BASE in local .env
      4. Default https://images.kraftwerk.site
    """
    if cli_base_url and cli_base_url.strip():
        return normalize_base_url(cli_base_url), "cli"

    environ = os.environ if env is None else env
    env_val = (environ.get("R2_PUBLIC_BASE") or "").strip()
    if env_val:
        return normalize_base_url(env_val), "env"

    candidate_env_files: List[Path] = []
    if env_file is not None:
        candidate_env_files.append(env_file)
    else:
        working_dir = (cwd or Path.cwd()).resolve()
        candidate_env_files.append(working_dir / ".env")
        if _is_within(working_dir, REPO_ROOT) and working_dir != REPO_ROOT.resolve():
            candidate_env_files.append(REPO_ROOT / ".env")

    for candidate in candidate_env_files:
        dotenv_val = parse_dotenv_value(candidate, "R2_PUBLIC_BASE")
        if dotenv_val:
            return normalize_base_url(dotenv_val), f"dotenv:{candidate.name}"

    return DEFAULT_R2_PUBLIC_BASE, "default"


def _build_opener(url: str) -> urllib.request.OpenerDirector:
    """Bypass system proxy for loopback mock servers on Windows while preserving proxies for remote hosts."""
    hostname = (urllib.parse.urlparse(url).hostname or "").lower()
    if hostname in ("127.0.0.1", "localhost", "::1"):
        return urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener()


def http_get_bytes(
    url: str,
    *,
    accept: str = "*/*",
    timeout: float = DEFAULT_TIMEOUT_SEC,
    retries: int = DEFAULT_RETRIES,
    is_manifest: bool = False,
) -> Tuple[bytes, str, int]:
    """Fetch raw bytes via urllib with retry on transient 5xx/network failures (never retries 404)."""
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise DownloadError("INVALID_URL", f"Unsupported URL: {url}", url=url)

    opener = _build_opener(url)
    attempts = max(1, retries + 1)
    last_error: Optional[DownloadError] = None

    for attempt in range(1, attempts + 1):
        req = urllib.request.Request(
            url,
            method="GET",
            headers={
                "User-Agent": USER_AGENT,
                "Accept": accept,
            },
        )
        try:
            with opener.open(req, timeout=timeout) as resp:
                status = getattr(resp, "status", None) or resp.getcode() or 200
                content_type = resp.headers.get("Content-Type", "")
                data = resp.read()
                return data, content_type, int(status)
        except urllib.error.HTTPError as exc:
            status = int(exc.code)
            if status == 404 and is_manifest:
                raise ManifestNotReadyError(url) from exc
            last_error = DownloadError(
                "HTTP_ERROR",
                f"HTTP {status} fetching {url}",
                exit_code=EXIT_ERROR,
                http_status=status,
                url=url,
            )
            # Never retry 4xx client errors
            if 400 <= status < 500 or attempt >= attempts:
                raise last_error from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = DownloadError(
                "NETWORK_ERROR",
                f"Network error fetching {url}: {exc}",
                exit_code=EXIT_ERROR,
                url=url,
            )
            if attempt >= attempts:
                raise last_error from exc

        time.sleep(min(0.4 * attempt, 2.0))

    assert last_error is not None
    raise last_error


def looks_like_html(data: bytes) -> bool:
    """Detect HTML/XML error pages accidentally served with HTTP 200."""
    snippet = data[:512].lstrip().decode("utf-8", errors="ignore").lower()
    if not snippet:
        return False
    html_markers = (
        "<!doctype html",
        "<html",
        "<head",
        "<body",
        "<title",
        "<meta ",
        "<script",
        "<!--",
        "<?xml",
        "<svg",
    )
    return any(snippet.startswith(marker) for marker in html_markers) or (
        "<html" in snippet and "</html>" in data[-512:].decode("utf-8", errors="ignore").lower()
    )


def detect_image_magic(data: bytes) -> Tuple[str, str, str]:
    """
    Strictly validate non-empty PNG, WebP, or JPEG magic bytes.
    Returns (format_name, mime_type, file_extension).
    Raises DownloadError on empty payloads, HTML error pages, or unknown signatures.
    """
    if not data:
        raise DownloadError("EMPTY_IMAGE", "Downloaded image payload is empty (0 bytes).")

    # PNG: 89 50 4E 47 0D 0A 1A 0A
    if len(data) >= 8 and data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png", "image/png", ".png"

    # WebP: RIFF....WEBP
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp", "image/webp", ".webp"

    # JPEG: FF D8 FF
    if len(data) >= 4 and data[:3] == b"\xff\xd8\xff":
        return "jpeg", "image/jpeg", ".jpg"

    prefix_hex = data[:16].hex()
    if looks_like_html(data):
        raise DownloadError(
            "INVALID_IMAGE_MAGIC",
            f"Refusing to write HTML error page as image (magic=0x{prefix_hex}).",
            details={"detectedHtml": True, "magicHex": prefix_hex},
        )

    raise DownloadError(
        "INVALID_IMAGE_MAGIC",
        f"Invalid image magic bytes (expected PNG/WebP/JPEG, got 0x{prefix_hex}).",
        details={"detectedHtml": False, "magicHex": prefix_hex},
    )


def _extract_remote_ref(entry: Any) -> Optional[str]:
    """Extract remote URL / path / filename from a manifest entry (string or dict)."""
    if isinstance(entry, str):
        val = entry.strip()
        return val or None
    if not isinstance(entry, dict):
        return None

    for field in ("url", "r2Url", "publicUrl", "src", "href", "r2Key", "objectKey", "path"):
        val = entry.get(field)
        if isinstance(val, str) and val.strip():
            return val.strip()

    for field in ("filename", "file"):
        val = entry.get(field)
        if isinstance(val, str) and val.strip():
            return val.strip()

    key_val = entry.get("key")
    if isinstance(key_val, str):
        trimmed = key_val.strip()
        if trimmed and ("/" in trimmed or trimmed.lower().endswith(IMAGE_EXTENSIONS)):
            return trimmed

    return None


def resolve_asset_url(ref: str, *, base_url: str, manifest_url: str) -> str:
    """Resolve full URL, root-relative path, or manifest-relative filename into an absolute HTTP(S) URL."""
    trimmed = ref.strip()
    parsed = urllib.parse.urlparse(trimmed)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        return trimmed
    if parsed.scheme and parsed.scheme not in ("http", "https"):
        raise DownloadError("INVALID_MANIFEST", f"Disallowed URL scheme in asset reference: {trimmed}")

    if trimmed.startswith("//"):
        manifest_scheme = urllib.parse.urlparse(manifest_url).scheme or "https"
        return f"{manifest_scheme}:{trimmed}"

    if trimmed.startswith("/"):
        return f"{base_url.rstrip('/')}{trimmed}"

    if trimmed.startswith("daily/"):
        return f"{base_url.rstrip('/')}/{trimmed}"

    # Relative to manifest directory (e.g. "hero.png" or "./pick-01.png")
    return urllib.parse.urljoin(manifest_url, trimmed)


def _validate_safe_filename(name: str) -> str:
    cleaned = name.strip()
    if not cleaned:
        raise DownloadError("UNSAFE_FILENAME", "Empty local filename.")
    if ".." in cleaned.replace("\\", "/").split("/"):
        raise DownloadError("UNSAFE_FILENAME", f"Path traversal detected in filename: {name}")
    if "/" in cleaned or "\\" in cleaned:
        raise DownloadError("UNSAFE_FILENAME", f"Directory separator not allowed in filename: {name}")
    if cleaned in (".", ".."):
        raise DownloadError("UNSAFE_FILENAME", f"Invalid filename: {name}")
    if WINDOWS_BAD_CHARS_RE.search(cleaned):
        raise DownloadError("UNSAFE_FILENAME", f"Invalid filename characters for Windows: {name}")
    return cleaned


def _slugify_key(raw: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", raw.strip()).strip("-.")
    return slug or "asset"


def derive_local_filename(
    *,
    group: str,
    item_key: str,
    entry: Any,
    resolved_url: str,
    fallback_ext: str,
) -> str:
    """Determine a safe local filename inside out_dir (rejecting path traversal)."""
    explicit = None
    if isinstance(entry, dict):
        for field in ("filename", "file"):
            val = entry.get(field)
            if isinstance(val, str) and val.strip():
                explicit = val.strip()
                break

    if explicit is not None:
        return _validate_safe_filename(explicit)

    url_path = urllib.parse.unquote(urllib.parse.urlparse(resolved_url).path)
    segments = [seg for seg in url_path.replace("\\", "/").split("/") if seg]
    if ".." in segments:
        raise DownloadError("UNSAFE_FILENAME", f"Path traversal detected in asset URL: {resolved_url}")

    candidate = segments[-1] if segments else ""
    if candidate and not WINDOWS_BAD_CHARS_RE.search(candidate) and candidate not in (".", ".."):
        lower = candidate.lower()
        if any(lower.endswith(ext) for ext in IMAGE_EXTENSIONS):
            return _validate_safe_filename(candidate)
        return _validate_safe_filename(f"{candidate}{fallback_ext}")

    if group == "hero":
        return f"hero{fallback_ext}"
    if group == "pick":
        return f"pick-{_slugify_key(item_key)}{fallback_ext}"
    if item_key.isdigit():
        return f"mural-panel-{int(item_key):02d}{fallback_ext}"
    return f"mural-{_slugify_key(item_key)}{fallback_ext}"


def _derive_pick_key(item: Any, index: int) -> str:
    if isinstance(item, dict):
        for field in ("id", "pickId", "articleId", "slug", "key"):
            val = item.get(field)
            if isinstance(val, str) and val.strip():
                return val.strip()
            if isinstance(val, int) and not isinstance(val, bool):
                return str(val)
        for field in ("file", "filename"):
            val = item.get(field)
            if isinstance(val, str) and val.strip():
                stem = Path(val.strip()).stem.strip()
                if stem.isdigit():
                    return f"pick-{int(stem):02d}"
                if stem:
                    return _slugify_key(stem)
    return f"pick-{index:02d}"


def _normalize_mural_key(raw_key: Any, fallback_index: int) -> str:
    if isinstance(raw_key, int) and not isinstance(raw_key, bool):
        return str(raw_key)
    if isinstance(raw_key, str):
        trimmed = raw_key.strip()
        if not trimmed:
            return str(fallback_index)
        if trimmed.isdigit():
            return str(int(trimmed))
        if MURAL_NOW_RE.match(trimmed):
            return "12"
        m = MURAL_KEY_NUM_RE.match(trimmed)
        if m:
            return str(int(m.group(1)))
        return trimmed
    return str(fallback_index)


def _derive_mural_key(item: Any, index: int) -> str:
    if isinstance(item, dict):
        for field in ("panel", "panelNumber", "panelNum", "number", "index", "id", "key"):
            val = item.get(field)
            if val is not None and not isinstance(val, bool) and str(val).strip():
                return _normalize_mural_key(val, index)
        for field in ("file", "filename"):
            val = item.get(field)
            if isinstance(val, str) and val.strip():
                stem = Path(val.strip()).stem.strip()
                if stem:
                    return _normalize_mural_key(stem, index)
    return str(index)


def _mural_dict_sort_key(item: Tuple[str, Any]) -> Tuple[int, int, str]:
    raw_k = str(item[0]).strip()
    if raw_k.isdigit():
        return (0, int(raw_k), raw_k)
    m = MURAL_KEY_NUM_RE.match(raw_k)
    if m:
        return (0, int(m.group(1)), raw_k)
    return (1, 0, raw_k)


def extract_download_plan(
    manifest: Dict[str, Any],
    *,
    base_url: str,
    manifest_url: str,
) -> List[Dict[str, Any]]:
    """
    Build the strictly ordered download plan:
      1. hero
      2. picks / articles (dict or array)
      3. mural.panels / panels (dict or array)
    Also supports legacy flat `images: [...]` arrays partitioned by `kind` in the same strict order.
    """
    hero_items: List[Dict[str, Any]] = []
    pick_items: List[Dict[str, Any]] = []
    mural_items: List[Dict[str, Any]] = []

    # 1. Hero
    raw_hero = manifest.get("hero")
    if raw_hero is not None:
        ref = _extract_remote_ref(raw_hero)
        if not ref:
            raise DownloadError("INVALID_MANIFEST", "Manifest 'hero' entry is missing a valid URL/src/filename.")
        hero_items.append(
            {
                "group": "hero",
                "key": "hero",
                "raw": raw_hero,
                "url": resolve_asset_url(ref, base_url=base_url, manifest_url=manifest_url),
            }
        )

    # 2. Article illustrations: picks or articles (dict or array)
    raw_picks = manifest.get("picks")
    if raw_picks is None or (
        isinstance(raw_picks, (list, dict))
        and len(raw_picks) == 0
        and manifest.get("articles") is not None
    ):
        raw_picks = manifest.get("articles")

    used_pick_keys: set[str] = set()
    if isinstance(raw_picks, dict):
        for idx, (raw_key, entry) in enumerate(raw_picks.items(), start=1):
            if entry is None:
                continue
            ref = _extract_remote_ref(entry)
            if not ref:
                raise DownloadError(
                    "INVALID_MANIFEST",
                    f"Manifest pick '{raw_key}' is missing a valid URL/src/filename.",
                )
            key = str(raw_key).strip() or f"pick-{idx:02d}"
            while key in used_pick_keys:
                key = f"{key}-{idx:02d}"
            used_pick_keys.add(key)
            pick_items.append(
                {
                    "group": "pick",
                    "key": key,
                    "raw": entry,
                    "url": resolve_asset_url(ref, base_url=base_url, manifest_url=manifest_url),
                }
            )
    elif isinstance(raw_picks, list):
        for idx, entry in enumerate(raw_picks, start=1):
            if entry is None:
                continue
            ref = _extract_remote_ref(entry)
            if not ref:
                raise DownloadError(
                    "INVALID_MANIFEST",
                    f"Manifest picks/articles item #{idx} is missing a valid URL/src/filename.",
                )
            key = _derive_pick_key(entry, idx)
            if key in used_pick_keys:
                key = f"{key}-{idx:02d}"
            used_pick_keys.add(key)
            pick_items.append(
                {
                    "group": "pick",
                    "key": key,
                    "raw": entry,
                    "url": resolve_asset_url(ref, base_url=base_url, manifest_url=manifest_url),
                }
            )
    elif raw_picks is not None:
        raise DownloadError("INVALID_MANIFEST", "Manifest 'picks'/'articles' must be an object or array.")

    # 3. History mural panels: mural.panels or top-level panels (dict or array)
    raw_mural = manifest.get("mural")
    raw_panels: Any = None
    if isinstance(raw_mural, dict) and "panels" in raw_mural:
        raw_panels = raw_mural.get("panels")
    elif isinstance(raw_mural, list):
        raw_panels = raw_mural
    elif "panels" in manifest:
        raw_panels = manifest.get("panels")

    used_mural_keys: set[str] = set()
    if isinstance(raw_panels, dict):
        sorted_entries = sorted(raw_panels.items(), key=_mural_dict_sort_key)
        for idx, (raw_key, entry) in enumerate(sorted_entries, start=1):
            if entry is None:
                continue
            ref = _extract_remote_ref(entry)
            if not ref:
                raise DownloadError(
                    "INVALID_MANIFEST",
                    f"Manifest mural panel '{raw_key}' is missing a valid URL/src/filename.",
                )
            key = _normalize_mural_key(raw_key, idx)
            if key in used_mural_keys:
                key = str(raw_key).strip() or f"{key}-{idx:02d}"
            used_mural_keys.add(key)
            mural_items.append(
                {
                    "group": "mural",
                    "key": key,
                    "raw": entry,
                    "url": resolve_asset_url(ref, base_url=base_url, manifest_url=manifest_url),
                }
            )
    elif isinstance(raw_panels, list):
        for idx, entry in enumerate(raw_panels, start=1):
            if entry is None:
                continue
            ref = _extract_remote_ref(entry)
            if not ref:
                raise DownloadError(
                    "INVALID_MANIFEST",
                    f"Manifest mural panel item #{idx} is missing a valid URL/src/filename.",
                )
            key = _derive_mural_key(entry, idx)
            if key in used_mural_keys:
                key = f"{key}-{idx:02d}"
            used_mural_keys.add(key)
            mural_items.append(
                {
                    "group": "mural",
                    "key": key,
                    "raw": entry,
                    "url": resolve_asset_url(ref, base_url=base_url, manifest_url=manifest_url),
                }
            )
    elif raw_panels is not None:
        raise DownloadError("INVALID_MANIFEST", "Manifest 'mural.panels'/'panels' must be an object or array.")

    # Live R2 & v2 flat `images: [{ file, kind, url }]` array, partitioned strictly into
    # hero -> article (pick) -> panel (mural).
    if not hero_items and not pick_items and not mural_items and "images" in manifest:
        raw_images = manifest.get("images")
        if not isinstance(raw_images, list):
            raise DownloadError("INVALID_MANIFEST", "Manifest 'images' must be an array.")
        pick_idx = 0
        mural_idx = 0
        for idx, entry in enumerate(raw_images, start=1):
            if entry is None:
                continue
            if not isinstance(entry, dict):
                raise DownloadError(
                    "INVALID_MANIFEST",
                    f"Manifest images[{idx - 1}] must be an object.",
                )
            ref = _extract_remote_ref(entry)
            if not ref:
                raise DownloadError(
                    "INVALID_MANIFEST",
                    f"Manifest images[{idx - 1}] is missing a valid url/src/file.",
                )
            kind = str(entry.get("kind") or "").strip().lower()
            resolved_url = resolve_asset_url(ref, base_url=base_url, manifest_url=manifest_url)

            if kind in HERO_KINDS:
                group = "hero"
            elif kind in ARTICLE_KINDS:
                group = "pick"
            elif kind in PANEL_KINDS:
                group = "mural"
            elif not kind:
                hint = str(entry.get("key") or entry.get("file") or entry.get("filename") or "").strip().lower()
                hint_stem = Path(hint).stem if hint else ""
                if hint_stem == "hero" or hint == "hero":
                    group = "hero"
                elif hint_stem.startswith(("panel", "mural")) or hint.startswith(("panel", "mural")):
                    group = "mural"
                else:
                    group = "pick"
            else:
                raise DownloadError(
                    "INVALID_MANIFEST",
                    f"Unsupported image kind '{kind}' in manifest images[{idx - 1}]; expected hero, article, or panel.",
                )

            if group == "hero":
                hero_key = "hero" if not hero_items else f"hero-{len(hero_items) + 1:02d}"
                hero_items.append({"group": "hero", "key": hero_key, "raw": entry, "url": resolved_url})
            elif group == "mural":
                mural_idx += 1
                key = _derive_mural_key(entry, mural_idx)
                if key in used_mural_keys:
                    key = f"{key}-{mural_idx:02d}"
                used_mural_keys.add(key)
                mural_items.append({"group": "mural", "key": key, "raw": entry, "url": resolved_url})
            else:
                pick_idx += 1
                key = _derive_pick_key(entry, pick_idx)
                if key in used_pick_keys:
                    key = f"{key}-{pick_idx:02d}"
                used_pick_keys.add(key)
                pick_items.append({"group": "pick", "key": key, "raw": entry, "url": resolved_url})

    plan = hero_items + pick_items + mural_items
    if not plan:
        raise DownloadError(
            "INVALID_MANIFEST",
            "Manifest does not contain any hero, picks/articles, or mural panels to download.",
            url=manifest_url,
        )
    return plan


def _atomic_write_bytes(target_path: Path, data: bytes) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp-r2-", dir=str(target_path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target_path)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _to_posix_relative(path: Path, base: Path) -> str:
    try:
        return path.resolve().relative_to(base.resolve()).as_posix()
    except ValueError:
        return path.as_posix()


def _copy_passthrough_meta(raw: Any, exclude: Sequence[str]) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    excluded = set(exclude)
    return {k: v for k, v in raw.items() if k not in excluded}


def run_download(
    *,
    date_str: str,
    base_url: str,
    base_url_source: str,
    manifest_url: str,
    out_dir: Path,
    timeout: float = DEFAULT_TIMEOUT_SEC,
    retries: int = DEFAULT_RETRIES,
    cwd: Optional[Path] = None,
) -> Dict[str, Any]:
    """Fetch remote manifest, sequentially download and verify images, and write normalized manifest.json."""
    raw_manifest_bytes, manifest_ct, _ = http_get_bytes(
        manifest_url,
        accept="application/json, */*;q=0.1",
        timeout=timeout,
        retries=retries,
        is_manifest=True,
    )

    if not raw_manifest_bytes or not raw_manifest_bytes.strip():
        raise DownloadError("INVALID_MANIFEST", f"Remote manifest is empty: {manifest_url}", url=manifest_url)

    if looks_like_html(raw_manifest_bytes):
        raise DownloadError(
            "INVALID_MANIFEST",
            f"Remote manifest URL returned an HTML error page instead of JSON (Content-Type: {manifest_ct or 'unknown'}): {manifest_url}",
            url=manifest_url,
        )

    try:
        raw_manifest = json.loads(raw_manifest_bytes.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise DownloadError(
            "INVALID_MANIFEST",
            f"Failed to parse manifest JSON from {manifest_url}: {exc}",
            url=manifest_url,
        ) from exc

    if not isinstance(raw_manifest, dict):
        raise DownloadError(
            "INVALID_MANIFEST",
            f"Manifest JSON root must be an object, got {type(raw_manifest).__name__}: {manifest_url}",
            url=manifest_url,
        )

    plan = extract_download_plan(raw_manifest, base_url=base_url, manifest_url=manifest_url)

    working_root = (cwd or Path.cwd()).resolve()
    out_dir_resolved = out_dir.resolve()
    used_filenames: set[str] = set()
    downloaded_records: List[Dict[str, Any]] = []

    hero_normalized: Optional[Dict[str, Any]] = None
    picks_normalized: Dict[str, Dict[str, Any]] = {}
    mural_panels_normalized: Dict[str, Dict[str, Any]] = {}

    for index, item in enumerate(plan, start=1):
        group = item["group"]
        item_key = item["key"]
        asset_url = item["url"]
        raw_entry = item["raw"]

        img_bytes, img_ct, _ = http_get_bytes(
            asset_url,
            accept="image/png, image/webp, image/jpeg, application/octet-stream, */*;q=0.1",
            timeout=timeout,
            retries=retries,
            is_manifest=False,
        )

        # Validate magic bytes strictly in memory BEFORE creating or writing any file on disk.
        try:
            fmt, mime_type, ext = detect_image_magic(img_bytes)
        except DownloadError as exc:
            raise DownloadError(
                exc.error_code,
                f"[{group}:{item_key}] {exc.message} (url={asset_url}, content-type={img_ct or 'unknown'})",
                exit_code=EXIT_ERROR,
                url=asset_url,
                details={**exc.details, "group": group, "key": item_key, "contentType": img_ct},
            ) from exc

        filename = derive_local_filename(
            group=group,
            item_key=item_key,
            entry=raw_entry,
            resolved_url=asset_url,
            fallback_ext=ext,
        )
        if filename in used_filenames:
            stem = Path(filename).stem
            suffix = Path(filename).suffix or ext
            filename = _validate_safe_filename(f"{group}-{index:02d}-{stem}{suffix}")
        used_filenames.add(filename)

        target_path = (out_dir_resolved / filename).resolve()
        if not _is_within(target_path, out_dir_resolved):
            raise DownloadError("UNSAFE_FILENAME", f"Resolved path escapes output directory: {filename}")

        _atomic_write_bytes(target_path, img_bytes)

        sha256_hex = hashlib.sha256(img_bytes).hexdigest()
        local_rel = _to_posix_relative(target_path, working_root)
        public_src = f"/daily/{date_str}/{filename}"

        common_entry: Dict[str, Any] = {
            "filename": filename,
            "localPath": local_rel,
            "src": public_src,
            "sourceUrl": asset_url,
            "format": fmt,
            "mimeType": mime_type,
            "bytes": len(img_bytes),
            "sha256": sha256_hex,
        }

        passthrough = _copy_passthrough_meta(
            raw_entry,
            exclude=("filename", "file", "localPath", "src", "url", "r2Url", "publicUrl", "sourceUrl", "format", "mimeType", "bytes", "sha256"),
        )

        if group == "hero":
            if hero_normalized is None:
                hero_normalized = {**passthrough, **common_entry}
        elif group == "pick":
            picks_normalized[item_key] = {**passthrough, "id": item_key, **common_entry}
        else:
            panel_meta: Dict[str, Any] = {**passthrough, **common_entry}
            if item_key.isdigit():
                panel_meta["panel"] = int(item_key)
            mural_panels_normalized[item_key] = panel_meta

        downloaded_records.append(
            {
                "order": index,
                "group": group,
                "kind": GROUP_TO_KIND[group],
                "key": item_key,
                "file": filename,
                "filename": filename,
                "localPath": local_rel,
                "sourceUrl": asset_url,
                "format": fmt,
                "mimeType": mime_type,
                "bytes": len(img_bytes),
                "sha256": sha256_hex,
            }
        )

    downloaded_at = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    raw_mural = raw_manifest.get("mural") if isinstance(raw_manifest.get("mural"), dict) else {}
    mural_obj: Dict[str, Any] = {}
    for meta_key in ("rotatedPanel", "nowPanel", "lastRotatedPanel", "nextRotatePanel"):
        if meta_key in raw_mural:
            mural_obj[meta_key] = raw_mural[meta_key]
    mural_obj["panels"] = mural_panels_normalized

    normalized_manifest: Dict[str, Any] = {
        "schemaVersion": "1.0",
        "source": "r2",
        "date": date_str,
        "issueDate": str(raw_manifest.get("issueDate") or raw_manifest.get("date") or date_str),
        "baseUrl": base_url,
        "manifestUrl": manifest_url,
        "downloadedAt": downloaded_at,
    }
    if raw_manifest.get("issue") is not None:
        normalized_manifest["issue"] = raw_manifest["issue"]
    if raw_manifest.get("updatedAt"):
        normalized_manifest["updatedAt"] = raw_manifest["updatedAt"]
    if hero_normalized is not None:
        normalized_manifest["hero"] = hero_normalized
    normalized_manifest["picks"] = picks_normalized
    normalized_manifest["mural"] = mural_obj
    normalized_manifest["images"] = [
        {
            "file": rec["filename"],
            "kind": rec["kind"],
            "url": rec["sourceUrl"],
            "src": f"/daily/{date_str}/{rec['filename']}",
            "localPath": rec["localPath"],
            "format": rec["format"],
            "bytes": rec["bytes"],
            "sha256": rec["sha256"],
        }
        for rec in downloaded_records
    ]
    normalized_manifest["downloadOrder"] = downloaded_records

    manifest_out_path = out_dir_resolved / "manifest.json"
    manifest_json_bytes = (json.dumps(normalized_manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    _atomic_write_bytes(manifest_out_path, manifest_json_bytes)

    counts = {
        "hero": 1 if hero_normalized is not None else 0,
        "picks": len(picks_normalized),
        "mural": len(mural_panels_normalized),
        "total": len(downloaded_records),
    }

    return {
        "ok": True,
        "exitCode": EXIT_OK,
        "date": date_str,
        "baseUrl": base_url,
        "baseUrlSource": base_url_source,
        "manifestUrl": manifest_url,
        "outDir": _to_posix_relative(out_dir_resolved, working_root),
        "manifestPath": _to_posix_relative(manifest_out_path, working_root),
        "counts": counts,
        "order": [f"{r['group']}:{r['key']}" for r in downloaded_records],
        "files": downloaded_records,
    }


def _resolve_default_out_dir(date_str: str, cwd: Path) -> Path:
    if _is_within(cwd, REPO_ROOT):
        return REPO_ROOT / "assets" / "daily" / date_str
    return cwd / "assets" / "daily" / date_str


def build_arg_parser() -> StrictArgumentParser:
    parser = StrictArgumentParser(
        prog="download-from-r2.py",
        description="Download and magic-byte verify daily artwork from Cloudflare R2.",
    )
    parser.add_argument(
        "--date",
        help="Edition date in YYYY-MM-DD (defaults to date in --manifest-url or today in Asia/Shanghai).",
    )
    parser.add_argument(
        "--base-url",
        help="Override R2 public base URL (precedence: --base-url > env R2_PUBLIC_BASE > .env > default).",
    )
    parser.add_argument(
        "--manifest-url",
        help="Override full manifest.json URL (default: <base-url>/daily/<date>/manifest.json).",
    )
    parser.add_argument(
        "--out-dir",
        help="Output directory for downloaded images and normalized manifest.json (default: assets/daily/<date>).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_output",
        help="Emit structured JSON report to stdout.",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SEC,
        help=f"Per-request HTTP timeout in seconds (default: {DEFAULT_TIMEOUT_SEC:g}).",
    )
    parser.add_argument(
        "--retries",
        type=int,
        default=DEFAULT_RETRIES,
        help=f"Retry count for transient 5xx/network errors (default: {DEFAULT_RETRIES}).",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    _configure_stdio_utf8()
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    json_requested = "--json" in raw_argv
    cwd = Path.cwd().resolve()

    resolved_date: Optional[str] = None
    resolved_base_url: Optional[str] = None
    base_url_source: Optional[str] = None
    resolved_manifest_url: Optional[str] = None

    try:
        parser = build_arg_parser()
        args = parser.parse_args(raw_argv)
        json_requested = bool(args.json_output)

        if args.date:
            resolved_date = validate_date_str(args.date)
        elif args.manifest_url:
            match = URL_DATE_RE.search(args.manifest_url)
            resolved_date = validate_date_str(match.group(1)) if match else _beijing_today_iso()
        else:
            resolved_date = _beijing_today_iso()

        if args.manifest_url:
            manifest_parsed = urllib.parse.urlparse(args.manifest_url.strip())
            if manifest_parsed.scheme not in ("http", "https") or not manifest_parsed.netloc:
                raise DownloadError("INVALID_ARGS", f"Invalid --manifest-url: {args.manifest_url}")
            resolved_manifest_url = args.manifest_url.strip()
            if args.base_url:
                resolved_base_url, base_url_source = resolve_base_url(args.base_url, cwd=cwd)
            else:
                resolved_base_url = f"{manifest_parsed.scheme}://{manifest_parsed.netloc}"
                base_url_source = "manifest-url"
        else:
            resolved_base_url, base_url_source = resolve_base_url(args.base_url, cwd=cwd)
            resolved_manifest_url = f"{resolved_base_url}/daily/{resolved_date}/manifest.json"

        out_dir = Path(args.out_dir) if args.out_dir else _resolve_default_out_dir(resolved_date, cwd)

        result = run_download(
            date_str=resolved_date,
            base_url=resolved_base_url,
            base_url_source=base_url_source,
            manifest_url=resolved_manifest_url,
            out_dir=out_dir,
            timeout=args.timeout,
            retries=max(0, args.retries),
            cwd=cwd,
        )

        if json_requested:
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            counts = result["counts"]
            print(
                f"[OK] Downloaded {counts['total']} verified images "
                f"(hero={counts['hero']}, picks={counts['picks']}, mural={counts['mural']}) "
                f"to {result['outDir']}"
            )
            for rec in result["files"]:
                print(
                    f"  {rec['order']:02d}. [{rec['group']}:{rec['key']}] "
                    f"{rec['filename']} ({rec['format'].upper()}, {rec['bytes']} bytes)"
                )
            print(f"[OK] Normalized manifest saved to {result['manifestPath']}")
        return EXIT_OK

    except DownloadError as exc:
        payload: Dict[str, Any] = {
            "ok": False,
            "exitCode": exc.exit_code,
            "errorCode": exc.error_code,
            "message": exc.message,
        }
        if resolved_date:
            payload["date"] = resolved_date
        if resolved_base_url:
            payload["baseUrl"] = resolved_base_url
        if base_url_source:
            payload["baseUrlSource"] = base_url_source
        if resolved_manifest_url:
            payload["manifestUrl"] = resolved_manifest_url
        if exc.http_status is not None:
            payload["httpStatus"] = exc.http_status
        if exc.url:
            payload["failedUrl"] = exc.url
        if exc.details:
            payload["details"] = exc.details

        if json_requested:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        else:
            prefix = "[WAITING]" if exc.exit_code == EXIT_MANIFEST_NOT_READY else "[ERROR]"
            print(f"{prefix} {exc.message}", file=sys.stderr)
        return exc.exit_code


if __name__ == "__main__":
    raise SystemExit(main())

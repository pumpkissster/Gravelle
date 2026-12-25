#!/usr/bin/env python3
"""Gravelle: a single-person manga and photo reader for a local NAS.

Library files are always read in place. Archives are never extracted, and the
SQLite catalogue and reader state live separately in DATA_PATH.
"""

from __future__ import annotations

import base64
import binascii
from collections import defaultdict, deque
from contextlib import closing, contextmanager
from datetime import date
import fnmatch
import hashlib
import hmac
import ipaddress
from io import BytesIO
from http import HTTPStatus
import http.client
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import mimetypes
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import signal
import socket
import ssl
from socketserver import TCPServer
import sqlite3
import stat
import struct
import sys
from tempfile import TemporaryFile
import threading
import time
import unicodedata
import warnings
import weakref
from urllib.parse import parse_qs, urlsplit
import zipfile

from PIL import Image, ImageDraw, ImageOps, UnidentifiedImageError
from accounts import (PERMISSION_KEYS, PERMISSION_OPTIONS, check_password, hash_password,
                      migrate_accounts, validate_password)
from database_backup import database_upgrade
from password_reset import DataDirectoryLock
from transcoding import TranscodingManager, catalogue_visibility
from image_search import ImageSearchManager, MAX_QUERY_BYTES
from task_scheduler import SharedTaskScheduler, TaskRunHistory
from incremental_scan import LibraryChangeMonitor, MAX_TARGETS, ScanTarget, add_target
from library_covers import LibraryCoverManager
from page_cache import SourcePageCache, file_identity, source_identity
from cache_manager import CacheManager
from pdf_reader import PdfManager, page_key as pdf_page_key, source_version as pdf_source_version
from epub_reader import EpubManager, METADATA_VERSION as EPUB_METADATA_VERSION, legacy_image_page
from rar_reader import RarError, open_rar
from sharing import SharingManager
from network_settings import (NetworkSettings, ENTRY_COOKIE, ENTRY_SECONDS,
                              SHARE_STATIC, SHARE_PAGE, SHARE_GET, SHARE_POST)
from https_settings import HTTPSSettingsError, MAX_CERTIFICATE_BODY_BYTES, load_context
from webdav_storage import WebDAVStorage, PREFIX as DAV_PREFIX, COVER_SIGNATURE_SQL, PAGE_VERSION_CHARS

VERSION = "0.9.10"
MEDIA_TYPES = {"manga_jp", "manga_kr", "comic_us", "photo", "magazine"}
LIBRARY_ORDER_SQL = "l.display_order IS NULL,l.display_order,l.created_at,l.id"
IMAGE_TYPES = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
}
ARCHIVE_TYPES = {".cbz", ".zip"}
IMAGE_CHUNK_BYTES = 1024 * 1024
MAX_BOOK_BYTES = 8 * 1024 * 1024 * 1024
MAX_PAGES = 10000
MAX_ZIP_ENTRIES = 50000
MAX_ZIP_DIRECTORY_BYTES = 32 * 1024 * 1024
MAX_RAR_PAGE_BYTES = 128 * 1024 * 1024
MAX_MAGAZINE_INFO_CHARS = 100_000
MAX_BODY_BYTES = 16384
MAX_COVER_UPLOAD_BYTES = 6 * 1024 * 1024
MAX_COVER_BODY_BYTES = 8 * 1024 * 1024 + MAX_BODY_BYTES
MAX_METADATA_BODY_BYTES = MAX_COVER_BODY_BYTES + MAX_MAGAZINE_INFO_CHARS * 12
MAX_COVER_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_COVER_PIXELS
SESSION_SECONDS = 30 * 24 * 60 * 60
COOKIE_NAME = "sumi_session"
PASSWORD_ITERATIONS = 600_000
STATIC_FILES = {
    "/account-menu.js": "account-menu.js",
    "/account-menu.css": "account-menu.css",
    "/account-menu-LICENSE.txt": "account-menu-LICENSE.txt",
    "/catalog-render.js": "catalog-render.js",
    "/release-date-model.js": "release-date-model.js",
    "/release-date-picker.js": "release-date-picker.js",
    "/": "index.html", "/index.html": "index.html", "/app.js": "app.js",
    "/styles.css": "styles.css", "/favicon.svg": "favicon.svg",
    "/favicon.ico": "favicon.ico", "/manifest.webmanifest": "manifest.webmanifest",
    "/sw.js": "sw.js",
    "/reader-model.js": "reader-model.js",
    "/performance-settings.js": "performance-settings.js",
    "/reader-end.js": "reader-end.js",
    "/reader-end.css": "reader-end.css",
    "/epub-reader.js": "epub-reader.js",
    "/epub-reader.css": "epub-reader.css",
    "/sharing-ui.js": "sharing-ui.js",
    "/sharing-ui.css": "sharing-ui.css",
    "/share-reader.js": "share-reader.js",
    "/share-reader.css": "share-reader.css",
    "/share-field.js": "share-field.js",
    "/share-field.css": "share-field.css",
    "/share-crypto.js": "share-crypto.js",
    "/vendor/noble-gcm.js": "vendor/noble-gcm.js",
    "/vendor/noble-ciphers-LICENSE.txt": "vendor/noble-ciphers-LICENSE.txt",
    "/gravelle-logo.png": "gravelle-logo.png",
    "/gravelle-wordmark.svg": "gravelle-wordmark.svg",
    "/gravelle-icon.png": "gravelle-icon.png",
    "/default-avatar.png": "default-avatar.png",
    "/avatar-ui.js": "avatar-ui.js",
    "/user-management.js": "user-management.js",
    "/batch-selection.js": "batch-selection.js",
    "/page-router.js": "page-router.js",
    "/list-state.js": "list-state.js",
    "/message-center.js": "message-center.js",
    "/transcoding-ui.js": "transcoding-ui.js",
    "/image-search-ui.js": "image-search-ui.js",
    "/cache-management-ui.js": "cache-management-ui.js",
    "/network-settings-ui.js": "network-settings-ui.js",
    "/webdav-ui.js": "webdav-ui.js",
    "/network-settings-ui.css": "network-settings-ui.css",
    "/board-skin.css": "board-skin.css",
    "/fonts/LibreCaslonText.ttf": "fonts/LibreCaslonText.ttf",
}
LOG = logging.getLogger("sumi")


def release_version(value):
    """Accept stable three-part tags only; never coerce prerelease/text versions."""
    if not isinstance(value, str):
        raise ValueError("版本号无效。")
    match = re.fullmatch(r"v?(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})", value)
    if not match:
        raise ValueError("版本号不是受支持的稳定版本。")
    return tuple(int(part) for part in match.groups())


def release_repository(value):
    """A repository identifier is configuration, never a URL or request input."""
    if not isinstance(value, str):
        raise ValueError("发布仓库配置无效，请使用 owner/repo 格式。")
    value = value.strip()
    owner, separator, repository = value.partition("/")
    if (separator != "/" or not re.fullmatch(r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*", owner)
            or len(owner) > 39 or not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", repository)
            or repository in (".", "..")):
        raise ValueError("发布仓库配置无效，请使用 owner/repo 格式。")
    return value


def release_configuration():
    """Read only operator-controlled environment or the bundled release.json."""
    configured = os.environ.get("GRAVELLE_RELEASE_REPOSITORY", "").strip()
    if not configured:
        try:
            with (Path(__file__).resolve().parent / "release.json").open("rb") as handle:
                contents = handle.read(4097)
            if len(contents) > 4096:
                raise ValueError("发布配置文件过大。")
            document = json.loads(contents)
            if not isinstance(document, dict):
                raise ValueError("发布配置文件无效。")
            configured = document.get("repository", "")
        except FileNotFoundError:
            return None, ""
        except (OSError, ValueError, UnicodeError):
            return None, "发布配置文件无效，请检查服务端 release.json。"
    if configured == "":
        return None, ""
    try:
        return release_repository(configured), ""
    except ValueError as error:
        return None, str(error)


class UpdateCheckError(Exception):
    pass


def latest_github_release(repository, timeout=8):
    """Use a fixed TLS host and API path. HTTPSConnection never follows redirects."""
    repository = release_repository(repository)
    connection = http.client.HTTPSConnection("api.github.com", timeout=timeout)
    try:
        connection.request("GET", f"/repos/{repository}/releases/latest", headers={
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2026-03-10",
            "User-Agent": "Gravelle-Update-Check/" + VERSION,
        })
        response = connection.getresponse()
        if response.status == 404:
            raise UpdateCheckError("暂未找到公开的稳定发行版，请确认发布仓库和 GitHub Releases。")
        if response.status in (403, 429):
            raise UpdateCheckError("GitHub 暂时限制了检查请求，请稍后重试。")
        if response.status != 200:
            raise UpdateCheckError("GitHub 暂时无法提供发行信息，请稍后重试。")
        maximum = 1024 * 1024
        length = response.getheader("Content-Length")
        if length is not None and (not length.isdigit() or int(length) > maximum):
            raise UpdateCheckError("GitHub 返回的发行信息过大或无效。")
        raw = response.read(maximum + 1)
        if len(raw) > maximum:
            raise UpdateCheckError("GitHub 返回的发行信息过大。")
        document = json.loads(raw)
        if not isinstance(document, dict):
            raise UpdateCheckError("GitHub 返回的发行信息无效。")
        if document.get("draft") is not False or document.get("prerelease") is not False:
            raise UpdateCheckError("发行信息不是正式稳定版本，已忽略。")
        tag = document.get("tag_name")
        try:
            release_version(tag)
        except ValueError as error:
            raise UpdateCheckError("发行标签不是有效的稳定版本号，已忽略。") from error
        # Do not trust html_url/assets URLs returned by an external JSON document.
        return tag, f"https://github.com/{repository}/releases/tag/{tag}"
    except UpdateCheckError:
        raise
    except (OSError, ValueError, http.client.HTTPException) as error:
        raise UpdateCheckError("无法连接 GitHub 或读取发行信息，请稍后重试。") from error
    finally:
        connection.close()


class UpdateChecker:
    """One read-only check at a time; cache success for 10 minutes, errors for 30s."""
    def __init__(self, current, repository=None, configuration_error=""):
        self.current = current
        self.repository = repository
        self.configuration_error = configuration_error
        self.lock = threading.Lock()
        self.cached = None
        self.expires_at = 0

    def check(self):
        # Holding this lock across the bounded request coalesces simultaneous clicks
        # from different clients, without creating an additional worker per click.
        with self.lock:
            if self.cached is not None and time.monotonic() < self.expires_at:
                return {**self.cached, "cached": True}
            result = {"current": self.current, "latest": None, "status": "unconfigured",
                      "release_url": None, "repository": self.repository,
                      "message": "尚未配置发布仓库，请在服务端配置后再检查。"}
            if self.configuration_error:
                result.update(status="error", message=self.configuration_error)
            elif self.repository:
                try:
                    current = release_version(self.current)
                    tag, release_url = latest_github_release(self.repository)
                    latest = release_version(tag)
                    available = latest > current
                    message = (f"发现新版本 {tag}。请查看发布页面，备份后手动升级。" if available
                               else "当前已是最新版本。" if latest == current
                               else "当前版本高于公开发行版，无需降级。")
                    result.update(latest=".".join(map(str, latest)),
                                  status="available" if available else "up_to_date",
                                  release_url=release_url, message=message)
                except (UpdateCheckError, ValueError) as error:
                    result.update(status="error", message=str(error))
            result["checked_at"] = time.time()
            self.cached = result
            self.expires_at = time.monotonic() + (30 if result["status"] == "error" else 600)
            return {**result, "cached": False}


class ReaderError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def natural_key(value: str) -> tuple:
    # Comparing digit strings avoids both lexical 10-before-2 ordering and huge
    # integer conversions for unusual filenames.
    result = []
    for part in re.split(r"([0-9]+)", value.casefold()):
        if part.isascii() and part.isdigit():
            digits = part.lstrip("0") or "0"
            result.append((1, len(digits), digits, len(part)))
        else:
            result.append((0, part))
    return tuple(result)


def title_date_prefix(title: str) -> str:
    """Return a valid YYYY-MM-DD date at the start of a source title."""
    prefix = re.match(r"^([0-9]{4}-[0-9]{2}-[0-9]{2})(?!\d)", title)
    if prefix:
        try:
            return date.fromisoformat(prefix.group(1)).isoformat()
        except ValueError:
            pass
    return ""


def is_hidden(name: str) -> bool:
    return name.startswith(".") or name == "__MACOSX" or name.startswith("@")


def is_link_node(attributes) -> bool:
    return stat.S_ISLNK(attributes.st_mode) or bool(
        getattr(attributes, "st_file_attributes", 0)
        & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    )


def safe_scan_directory(path: Path) -> bool:
    try:
        return not is_link_node(path.lstat())
    except OSError:
        return False


def safe_relative(value: str) -> tuple[str, ...]:
    path = PurePosixPath(value)
    if path.is_absolute() or "\\" in value or any(p in ("..", "") for p in path.parts):
        raise ReaderError("文件路径无效。", 400)
    if any(is_hidden(p) for p in path.parts):
        raise ReaderError("无法读取隐藏文件。", 404)
    return path.parts


def open_library_file(root: Path, relative: str):
    """Open a regular file without following library symlinks.

    Linux (the Docker runtime) resolves every component with O_NOFOLLOW and
    directory-relative file descriptors, so a concurrent symlink replacement
    cannot redirect a media read outside the mounted library.
    """
    parts = safe_relative(relative)
    if not parts:
        raise ReaderError("图片文件不存在。", 404)
    if os.name == "posix" and hasattr(os, "O_NOFOLLOW"):
        directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            for part in parts[:-1]:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                                dir_fd=directory)
                os.close(directory)
                directory = child
            descriptor = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
        finally:
            os.close(directory)
        try:
            if not stat.S_ISREG(os.fstat(descriptor).st_mode):
                raise ReaderError("只能读取普通图片文件。", 404)
            return os.fdopen(descriptor, "rb")
        except BaseException:
            os.close(descriptor)
            raise
    candidate = root.joinpath(*parts)
    current = root
    for part in parts:
        current = current / part
        attributes = current.lstat()
        if is_link_node(attributes):
            raise ReaderError("出于安全考虑，写真库中的符号链接不会被读取。", 404)
    # All components were checked for Windows symlinks/junctions above. Strict
    # realpath calls are unavailable in some Windows sandbox environments even
    # for readable files, so use the already validated lexical descendant here.
    if not candidate.is_relative_to(root) or not candidate.is_file():
        raise ReaderError("图片文件不在写真库中。", 404)
    handle = candidate.open("rb")
    if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
        handle.close()
        raise ReaderError("只能读取普通图片文件。", 404)
    return handle


def check_zip_directory(handle) -> None:
    """Bound central-directory allocations before zipfile parses an archive."""
    handle.seek(0, os.SEEK_END)
    length = handle.tell()
    handle.seek(max(0, length - 65557))
    tail = handle.read(65557)
    offset = tail.rfind(b"PK\x05\x06")
    if offset < 0 or offset + 22 > len(tail):
        raise ReaderError("压缩包已损坏，找不到 ZIP 目录。", 422)
    _, disk, directory_disk, disk_count, count, directory_size, _, comment_size = (
        struct.unpack_from("<4s4H2LH", tail, offset)
    )
    if offset + 22 + comment_size != len(tail):
        raise ReaderError("压缩包的 ZIP 目录无效。", 422)
    if disk or directory_disk or disk_count != count:
        raise ReaderError("暂不支持分卷 ZIP 压缩包。", 422)
    if count == 65535 or directory_size == 0xFFFFFFFF:
        # ZIP64 locator directly precedes the ordinary end record.
        end_offset = length - len(tail) + offset
        if end_offset < 20:
            raise ReaderError("ZIP64 压缩包目录无效。", 422)
        handle.seek(end_offset - 20)
        locator = handle.read(20)
        if len(locator) != 20 or locator[:4] != b"PK\x06\x07":
            raise ReaderError("ZIP64 压缩包目录无效。", 422)
        _, zip64_disk, zip64_offset, disks = struct.unpack("<4sLQL", locator)
        if zip64_disk or disks != 1:
            raise ReaderError("暂不支持分卷 ZIP64 压缩包。", 422)
        handle.seek(zip64_offset)
        record = handle.read(56)
        if len(record) != 56 or record[:4] != b"PK\x06\x06":
            raise ReaderError("ZIP64 压缩包目录无效。", 422)
        values = struct.unpack("<4sQ2H2L4Q", record)
        if values[4] or values[5] or values[6] != values[7]:
            raise ReaderError("暂不支持分卷 ZIP64 压缩包。", 422)
        count, directory_size = values[7], values[8]
    if count > MAX_ZIP_ENTRIES or directory_size > MAX_ZIP_DIRECTORY_BYTES:
        raise ReaderError("压缩包目录过大，请将写真拆成较小的分卷。", 422)
    handle.seek(0)


def archive_image_name(name):
    path = PurePosixPath(name)
    return (bool(path.parts) and not path.is_absolute() and ".." not in path.parts
            and "\\" not in name and ":" not in path.parts[0]
            and not any(is_hidden(part) for part in path.parts)
            and path.suffix.lower() in IMAGE_TYPES)


def archive_pages(handle) -> list[str]:
    check_zip_directory(handle)
    with zipfile.ZipFile(handle) as archive:
        entries = archive.infolist()
        if len(entries) > MAX_ZIP_ENTRIES:
            raise ReaderError("压缩包中的文件过多。", 422)
        pages, seen, total = [], set(), 0
        for info in entries:
            if info.is_dir():
                continue
            name = info.filename
            if not archive_image_name(name):
                continue
            if name in seen:
                raise ReaderError("压缩包中存在重名图片，请整理后重新扫描。", 422)
            seen.add(name)
            validate_archive_image(info)
            if info.file_size <= 0:
                continue
            total += info.file_size
            if total > MAX_BOOK_BYTES:
                raise ReaderError("压缩包解压后的图片超过 8 GiB，请拆成分卷。", 422)
            pages.append(name)
            if len(pages) > MAX_PAGES:
                raise ReaderError("单本写真超过 10,000 页，请拆成分卷。", 422)
        return sorted(pages, key=natural_key)


def rar_images(archive):
    seen, total = set(), 0
    for entry in archive.entries(MAX_ZIP_ENTRIES):
        if not archive_image_name(entry.name):
            continue
        if entry.linked or entry.mode != stat.S_IFREG:
            raise RarError("压缩包中的图片需要是普通文件。")
        if entry.encrypted:
            raise RarError("暂不支持加密的 RAR 压缩包。")
        if entry.name in seen:
            raise RarError("压缩包中存在重名图片，请整理后重新扫描。")
        seen.add(entry.name)
        if entry.size <= 0:
            continue
        if entry.size > MAX_RAR_PAGE_BYTES:
            raise RarError("RAR 中有单页图片超过 128 MiB。")
        total += entry.size
        if total > MAX_BOOK_BYTES or len(seen) > MAX_PAGES:
            raise RarError("RAR 压缩包的图片超过 8 GiB 或 10,000 页。")
        yield entry


def validate_archive_image(info):
    if stat.S_ISLNK(info.external_attr >> 16):
        raise ReaderError("压缩包中的图片不能是符号链接。", 422)
    if info.flag_bits & 1:
        raise ReaderError("暂不支持加密的写真压缩包。", 422)
    # ZIP-LZMA dictionary sizes are controlled by the input and can allocate far
    # more memory than the page itself. Common CBZ STORE/DEFLATE remain supported.
    if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED, zipfile.ZIP_BZIP2):
        raise ReaderError("压缩方式不支持，请将写真重新打包为普通 ZIP 或 CBZ。", 422)
    if info.file_size > MAX_BOOK_BYTES:
        raise ReaderError("压缩包解压后的图片超过 8 GiB，请拆成分卷。", 422)
    if info.file_size > 1024 * 1024 and info.file_size / max(1, info.compress_size) > 200:
        raise ReaderError("图片压缩比例异常，已跳过此压缩包。", 422)


class Library:
    def __init__(self, root: Path, data: Path, password: str, scan_interval: float, *, roots=None,
                 on_database_upgrade=None):
        # Preserve the primary boundary for existing callers/configuration. Each
        # additional boundary keeps its lexical path so links can be rejected.
        if roots is not None and not isinstance(roots, (list, tuple)):
            raise ValueError("根文件夹需要是路径数组。")
        configured = [root, *(roots or [])]
        self.roots = []
        for value in configured:
            if not isinstance(value, (str, os.PathLike)) or not str(value) or "\0" in str(value):
                raise ValueError("根文件夹路径无效。")
            candidate = Path(os.path.abspath(value))
            if candidate not in self.roots:
                self.roots.append(candidate)
        if len(self.roots) > 20:
            raise ValueError("最多可以配置 20 个根文件夹。")
        self.root = self.roots[0]
        self.data = data.resolve()
        self.data.mkdir(parents=True, exist_ok=True)
        self.database = self.data / "library.sqlite3"
        self.service_lock = DataDirectoryLock(self.data)
        if not self.service_lock.acquire():
            raise RuntimeError("此资料目录正在使用，请先停止正在运行的阅读器。")
        try:
            with database_upgrade(self.database, on_database_upgrade) as backup:
                self.migration_backup = backup
                self._initialize_runtime(password, scan_interval)
        except BaseException:
            self.service_lock.release()
            raise

    def _initialize_runtime(self, password, scan_interval):
        self.password = password
        self.scan_interval = scan_interval
        self.scan_timer_condition = threading.Condition()
        self.scan_timer_revision = 0
        self.periodic_thread = None
        self.stop_event = threading.Event()
        self.state_lock = threading.RLock()
        self.scanning = False
        self.scan_thread = None
        self.last_scan = None
        self.errors = []
        self.pending_scans = set()
        self.pending_scan_targets = {}
        self.current_scan = None
        self.scan_activity_lock = threading.Lock()
        self.scan_activity = None
        self.scan_event_condition = threading.Condition()
        self.scan_event_listeners = {}
        self.attempt_lock = threading.Lock()
        self.auth_lock = threading.RLock()
        self.attempts: dict[str, deque] = {}
        self.cover_lock = threading.RLock()
        self.remote_cover_locks = weakref.WeakValueDictionary()
        self.covers = self.data / "covers"
        self.covers.mkdir(exist_ok=True)
        self.avatar_lock = threading.RLock()
        self.avatars = self.data / "avatars"
        self.avatars.mkdir(exist_ok=True)
        self.request_context = threading.local()
        self.request_condition = threading.Condition()
        self.active_requests = 0
        self.request_stopping = False
        self._initialize_database()
        migrate_accounts(self.database)
        # Add chapter offsets after the legacy single-account tables have been
        # migrated, so existing reading records survive the schema upgrade.
        with closing(self.connect()) as connection, connection:
            for table in ("progress", "bookmarks"):
                if "position" not in {row["name"] for row in connection.execute(f"PRAGMA table_info({table})")}:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN position REAL NOT NULL DEFAULT 0")
        self.signing_key = self._load_secret()
        self.network = NetworkSettings(self)
        self.webdav = WebDAVStorage(self, ReaderError)
        self.task_scheduler = SharedTaskScheduler(self, ReaderError)
        self.task_runs = TaskRunHistory(self)
        self.change_monitor = LibraryChangeMonitor(
            data=self.data, routes=self._incremental_routes, directory=self._watch_directory,
            classify=self._scan_event_kind, hidden=is_hidden, submit=self._queue_incremental_scan)
        self.transcoding = TranscodingManager(self, ReaderError)
        self.image_search = ImageSearchManager(self, ReaderError)
        self.library_covers = LibraryCoverManager(self, ReaderError)
        self.cache_manager = CacheManager(self, library_cover_manager=self.library_covers)
        self.pdf = PdfManager(self)
        self.epub = EpubManager(self, ReaderError)
        self.sharing = SharingManager(self, ReaderError)
        self.cache_manager.register_category("pdf", self.pdf)
        self.source_pages = SourcePageCache(self.data, cancelled=self.stop_event.is_set)
        self._catalog_nonce = secrets.token_bytes(32)
        self._initialize_catalog_revision()

    def _initialize_catalog_revision(self):
        """Track observable catalogue changes, never decoder/cache heartbeat writes.

        Install after every manager has migrated its tables. Recreating these
        small triggers also recovers them after a manager rebuilds a table.
        """
        watched = {
            "books": None, "media_libraries": None, "book_metadata": None,
            "models": None, "book_models": None, "users": None,
            "user_libraries": None, "user_hidden_libraries": None,
            "progress": None, "favorites": None, "bookmarks": None,
            "reading_preferences": None,
            "tc_settings": ("enabled",), "tc_books": ("published", "decision"),
            "library_cover_cache": ("selection", "source_signature", "generation",
                "ready_signature", "cache_file", "cache_etag", "deferred", "retry_after", "error"),
        }
        with closing(self.connect()) as connection, connection:
            connection.execute("""CREATE TABLE IF NOT EXISTS catalog_revision (
                id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL DEFAULT 1)""")
            connection.execute("INSERT OR IGNORE INTO catalog_revision(id) VALUES(1)")
            for table, selected in watched.items():
                columns = [row["name"] for row in connection.execute(f'PRAGMA table_info("{table}")')]
                if not columns:
                    raise RuntimeError("A catalogue source table is missing: " + table)
                # Reading-history timestamps affect recent order. A routine
                # scan/profile maintenance timestamp alone does not redraw a
                # catalogue; scan transitions are represented in the token.
                selected = columns if selected is None else [name for name in selected if name in columns]
                if table == "media_libraries":
                    selected = [name for name in selected if name != "last_scan"]
                elif table == "users":
                    selected = [name for name in selected if name != "updated_at"]
                changed = " OR ".join(f'OLD."{name}" IS NOT NEW."{name}"' for name in selected)
                for operation in ("insert", "update", "delete"):
                    name = f"catalog_revision_{table}_{operation}"
                    connection.execute(f'DROP TRIGGER IF EXISTS "{name}"')
                    condition = " WHEN " + changed if operation == "update" else ""
                    connection.execute(f'''CREATE TRIGGER "{name}" AFTER {operation.upper()} ON "{table}"{condition}
                        BEGIN UPDATE catalog_revision SET value=value+1 WHERE id=1; END''')

    @staticmethod
    def _visible_library_scope(actor):
        clause = "l.id NOT IN (SELECT library_id FROM user_hidden_libraries WHERE user_id=?)"
        arguments = [actor["id"]]
        if actor["role"] != "admin":
            clause += " AND l.id IN (SELECT library_id FROM user_libraries WHERE user_id=?)"
            arguments.append(actor["id"])
        return clause, arguments

    def catalog_status(self):
        """Cheap, account-scoped invalidation token; never plans/generates covers."""
        with self.state_lock, closing(self.connect()) as connection:
            connection.execute("BEGIN")
            actor = self._actor(connection)
            revision = connection.execute("SELECT value FROM catalog_revision WHERE id=1").fetchone()[0]
            clause, arguments = self._visible_library_scope(actor)
            rows = connection.execute("""SELECT l.id,c.selection,c.source_signature,c.ready_signature,
                c.cache_file,c.deferred,c.retry_after FROM media_libraries l
                LEFT JOIN library_cover_cache c ON c.library_id=l.id WHERE """ + clause, arguments).fetchall()
            active = self.pending_scans | ({self.current_scan} if self.current_scan else set())
            scanning_ids = sorted(row["id"] for row in rows if row["id"] in active)
            now = time.time()
            cover_pending = any(row["selection"] and json.loads(row["selection"])
                and (row["ready_signature"] != row["source_signature"] or not row["cache_file"])
                and not row["deferred"] and row["retry_after"] <= now and not self.stop_event.is_set()
                for row in rows)
            identity = json.dumps([actor["id"], actor["role"], actor["permissions"], revision,
                                   scanning_ids, bool(cover_pending)], separators=(",", ":")).encode()
            token = hmac.new(self._catalog_nonce, identity, hashlib.sha256).hexdigest()
            return {"revision": token, "scanning": bool(scanning_ids), "cover_pending": bool(cover_pending)}

    def connect(self):
        connection = sqlite3.connect(self.database, timeout=20)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        return connection

    def _initialize_database(self):
        with closing(self.connect()) as connection:
            connection.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS books (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, series TEXT NOT NULL,
                    path TEXT NOT NULL, format TEXT NOT NULL, page_count INTEGER NOT NULL,
                    size INTEGER NOT NULL, modified REAL NOT NULL, added_at REAL NOT NULL,
                    pages TEXT NOT NULL, signature TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
                );
                CREATE TABLE IF NOT EXISTS progress (
                    book_id TEXT PRIMARY KEY REFERENCES books(id), page INTEGER NOT NULL,
                    completed INTEGER NOT NULL DEFAULT 0, updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS favorites (
                    book_id TEXT PRIMARY KEY REFERENCES books(id), favorite INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS books_active ON books(active);
                CREATE TABLE IF NOT EXISTS media_libraries (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL,
                    reading_mode TEXT NOT NULL DEFAULT 'single',
                    reading_direction TEXT NOT NULL DEFAULT 'ltr',
                    exclude_rules TEXT NOT NULL DEFAULT '[]',
                    default_author TEXT NOT NULL DEFAULT '',
                    hide_date_prefix INTEGER NOT NULL DEFAULT 0,
                    revision INTEGER NOT NULL DEFAULT 1, created_at REAL NOT NULL,
                    last_scan REAL, errors TEXT NOT NULL DEFAULT '[]'
                );
                CREATE TABLE IF NOT EXISTS book_metadata (
                    book_id TEXT PRIMARY KEY REFERENCES books(id),
                    title TEXT, release_date TEXT NOT NULL DEFAULT '',
                    cover_page INTEGER NOT NULL DEFAULT 0,
                    reading_direction_override TEXT,
                    reading_mode_override TEXT,
                    release_date_manual INTEGER NOT NULL DEFAULT 0,
                    models_manual INTEGER NOT NULL DEFAULT 0,
                    folder_model_id TEXT REFERENCES models(id)
                );
                CREATE TABLE IF NOT EXISTS models (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL,
                    normalized_name TEXT NOT NULL UNIQUE
                );
                CREATE TABLE IF NOT EXISTS book_models (
                    book_id TEXT NOT NULL REFERENCES books(id),
                    model_id TEXT NOT NULL REFERENCES models(id),
                    position INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(book_id,model_id)
                );
                CREATE INDEX IF NOT EXISTS book_models_model ON book_models(model_id);
                CREATE TABLE IF NOT EXISTS model_folder_names (
                    normalized_name TEXT PRIMARY KEY,
                    model_id TEXT NOT NULL REFERENCES models(id)
                );
                CREATE TABLE IF NOT EXISTS suppressed_model_names (
                    normalized_name TEXT PRIMARY KEY
                );
                CREATE TABLE IF NOT EXISTS bookmarks (
                    id TEXT PRIMARY KEY, book_id TEXT NOT NULL REFERENCES books(id),
                    page INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL, UNIQUE(book_id,page)
                );
                CREATE TABLE IF NOT EXISTS owner_account (
                    id INTEGER PRIMARY KEY CHECK(id=1),
                    username TEXT NOT NULL, normalized_username TEXT NOT NULL UNIQUE,
                    display_name TEXT NOT NULL, avatar_color TEXT NOT NULL DEFAULT '#ea5098',
                    password_hash TEXT NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS auth_sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER REFERENCES owner_account(id),
                    created_at REAL NOT NULL, expires_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
            """)
            library_columns = {row["name"] for row in connection.execute("PRAGMA table_info(media_libraries)")}
            if "media_type" not in library_columns:
                connection.execute("ALTER TABLE media_libraries ADD COLUMN media_type TEXT NOT NULL DEFAULT 'manga_jp'")
            if "hide_date_prefix" not in library_columns:
                connection.execute("ALTER TABLE media_libraries ADD COLUMN hide_date_prefix INTEGER NOT NULL DEFAULT 0")
            if "paths" not in library_columns:
                connection.execute("ALTER TABLE media_libraries ADD COLUMN paths TEXT NOT NULL DEFAULT '[]'")
            if "default_author_id" not in library_columns:
                connection.execute("ALTER TABLE media_libraries ADD COLUMN default_author_id TEXT REFERENCES models(id)")
            if "display_order" not in library_columns:
                connection.execute("ALTER TABLE media_libraries ADD COLUMN display_order INTEGER")
            if "incremental_scan" not in library_columns:
                connection.execute("ALTER TABLE media_libraries ADD COLUMN incremental_scan INTEGER NOT NULL DEFAULT 0")
            if "webdav_scan_interval" not in library_columns:
                # Keep existing remote libraries on their previous schedule.
                connection.execute("ALTER TABLE media_libraries ADD COLUMN webdav_scan_interval INTEGER NOT NULL DEFAULT -1")
            if "webdav_last_scan" not in library_columns:
                connection.execute("ALTER TABLE media_libraries ADD COLUMN webdav_last_scan REAL")
            if "webdav_precache" not in library_columns:
                connection.execute("ALTER TABLE media_libraries ADD COLUMN webdav_precache INTEGER NOT NULL DEFAULT 0")
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(books)")}
            if "library_id" not in columns:
                connection.execute("ALTER TABLE books ADD COLUMN library_id TEXT")
                if connection.execute("SELECT 1 FROM books LIMIT 1").fetchone():
                    # Preserve v1 identifiers: progress and favorites reference
                    # these IDs. The namespace applies only to newly added books.
                    legacy_id = secrets.token_hex(12)
                    connection.execute("""INSERT INTO media_libraries
                        (id,name,path,created_at) VALUES(?,?,?,?)""",
                        (legacy_id, "我的漫画", str(self.root), time.time()))
                    connection.execute("UPDATE books SET library_id=?", (legacy_id,))
                    old_scan = connection.execute("SELECT value FROM metadata WHERE key='last_scan'").fetchone()
                    old_errors = connection.execute("SELECT value FROM metadata WHERE key='scan_errors'").fetchone()
                    connection.execute("UPDATE media_libraries SET last_scan=?,errors=? WHERE id=?",
                        (float(old_scan["value"]) if old_scan else None,
                         old_errors["value"] if old_errors else "[]", legacy_id))
            if "scan_revision" not in columns:
                connection.execute("ALTER TABLE books ADD COLUMN scan_revision INTEGER NOT NULL DEFAULT 0")
            if "source_root" not in columns:
                connection.execute("ALTER TABLE books ADD COLUMN source_root TEXT NOT NULL DEFAULT ''")
                connection.execute("""UPDATE books SET source_root=COALESCE(
                    (SELECT path FROM media_libraries WHERE id=books.library_id),'')""")
            connection.execute("CREATE INDEX IF NOT EXISTS books_scan_source ON books(library_id,source_root,path)")
            if "removed" not in columns:
                connection.execute("ALTER TABLE books ADD COLUMN removed INTEGER NOT NULL DEFAULT 0")
            if "pdf_sizes" not in columns:
                connection.execute("ALTER TABLE books ADD COLUMN pdf_sizes TEXT NOT NULL DEFAULT '[]'")
            if "epub_metadata" not in columns:
                connection.execute("ALTER TABLE books ADD COLUMN epub_metadata TEXT NOT NULL DEFAULT '{}'")
            if "webdav_versions" not in columns:
                connection.execute("ALTER TABLE books ADD COLUMN webdav_versions TEXT NOT NULL DEFAULT ''")
            for table in ("models", "owner_account"):
                avatar_columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})")}
                if "avatar_file" not in avatar_columns:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN avatar_file TEXT NOT NULL DEFAULT ''")
                if "avatar_revision" not in avatar_columns:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN avatar_revision INTEGER NOT NULL DEFAULT 0")
            metadata_columns = {row["name"] for row in connection.execute("PRAGMA table_info(book_metadata)")}
            if "release_date_manual" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN release_date_manual INTEGER NOT NULL DEFAULT 0")
                # The old editor submitted even an empty date on every save.
                # Preserve those values because an intentional clear cannot be
                # distinguished from an unset date in the previous schema.
                connection.execute("UPDATE book_metadata SET release_date_manual=1")
            if "models_manual" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN models_manual INTEGER NOT NULL DEFAULT 0")
                connection.execute("INSERT OR IGNORE INTO book_metadata(book_id) SELECT DISTINCT book_id FROM book_models")
                # Old metadata dialogs also submitted empty model selections;
                # keep them as deliberate choices when upgrading.
                connection.execute("UPDATE book_metadata SET models_manual=1")
            if "folder_model_id" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN folder_model_id TEXT REFERENCES models(id)")
            if "models_auto_suppressed" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN models_auto_suppressed INTEGER NOT NULL DEFAULT 0")
            if "reading_mode_override" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN reading_mode_override TEXT")
            if "cover_source" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN cover_source TEXT NOT NULL DEFAULT 'page'")
            if "cover_file" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN cover_file TEXT NOT NULL DEFAULT ''")
            if "cover_revision" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN cover_revision INTEGER NOT NULL DEFAULT 0")
            if "magazine_info" not in metadata_columns:
                connection.execute("ALTER TABLE book_metadata ADD COLUMN magazine_info TEXT NOT NULL DEFAULT ''")
            for row in connection.execute("SELECT id,path,paths,default_author,default_author_id FROM media_libraries").fetchall():
                if not json.loads(row["paths"]):
                    connection.execute("UPDATE media_libraries SET paths=? WHERE id=?",
                                       (json.dumps([row["path"]], ensure_ascii=False), row["id"]))
                if row["default_author"] and not row["default_author_id"]:
                    # Old free-text defaults become one reusable registry entry.
                    author_id = self._folder_model(connection, row["default_author"])
                    connection.execute("UPDATE media_libraries SET default_author_id=? WHERE id=?",
                                       (author_id, row["id"]))
            connection.execute("CREATE INDEX IF NOT EXISTS books_library ON books(library_id,active)")
            for row in connection.execute("SELECT key, value FROM metadata"):
                if row["key"] == "last_scan":
                    self.last_scan = float(row["value"])
                elif row["key"] == "scan_errors":
                    self.errors = json.loads(row["value"])
            connection.commit()

    def _allowed_root(self, candidate):
        # Path.is_relative_to returns False across Windows drives as well as
        # siblings; string-prefix checks would admit e.g. C:\\Photos-private.
        matches = [root for root in self.roots if candidate.is_relative_to(root)]
        if not matches:
            raise ReaderError("只能选择已配置根文件夹范围内的目录。", 403)
        # Overlapping configured roots are harmless. Use the closest boundary
        # so browsing never climbs from one selected root into another.
        return max(matches, key=lambda root: len(root.parts))

    def _directory_path(self, value):
        if not isinstance(value, str) or not value or len(value) > 4096 or "\0" in value:
            raise ReaderError("请选择有效的写真目录。")
        candidate = Path(value)
        if not candidate.is_absolute() or ".." in candidate.parts:
            raise ReaderError("目录需要使用已配置根文件夹范围内的绝对路径，不能包含 ..。")
        boundary = self._allowed_root(candidate)
        relative = candidate.relative_to(boundary)
        if candidate == self.data or candidate.is_relative_to(self.data):
            raise ReaderError("不能将阅读器的数据目录设为写真库。", 403)
        current = boundary
        try:
            # A nested configured root must not conceal an escaping link in an
            # ancestor (including a Windows junction above the selected root).
            if any(is_link_node(ancestor.lstat()) for ancestor in boundary.parents):
                raise ReaderError("根文件夹路径不能包含符号链接或联接。", 403)
            if is_link_node(current.lstat()) or not current.is_dir():
                raise ReaderError("根文件夹无效，请检查已配置的目录路径和访问权限。", 422)
            for part in relative.parts:
                if is_hidden(part):
                    raise ReaderError("不能选择隐藏目录。", 403)
                current = current / part
                info = current.lstat()
                if is_link_node(info) or not stat.S_ISDIR(info.st_mode):
                    raise ReaderError("目录不能包含符号链接、联接或非目录项目。", 403)
            # Check permission without creating anything in a read-only mount.
            with os.scandir(candidate):
                pass
        except OSError as error:
            raise ReaderError("目录不存在或无法读取，请检查目录路径和访问权限。", 422) from error
        return candidate

    def directories(self, value=None):
        self.require_admin()
        if isinstance(value, str) and value.startswith(DAV_PREFIX):
            return self.webdav.browse(value)
        path = self._directory_path(str(self.root) if value is None else value)
        directories = []
        try:
            with os.scandir(path) as entries:
                for entry in entries:
                    if is_hidden(entry.name):
                        continue
                    try:
                        child = self._directory_path(str(path / entry.name))
                    except ReaderError:
                        continue
                    directories.append({"name": entry.name, "path": str(child)})
        except OSError as error:
            raise ReaderError("无法列出此目录，请检查目录访问权限。", 422) from error
        directories.sort(key=lambda item: natural_key(item["name"]))
        boundary = self._allowed_root(path)
        return {"root_path": str(boundary), "root_paths": [str(root) for root in self.roots], "path": str(path),
                "parent": None if path == boundary else str(path.parent),
                "directories": directories}

    @staticmethod
    def _library_export(row, scanning=False):
        result = {key: row[key] for key in ("id", "name", "path", "media_type", "reading_mode",
                  "reading_direction", "default_author", "default_author_id", "last_scan")}
        result["default_author"] = row["default_author_name"] or row["default_author"]
        result["paths"] = json.loads(row["paths"]) or [row["path"]]
        result["exclude_rules"] = json.loads(row["exclude_rules"])
        result["hide_date_prefix"] = bool(row["hide_date_prefix"])
        result["incremental_scan"] = bool(row["incremental_scan"])
        result["webdav_scan_interval"] = row["webdav_scan_interval"]
        result["webdav_precache"] = bool(row["webdav_precache"])
        result["errors"] = [{key: value for key, value in error.items() if key != "scan_scope"}
                            for error in json.loads(row["errors"])]
        result["book_count"] = row["book_count"]
        result["scanning"] = scanning
        return result

    def libraries(self, include_hidden=False, *, include_covers=True):
        with self.state_lock, closing(self.connect()) as connection:
            rows = connection.execute(f"""SELECT l.*, author.name AS default_author_name, COUNT(b.id) AS book_count
                FROM media_libraries l LEFT JOIN books b ON b.library_id=l.id AND b.active=1
                AND {catalogue_visibility()}
                LEFT JOIN models author ON author.id=l.default_author_id
                GROUP BY l.id ORDER BY {LIBRARY_ORDER_SQL}""").fetchall()
            libraries = [self._library_export(row, row["id"] == self.current_scan or
                          row["id"] in self.pending_scans) for row in rows]
            actor = self._actor(connection)
            hidden = set() if include_hidden else {row[0] for row in connection.execute(
                "SELECT library_id FROM user_hidden_libraries WHERE user_id=?", (actor["id"],))}
            if actor["role"] != "admin":
                allowed = {row[0] for row in connection.execute(
                    "SELECT library_id FROM user_libraries WHERE user_id=?", (actor["id"],))}
                libraries = [item for item in libraries if item["id"] in allowed]
            libraries = [item for item in libraries if item["id"] not in hidden]
        if include_covers and not include_hidden:
            cover_metadata = self.library_covers.metadata_many([item["id"] for item in libraries])
            for item in libraries:
                item["cover"] = cover_metadata.get(item["id"])
        return {"libraries": libraries, "root_path": str(self.root) if actor["role"] == "admin" else None,
                "root_paths": [str(root) for root in self.roots] if actor["role"] == "admin" else []}

    def order_libraries(self, body):
        with self.state_lock, closing(self.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self.require_admin(connection)
            kind = body.get("kind")
            ids = body.get("ids")
            previous = body.get("previous_ids")
            if kind not in ("photo", "magazine") or set(body) - {"kind", "ids", "previous_ids"}:
                raise ReaderError("请选择写真库或杂志库排序。")
            orders = (ids, previous) if "previous_ids" in body else (ids,)
            for order in orders:
                if (not isinstance(order, list) or any(not isinstance(item, str) or
                        not re.fullmatch(r"[a-f0-9]{24}", item) for item in order) or len(set(order)) != len(order)):
                    raise ReaderError("媒体库排序需要提供不重复的有效 ID。")
            actor = self._actor(connection)
            rows = connection.execute(f"""SELECT l.id,l.media_type,h.library_id IS NULL AS visible
                FROM media_libraries l LEFT JOIN user_hidden_libraries h ON h.library_id=l.id AND h.user_id=?
                ORDER BY {LIBRARY_ORDER_SQL}""", (actor["id"],)).fetchall()
            magazine = kind == "magazine"
            current = [row["id"] for row in rows if row["visible"] and (row["media_type"] == "magazine") == magazine]
            if ids == current:
                return {"ids": ids}
            targets = set(current)
            if set(ids) != targets or previous is not None and previous != current:
                raise ReaderError("媒体库列表或顺序已变化，请刷新后重试。", 409)
            # Reuse the visible group's slots so hidden libraries and the
            # other group keep their positions in the full catalogue.
            arranged = iter(ids)
            ordered_ids = (next(arranged) if row["id"] in targets else row["id"] for row in rows)
            connection.executemany("UPDATE media_libraries SET display_order=? WHERE id=? AND display_order IS NOT ?",
                                   ((position, library_id, position) for position, library_id in enumerate(ordered_ids)))
        return {"ids": ids}

    def my_libraries(self):
        with closing(self.connect()) as connection:
            actor = self._actor(connection)
            if actor["role"] == "admin":
                rows = connection.execute("""SELECT l.id,l.name,l.media_type,h.library_id IS NULL AS visible
                    FROM media_libraries l LEFT JOIN user_hidden_libraries h ON h.library_id=l.id AND h.user_id=?
                    ORDER BY l.name,l.id""", (actor["id"],))
            else:
                rows = connection.execute("""SELECT l.id,l.name,l.media_type,h.library_id IS NULL AS visible
                    FROM user_libraries ul JOIN media_libraries l ON l.id=ul.library_id
                    LEFT JOIN user_hidden_libraries h ON h.user_id=ul.user_id AND h.library_id=ul.library_id
                    WHERE ul.user_id=? ORDER BY l.name,l.id""", (actor["id"],))
            return {"libraries": [{**dict(row), "visible": bool(row["visible"])} for row in rows]}

    def save_my_libraries(self, body):
        values = body.get("visible_library_ids")
        if set(body) != {"visible_library_ids"} or not isinstance(values, list) or len(values) > 500 or any(
                not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{24}", value) for value in values):
            raise ReaderError("请选择要显示的已授权写真库。")
        with self.auth_lock, closing(self.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            actor = self._actor(connection)
            allowed = {row[0] for row in connection.execute(
                "SELECT id FROM media_libraries" if actor["role"] == "admin" else
                "SELECT library_id FROM user_libraries WHERE user_id=?",
                () if actor["role"] == "admin" else (actor["id"],))}
            if not set(values).issubset(allowed):
                raise ReaderError("写真库不存在或未被授权。", 404)
            connection.execute("DELETE FROM user_hidden_libraries WHERE user_id=?", (actor["id"],))
            connection.executemany("INSERT INTO user_hidden_libraries(user_id,library_id) VALUES(?,?)",
                                   [(actor["id"], item) for item in sorted(allowed - set(values))])
        return self.my_libraries()

    def _library_config(self, library_id, connection=None):
        if not isinstance(library_id, str):
            raise ReaderError("写真库 ID 无效。")
        if connection is None:
            with closing(self.connect()) as own:
                return self._library_config(library_id, own)
        row = connection.execute("""SELECT l.*, author.name AS default_author_name
            FROM media_libraries l LEFT JOIN models author ON author.id=l.default_author_id
            WHERE l.id=?""", (library_id,)).fetchone()
        if row is None:
            raise ReaderError("写真库不存在，请刷新后重试。", 404)
        actor = self._actor(connection)
        if actor["role"] != "admin" and not connection.execute(
                "SELECT 1 FROM user_libraries WHERE user_id=? AND library_id=?",
                (actor["id"], library_id)).fetchone():
            raise ReaderError("写真库不存在，请刷新后重试。", 404)
        result = dict(row)
        result["default_author"] = row["default_author_name"] or row["default_author"]
        return result

    def _library_paths(self, value):
        if not isinstance(value, list) or not 1 <= len(value) <= 20:
            raise ReaderError("写真库目录需要是 1 至 20 个目录组成的数组。")
        roots, groups = [], {True: [], False: []}
        for item in value:
            remote = isinstance(item, str) and item.startswith(DAV_PREFIX)
            path = self.webdav.validate(item) if remote else str(self._directory_path(item))
            root = PurePosixPath(path[len(DAV_PREFIX):]) if remote else Path(path)
            if any(root.is_relative_to(other) or other.is_relative_to(root) for other in groups[remote]):
                raise ReaderError("同一写真库的目录不能重复，也不能互相包含。")
            groups[remote].append(root)
            roots.append(path)
        return roots

    def save_library(self, body, library_id=None):
        self.require_admin()
        with self.state_lock, closing(self.connect()) as connection, connection:
            previous = self._library_config(library_id, connection) if library_id else {}
            media_type = body.get("media_type", previous.get("media_type", "manga_jp"))
            if not isinstance(media_type, str) or media_type not in MEDIA_TYPES:
                raise ReaderError("媒体库类型需要是 manga_jp、manga_kr、comic_us、photo 或 magazine。")
            magazine = media_type == "magazine"
            if previous and magazine != (previous["media_type"] == "magazine"):
                raise ReaderError("请在对应分类中创建新的媒体库。")
            name = body.get("name", previous.get("name", ""))
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 100:
                raise ReaderError(f"{'杂志库' if magazine else '写真库'}名称需要 1 至 100 个字符。")
            roots = body.get("paths") if "paths" in body else (
                [body["path"]] if "path" in body else json.loads(previous.get("paths", "[]")))
            paths = self._library_paths(roots)
            path = paths[0]
            mode = body.get("reading_mode", previous.get("reading_mode", "single"))
            direction = body.get("reading_direction", previous.get("reading_direction", "ltr"))
            if mode not in ("single", "double", "webtoon"):
                raise ReaderError("阅读方式需要是 single、double 或 webtoon。")
            if direction not in ("ltr", "rtl", "ttb"):
                raise ReaderError("阅读方向需要是 ltr、rtl 或 ttb。")
            hide_date_prefix = body.get("hide_date_prefix", bool(previous.get("hide_date_prefix", 0)))
            incremental_scan = body.get("incremental_scan", bool(previous.get("incremental_scan", 0)))
            had_remote = any(p.startswith(DAV_PREFIX) for p in json.loads(previous.get("paths", "[]")))
            interval = body.get("webdav_scan_interval", previous["webdav_scan_interval"] if had_remote else 0)
            precache = body.get("webdav_precache", bool(previous.get("webdav_precache", 0)))
            if type(interval) is not int or interval not in (-1, 0, 3600, 21600, 86400):
                raise ReaderError("请选择有效的网盘扫描间隔。")
            if type(precache) is not bool:
                raise ReaderError("预缓存网盘封面需要是布尔值。")
            if not any(p.startswith(DAV_PREFIX) for p in paths):
                interval, precache = 0, False
            apply_reading_defaults = body.get("apply_reading_defaults", False)
            if type(hide_date_prefix) is not bool:
                raise ReaderError("隐藏作品名称中的日期需要是布尔值。")
            if type(incremental_scan) is not bool:
                raise ReaderError("增量扫描需要是布尔值。")
            if type(apply_reading_defaults) is not bool:
                raise ReaderError("将阅读设置应用于全部作品需要是布尔值。")
            author_id = body.get("default_author_id", previous.get("default_author_id"))
            author = previous.get("default_author", "")
            if magazine:
                author_id, author = None, ""
            elif "default_author_id" in body:
                if author_id is not None and (not isinstance(author_id, str)
                        or not re.fullmatch(r"[a-f0-9]{24}", author_id)):
                    raise ReaderError("默认模特需要选择一位已有模特，或 null 不设置。")
                row = connection.execute("SELECT name FROM models WHERE id=?", (author_id,)).fetchone() if author_id else None
                if author_id and row is None:
                    raise ReaderError("默认模特不存在，请刷新模特列表。")
                author = row["name"] if row else ""
            elif "default_author" in body:
                # Compatibility with earlier clients: one string creates or
                # reuses one model; new clients always send the selected ID.
                author = self._text(body["default_author"], "默认模特", 200, blank=True)
                author_id = self._folder_model(connection, author) if author else None
            rules = body.get("exclude_rules", json.loads(previous.get("exclude_rules", "[]")))
            if (not isinstance(rules, list) or len(rules) > 100
                    or any(not isinstance(rule, str) or len(rule) > 300 or "\0" in rule for rule in rules)):
                raise ReaderError("扫描排除规则需要是文字数组，最多 100 条，每条最多 300 个字符。")
            rules = [rule.strip().replace("\\", "/") for rule in rules
                     if rule.strip() and not rule.strip().startswith("#")]
            index_sources_removed = False
            if library_id is None:
                library_id = secrets.token_hex(12)
                connection.execute("""INSERT INTO media_libraries
                    (id,name,path,paths,media_type,reading_mode,reading_direction,exclude_rules,default_author,
                     default_author_id,hide_date_prefix,incremental_scan,created_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""", (library_id, name.strip(), path,
                    json.dumps(paths, ensure_ascii=False), media_type, mode,
                    direction, json.dumps(rules, ensure_ascii=False), author, author_id, hide_date_prefix, incremental_scan, time.time()))
            else:
                connection.execute("""UPDATE media_libraries SET name=?,path=?,paths=?,media_type=?,reading_mode=?,
                    reading_direction=?,exclude_rules=?,default_author=?,default_author_id=?,hide_date_prefix=?,incremental_scan=?,
                    revision=revision+1 WHERE id=?""",
                    (name.strip(), path, json.dumps(paths, ensure_ascii=False), media_type, mode, direction,
                     json.dumps(rules, ensure_ascii=False), author, author_id, hide_date_prefix, incremental_scan, library_id))
                marks = ",".join("?" for _ in paths)
                # A root removal cannot redirect an old relative page manifest
                # into a different selected root while the rescan is running.
                index_sources_removed = connection.execute(
                    f"UPDATE books SET active=0 WHERE library_id=? AND active=1 AND source_root NOT IN ({marks})",
                    [library_id, *paths]).rowcount > 0
                if index_sources_removed:
                    self.image_search.queue_catalogue_check(connection)
            connection.execute("UPDATE media_libraries SET webdav_scan_interval=?,webdav_precache=? WHERE id=?",
                               (interval, precache, library_id))
            if apply_reading_defaults:
                # Include temporarily excluded or missing books so they still
                # inherit these defaults when a future scan restores them.
                connection.execute("""UPDATE book_metadata SET reading_mode_override=NULL,
                    reading_direction_override=NULL WHERE book_id IN
                    (SELECT id FROM books WHERE library_id=?)""", (library_id,))
            # Publish the edit and its pending scan together under state_lock;
            # a listing must not observe removed roots before polling is active.
            connection.commit()
            self.start_scan(library_id)
        if index_sources_removed:
            self.image_search.wake_catalogue_check()
        if incremental_scan or previous.get("incremental_scan"):
            self.change_monitor.refresh()
        return {"library": next(item for item in self.libraries(include_hidden=True)["libraries"] if item["id"] == library_id)}

    @staticmethod
    def _batch_ids(value):
        if (not isinstance(value, list) or not 1 <= len(value) <= 500
                or any(not isinstance(item, str) or not re.fullmatch(r"[a-f0-9]{24}", item) for item in value)):
            raise ReaderError("请选择 1 至 500 个有效条目。")
        return list(dict.fromkeys(value))

    @staticmethod
    def _validate_targets(connection, table, ids):
        marks = ",".join("?" for _ in ids)
        active = " AND active=1 AND removed=0" if table == "books" else ""
        rows = connection.execute(f"SELECT id FROM {table} WHERE id IN ({marks}){active}", ids).fetchall()
        if len(rows) != len(ids):
            raise ReaderError("部分所选条目已不存在，请刷新后重试。", 404)

    @staticmethod
    def _clear_book_records(connection, ids):
        # These are reader-owned catalogue/state tables only. Source image
        # files are deliberately never passed to any write/delete function.
        for offset in range(0, len(ids), 500):
            batch = ids[offset:offset + 500]
            marks = ",".join("?" for _ in batch)
            for table in ("progress", "favorites", "bookmarks", "reading_preferences", "book_models", "book_metadata",
                          "tc_outputs", "tc_pages", "tc_books"):
                connection.execute(f"DELETE FROM {table} WHERE book_id IN ({marks})", batch)

    def batch_libraries(self, body):
        self.require_admin()
        ids = self._batch_ids(body.get("ids"))
        action = body.get("action")
        if action not in ("remove", "scan"):
            raise ReaderError("写真库批量操作需要是 remove 或 scan。")
        with self.state_lock, self.cover_lock, closing(self.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self._validate_targets(connection, "media_libraries", ids)
            if action == "scan":
                connection.commit()
                # Queue all targets while holding state_lock, after validating
                # the complete batch. No missing ID can cause a partial scan.
                scanning = False
                for library_id in ids:
                    scanning = self.start_scan(library_id) or scanning
                return {"scanning": scanning, "ids": ids}
            marks = ",".join("?" for _ in ids)
            book_ids = [row["id"] for row in connection.execute(
                f"SELECT id FROM books WHERE library_id IN ({marks})", ids)]
            self._clear_book_records(connection, book_ids)
            connection.execute(f"DELETE FROM books WHERE library_id IN ({marks})", ids)
            connection.execute(f"DELETE FROM media_libraries WHERE id IN ({marks})", ids)
            self.image_search.queue_catalogue_check(connection)
            connection.commit()
            self.pending_scans.difference_update(ids)
            for library_id in ids:
                self.pending_scan_targets.pop(library_id, None)
            for book_id in book_ids:
                self._prune_covers(book_id, set())
            self.transcoding.remove_books(book_ids)
            self.image_search.wake_catalogue_check()
        self.pdf.prune()
        self.change_monitor.refresh()
        return {"removed": ids}

    def batch_books(self, body):
        ids = self._batch_ids(body.get("ids"))
        action = body.get("action")
        if action not in ("remove", "favorite", "models"):
            raise ReaderError("作品批量操作需要是 remove、favorite 或 models。")
        if action == "models":
            self.require_permission("edit_metadata")
        for book_id in ids:
            self.book(book_id, internal=True)
        if action == "remove":
            self.require_permission("remove_books")
        favorite = body.get("favorite", True)
        if action == "favorite" and type(favorite) is not bool:
            raise ReaderError("收藏状态需要 true 或 false。")
        with self.state_lock, self.cover_lock, closing(self.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self._validate_targets(connection, "books", ids)
            # Recheck the complete ACL after reserving the write transaction.
            # A grant may have been revoked after the preliminary validation.
            targets = [self._select(connection, book_id) for book_id in ids]
            if any(book is None for book in targets):
                raise ReaderError("部分所选作品不存在或未被授权，请刷新后重试。", 404)
            if action == "models":
                self.require_permission("edit_metadata", connection)
                if any(book["media_type"] == "magazine" for book in targets):
                    raise ReaderError("杂志没有模特关联。")
                model_ids = self._model_ids(connection, body.get("model_ids"))
                connection.executemany("""INSERT INTO book_metadata(book_id,models_manual) VALUES(?,1)
                    ON CONFLICT(book_id) DO UPDATE SET models_manual=1""", [(book_id,) for book_id in ids])
                for book_id in ids:
                    self._replace_book_models(connection, book_id, model_ids)
                return {"updated": ids, "model_ids": model_ids}
            if action == "favorite":
                connection.executemany("""INSERT INTO favorites(user_id,book_id,favorite) VALUES(?,?,?)
                    ON CONFLICT(user_id,book_id) DO UPDATE SET favorite=excluded.favorite""",
                    [(self._actor(connection)["id"], book_id, int(favorite)) for book_id in ids])
                return {"updated": ids, "favorite": favorite}
            self._clear_book_records(connection, ids)
            marks = ",".join("?" for _ in ids)
            # The retained ID/path is a persistent scan exclusion, including
            # while an already running scan is preparing its old snapshot.
            connection.execute(f"UPDATE books SET active=0,removed=1 WHERE id IN ({marks})", ids)
            self.image_search.queue_catalogue_check(connection)
            connection.commit()
            for book_id in ids:
                self._prune_covers(book_id, set())
            self.transcoding.remove_books(ids)
            self.image_search.wake_catalogue_check()
        self.pdf.prune()
        return {"removed": ids}

    @staticmethod
    def _excluded(relative, rules, directory=False):
        value = relative.replace("\\", "/").strip("/").casefold()
        basename = value.rsplit("/", 1)[-1]
        for raw in rules:
            pattern = raw.casefold().lstrip("/")
            directories_only = pattern.endswith("/")
            if directories_only and not directory:
                continue
            pattern = pattern.rstrip("/")
            if pattern and (fnmatch.fnmatchcase(value, pattern) or fnmatch.fnmatchcase(basename, pattern)):
                return True
        return False

    def _open_media_file(self, library_root, relative):
        # Revalidate every read even for cached book manifests. Removing an
        # allowed root never redirects its old paths into a remaining root.
        library_root = self._directory_path(str(library_root))
        boundary = self._allowed_root(library_root)
        prefix = library_root.relative_to(boundary)
        path = (prefix / Path(*safe_relative(relative))).as_posix()
        return open_library_file(boundary, path)

    def _load_secret(self):
        path = self.data / "session.secret"
        try:
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            secret = path.read_bytes()
        else:
            secret = secrets.token_bytes(48)
            with os.fdopen(descriptor, "wb") as handle:
                handle.write(secret)
                handle.flush()
                os.fsync(handle.fileno())
        if len(secret) < 32:
            raise RuntimeError("session.secret 文件无效，请删除该文件后重新启动。")
        # A password change invalidates sessions issued under the old password.
        return hmac.new(secret, self.password.encode("utf-8"), hashlib.sha256).digest()

    def _public_user(self, row, connection=None):
        if row is None:
            return None
        if connection is None:
            with closing(self.connect()) as own:
                return self._public_user(row, own)
        result = {key: row[key] for key in ('id', 'username', 'display_name', 'avatar_color', 'avatar_revision', 'role')}
        result['enabled'] = bool(row['enabled'])
        result['permissions'] = dict.fromkeys(PERMISSION_KEYS, row['role'] == 'admin')
        result['library_ids'] = [item[0] for item in connection.execute(
            'SELECT id FROM media_libraries ORDER BY id' if row['role'] == 'admin' else
            'SELECT library_id FROM user_libraries WHERE user_id=? ORDER BY library_id',
            () if row['role'] == 'admin' else (row['id'],))]
        result['avatar_url'] = (f"/api/avatars/user/{row['id']}?v={row['avatar_revision']}" if row['avatar_file']
                                else '/default-avatar.png?v=1.8')
        return result

    def owner(self, connection=None):
        if connection is not None:
            return connection.execute('SELECT * FROM users WHERE id=1').fetchone()
        with closing(self.connect()) as connection:
            return self.owner(connection)

    @contextmanager
    def acting_as(self, user_id):
        old = getattr(self.request_context, 'user_id', 1)
        self.request_context.user_id = user_id
        try:
            yield self
        finally:
            self.request_context.user_id = old

    def _actor(self, connection=None):
        user_id = getattr(self.request_context, 'user_id', 1)
        if connection is None:
            with closing(self.connect()) as own:
                return self._actor(own)
        row = connection.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
        # Internal catalogue/scan calls retain the historical administrator default.
        # HTTP handlers explicitly initialize user_id=None, never this fallback.
        if row is None and user_id == 1 and not connection.execute('SELECT 1 FROM users LIMIT 1').fetchone():
            return {'id': 1, 'role': 'admin', 'enabled': 1, 'permissions': '{}'}
        if row is None or not row['enabled']:
            raise ReaderError('请重新登录个人账户。', 401)
        return dict(row)

    def require_admin(self, connection=None):
        if self._actor(connection)['role'] != 'admin':
            raise ReaderError('此操作需要管理员权限。', 403)

    def require_permission(self, permission, connection=None):
        self.require_admin(connection)

    def _access_sql(self, connection, alias='b', visible=False, management=False):
        actor = self._actor(connection)
        if actor['role'] == 'admin':
            clause, arguments = '1=1', []
        else:
            clause = f'{alias}.library_id IN (SELECT library_id FROM user_libraries WHERE user_id=?)'
            arguments = [actor['id']]
        if visible:
            clause += f' AND {alias}.library_id NOT IN (SELECT library_id FROM user_hidden_libraries WHERE user_id=?)'
            arguments.append(actor['id'])
        # Import eligibility is shared business state, independent of account
        # authorization and each person's hidden-library preference.
        if not management:
            clause += " AND " + catalogue_visibility(alias)
        return clause, arguments

    def _model_access(self, connection, model_id, *, editing=False):
        actor = self._actor(connection)
        model = connection.execute('SELECT * FROM models WHERE id=?', (model_id,)).fetchone()
        if model is None:
            raise ReaderError('模特不存在。', 404)
        if actor['role'] == 'admin':
            return model
        access, arguments = self._access_sql(connection)
        visible = model['created_by'] == actor['id'] or connection.execute(
            f'SELECT 1 FROM book_models bm JOIN books b ON b.id=bm.book_id WHERE bm.model_id=? AND b.active=1 AND {access} LIMIT 1',
            [model_id, *arguments]).fetchone()
        if not visible:
            raise ReaderError('模特不存在。', 404)
        if editing:
            hidden = connection.execute(f'''SELECT 1 FROM books b WHERE
                (EXISTS(SELECT 1 FROM book_models bm WHERE bm.book_id=b.id AND bm.model_id=?)
                 OR EXISTS(SELECT 1 FROM book_metadata md WHERE md.book_id=b.id AND md.folder_model_id=?))
                AND NOT ({access}) LIMIT 1''', [model_id, model_id, *arguments]).fetchone()
            hidden_default = connection.execute('''SELECT 1 FROM media_libraries l WHERE default_author_id=?
                AND l.id NOT IN (SELECT library_id FROM user_libraries WHERE user_id=?) LIMIT 1''',
                (model_id, actor['id'])).fetchone()
            if hidden or hidden_default:
                raise ReaderError('此模特关联了未授权写真库，请由管理员修改。', 403)
        return model


    @staticmethod
    def _username(value):
        if not isinstance(value, str):
            raise ReaderError("用户名需要是 2 至 40 个字，可使用文字、数字及 _ . - @。")
        value = unicodedata.normalize("NFKC", value.strip())
        if not 2 <= len(value) <= 40 or not all(
                character.isalnum() or character in "_.-@" for character in value):
            raise ReaderError("用户名需要是 2 至 40 个字，可使用文字、数字及 _ . - @。")
        return value, value.casefold()

    @staticmethod
    def _display_name(value):
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= 60 or any(
                unicodedata.category(character).startswith("C") for character in value):
            raise ReaderError("显示名称需要是 1 至 60 个字，不能包含控制字符。")
        return value.strip()

    @staticmethod
    def _password(value):
        try:
            return validate_password(value)
        except ValueError as error:
            raise ReaderError(str(error)) from error

    @staticmethod
    def _same_secret(value, expected):
        if not isinstance(value, str) or len(value) > 4096:
            return False
        try:
            return hmac.compare_digest(value.encode("utf-8"), expected.encode("utf-8"))
        except UnicodeError:
            return False

    @staticmethod
    def _hash_password(value):
        return hash_password(value)

    @staticmethod
    def _check_password(value, encoded):
        return check_password(value, encoded)

    def _session_hash(self, value):
        if not isinstance(value, str) or not 20 <= len(value) <= 256:
            return None
        try:
            return hmac.new(self.signing_key, value.encode("utf-8"), hashlib.sha256).hexdigest()
        except UnicodeError:
            return None

    def make_session(self, user_id=None):
        value = secrets.token_urlsafe(32)
        now = time.time()
        with closing(self.connect()) as connection:
            connection.execute("DELETE FROM auth_sessions WHERE expires_at<=?", (now,))
            connection.execute("INSERT INTO auth_sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)",
                               (self._session_hash(value), user_id, now, now + SESSION_SECONDS))
            connection.commit()
        return value

    def revoke_session(self, value):
        with closing(self.connect()) as connection:
            connection.execute("DELETE FROM auth_sessions WHERE token_hash=?", (self._session_hash(value),))
            connection.commit()

    def session(self, value):
        with closing(self.connect()) as connection:
            owner = self.owner(connection)
            session = connection.execute('SELECT user_id FROM auth_sessions WHERE token_hash=? AND expires_at>?',
                                         (self._session_hash(value), time.time())).fetchone()
            user = connection.execute('SELECT * FROM users WHERE id=? AND enabled=1',
                                      (session['user_id'],)).fetchone() if session and session['user_id'] else None
            legacy_gate = bool(not owner and self.password and session and session['user_id'] is None)
            return {'authenticated': bool(user or legacy_gate), 'registration_required': owner is None,
                    'password_required': owner is None and bool(self.password), 'version': VERSION,
                    'user': self._public_user(user, connection)}

    def valid_session(self, value):
        return self.session(value)["authenticated"]

    def register(self, body, address):
        with self.auth_lock:
            if self.owner() is not None:
                raise ReaderError('已创建管理员账户，请联系管理员创建子账户。', 409)
            self._begin_auth_attempt(address)
            if self.password and not self._same_secret(body.get('setup_password', ''), self.password):
                raise ReaderError('原访问密码不正确，无法创建账户。', 401)
            username, normalized = self._username(body.get('username'))
            encoded = self._hash_password(self._password(body.get('password')))
            display_name = self._display_name(body.get('display_name', username))
            now = time.time()
            with closing(self.connect()) as connection, connection:
                connection.execute('BEGIN IMMEDIATE')
                if self.owner(connection) is not None:
                    raise ReaderError('已创建管理员账户，请联系管理员创建子账户。', 409)
                connection.execute('''INSERT INTO users
                    (id,username,normalized_username,display_name,avatar_color,password_hash,created_at,updated_at,role,permissions)
                    VALUES(1,?,?,?,'#ea5098',?,?,?,'admin',?)''',
                    (username, normalized, display_name, encoded, now, now, json.dumps(dict.fromkeys(PERMISSION_KEYS, True))))
                connection.execute('''INSERT OR REPLACE INTO owner_account
                    (id,username,normalized_username,display_name,avatar_color,password_hash,created_at,updated_at)
                    VALUES(1,?,?,?,'#ea5098',?,?,?)''', (username, normalized, display_name, encoded, now, now))
                connection.execute('DELETE FROM auth_sessions')
            self.record_login(address, True)
            return 1

    def _begin_auth_attempt(self, address):
        retry = self.login_retry(address)
        if retry:
            raise ReaderError("登录尝试次数过多，请稍后再试。", 429)
        # Count before processing so concurrent failed requests cannot pass the
        # same unrecorded attempt window. A successful attempt clears its window.
        self.record_login(address, False)

    def login(self, body, address):
        with self.auth_lock:
            self._begin_auth_attempt(address)
            with closing(self.connect()) as connection:
                owner = self.owner(connection)
                if owner is None:
                    success = bool(self.password and self._same_secret(body.get('password', ''), self.password))
                    user = None
                else:
                    try:
                        _, normalized = self._username(body.get('username'))
                    except ReaderError:
                        normalized = ''
                    user = connection.execute('SELECT * FROM users WHERE normalized_username=?', (normalized,)).fetchone()
                    # Always pay the password-hash cost, including unknown names.
                    valid = self._check_password(body.get('password', ''), (user or owner)['password_hash'])
                    success = bool(user and user['enabled'] and valid)
                if not success:
                    raise ReaderError('用户名或密码不正确。' if owner else '请先注册管理员账户。', 401)
            self.record_login(address, True)
            return user['id'] if user else None

    def save_profile(self, body, address):
        if any(key in body for key in ('role', 'enabled', 'permissions', 'library_ids', 'id')):
            raise ReaderError('个人资料不能修改账户角色或权限。', 403)
        with self.auth_lock, self.avatar_lock, closing(self.connect()) as connection:
            actor = self._actor(connection)
            user = connection.execute('SELECT * FROM users WHERE id=?', (actor['id'],)).fetchone()
            if user is None:
                raise ReaderError('请先注册个人账户后编辑用户信息。', 409)
            username, normalized = self._username(body.get('username', user['username']))
            display_name = self._display_name(body.get('display_name', user['display_name']))
            color = body.get('avatar_color', user['avatar_color'])
            if not isinstance(color, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', color):
                raise ReaderError('请选择有效的头像颜色。')
            password_changed = 'password' in body
            encoded = user['password_hash']
            if password_changed:
                password = self._password(body['password'])
                self._begin_auth_attempt(address)
                if not self._check_password(body.get('current_password', ''), user['password_hash']):
                    raise ReaderError('当前密码不正确。', 401)
                encoded = self._hash_password(password)
                self.record_login(address, True)
            avatar = self._avatar_change(body, 'user-' + str(user['id']), user)
            now = time.time()
            values = (username, normalized, display_name, color.lower(), encoded, now, avatar[0], avatar[1], user['id'])
            try:
                connection.execute('''UPDATE users SET username=?,normalized_username=?,display_name=?,
                    avatar_color=?,password_hash=?,updated_at=?,avatar_file=?,avatar_revision=? WHERE id=?''', values)
                if user['id'] == 1:
                    connection.execute('''UPDATE owner_account SET username=?,normalized_username=?,display_name=?,
                        avatar_color=?,password_hash=?,updated_at=?,avatar_file=?,avatar_revision=? WHERE id=?''', values)
                if password_changed:
                    connection.execute('DELETE FROM auth_sessions WHERE user_id=?', (user['id'],))
                connection.commit()
            except sqlite3.IntegrityError as error:
                self._discard_avatar(avatar[2])
                raise ReaderError('用户名已被使用。', 409) from error
            except BaseException:
                self._discard_avatar(avatar[2])
                raise
            if avatar[0] != user['avatar_file']:
                self._discard_avatar(user['avatar_file'])
            return password_changed

    def users(self):
        with closing(self.connect()) as connection:
            self.require_admin(connection)
            return {'users': [self._public_user(row, connection) for row in connection.execute('SELECT * FROM users ORDER BY id')],
                'permission_options': [],
                    'libraries': [dict(row) for row in connection.execute('SELECT id,name,media_type FROM media_libraries ORDER BY name,id')]}

    def save_user(self, body, user_id=None):
        with self.auth_lock, closing(self.connect()) as connection, connection:
            self.require_admin(connection)
            connection.execute('BEGIN IMMEDIATE')
            previous = connection.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone() if user_id is not None else None
            if user_id is not None and previous is None:
                raise ReaderError('账户不存在。', 404)
            if previous and previous['role'] == 'admin':
                raise ReaderError('主管理员资料请在个人资料中修改，不能禁用或降权。', 403)
            if 'role' in body or 'id' in body:
                raise ReaderError('子账户不能修改角色。', 403)
            username, normalized = self._username(body.get('username', previous['username'] if previous else None))
            display_name = self._display_name(body.get('display_name', previous['display_name'] if previous else username))
            enabled = body.get('enabled', bool(previous['enabled']) if previous else True)
            if type(enabled) is not bool:
                raise ReaderError('账户启用状态需要 true 或 false。')
            permissions = json.loads(previous['permissions']) if previous else dict.fromkeys(PERMISSION_KEYS, False)
            supplied = body.get('permissions', {})
            if not isinstance(supplied, dict) or any(key not in PERMISSION_KEYS or type(value) is not bool for key, value in supplied.items()):
                raise ReaderError('功能权限需要使用已支持的权限名称及布尔值。')
            if any(supplied.values()):
                raise ReaderError('子账户只能阅读已授权写真库，不能授予共享管理权限。', 403)
            new_permissions = dict.fromkeys(PERMISSION_KEYS, False)
            old_ids = {row[0] for row in connection.execute('SELECT library_id FROM user_libraries WHERE user_id=?', (user_id,))} if previous else set()
            libraries = body.get('library_ids', sorted(old_ids))
            if not isinstance(libraries, list) or len(libraries) > 500 or any(not isinstance(item, str) or not re.fullmatch(r'[a-f0-9]{24}', item) for item in libraries):
                raise ReaderError('写真库权限需要有效的写真库 ID 数组。')
            libraries = set(libraries)
            if any(not connection.execute('SELECT 1 FROM media_libraries WHERE id=?', (item,)).fetchone() for item in libraries):
                raise ReaderError('写真库不存在，请刷新后重试。', 404)
            password_changed = previous is None or body.get('password', '') != ''
            encoded = self._hash_password(self._password(body.get('password'))) if password_changed else previous['password_hash']
            now = time.time()
            try:
                if previous is None:
                    cursor = connection.execute('''INSERT INTO users
                        (username,normalized_username,display_name,password_hash,created_at,updated_at,role,enabled,permissions)
                        VALUES(?,?,?,?,?,?,'user',?,?)''',
                        (username, normalized, display_name, encoded, now, now, int(enabled), json.dumps(new_permissions)))
                    user_id = cursor.lastrowid
                else:
                    connection.execute('''UPDATE users SET username=?,normalized_username=?,display_name=?,
                        password_hash=?,updated_at=?,enabled=?,permissions=? WHERE id=?''',
                        (username, normalized, display_name, encoded, now, int(enabled), json.dumps(new_permissions), user_id))
                connection.executemany('DELETE FROM user_libraries WHERE user_id=? AND library_id=?',
                                       [(user_id, item) for item in old_ids - libraries])
                connection.executemany('DELETE FROM user_hidden_libraries WHERE user_id=? AND library_id=?',
                                       [(user_id, item) for item in old_ids - libraries])
                connection.executemany('INSERT INTO user_libraries(user_id,library_id) VALUES(?,?)',
                                       [(user_id, item) for item in sorted(libraries - old_ids)])
                if password_changed or not enabled or old_ids != libraries or permissions != new_permissions:
                    connection.execute('DELETE FROM auth_sessions WHERE user_id=?', (user_id,))
            except sqlite3.IntegrityError as error:
                raise ReaderError('用户名已被使用。', 409) from error
            user = connection.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
            return {'user': self._public_user(user, connection)}

    def delete_user(self, user_id):
        with self.auth_lock, self.avatar_lock, closing(self.connect()) as connection, connection:
            self.require_admin(connection)
            connection.execute('BEGIN IMMEDIATE')
            user = connection.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
            if user is None:
                raise ReaderError('账户不存在。', 404)
            if user['role'] == 'admin':
                raise ReaderError('主管理员不能被删除。', 403)
            for table in ('auth_sessions', 'user_hidden_libraries', 'user_libraries', 'progress', 'favorites', 'bookmarks', 'reading_preferences'):
                connection.execute(f'DELETE FROM {table} WHERE user_id=?', (user_id,))
            # Keep shared models; deleting their creator must not remove library data.
            connection.execute('UPDATE models SET created_by=1 WHERE created_by=?', (user_id,))
            connection.execute('DELETE FROM users WHERE id=?', (user_id,))
            connection.commit()
            self._discard_avatar(user['avatar_file'])
            return {'removed': [user_id]}

    def login_retry(self, address):
        now = time.monotonic()
        with self.attempt_lock:
            if len(self.attempts) > 2000:
                self.attempts = {key: value for key, value in self.attempts.items()
                                 if value and now - value[-1] < 300}
            failures = self.attempts.get(address, deque())
            while failures and now - failures[0] >= 300:
                failures.popleft()
            if len(failures) >= 8:
                return max(1, int(301 - (now - failures[0])))
        return 0

    def record_login(self, address, success):
        with self.attempt_lock:
            if success:
                self.attempts.pop(address, None)
            else:
                self.attempts.setdefault(address, deque(maxlen=16)).append(time.monotonic())

    @staticmethod
    def _scan_event_kind(suffix):
        if suffix in IMAGE_TYPES:
            return "folder"
        if suffix in ARCHIVE_TYPES or suffix in (".pdf", ".epub", ".rar"):
            return "file"
        return None

    def _incremental_routes(self):
        routes = {}
        with closing(self.connect()) as connection:
            for row in connection.execute("SELECT id,revision,path,paths FROM media_libraries WHERE incremental_scan=1"):
                for root in json.loads(row["paths"]) or [row["path"]]:
                    if root.startswith(DAV_PREFIX):
                        continue
                    routes.setdefault(root, []).append((row["id"], row["revision"]))
        return routes

    def _watch_directory(self, root):
        try:
            self._directory_path(root)
        except ReaderError as error:
            raise OSError(str(error)) from error

    def _start_scan_worker(self):
        if not self.scanning:
            self.scanning = True
            self.scan_thread = threading.Thread(target=self._scan, name="library-scan", daemon=True)
            self.scan_thread.start()

    def _queue_incremental_scan(self, library_id, revision, targets):
        with self.state_lock, closing(self.connect()) as connection:
            if self.stop_event.is_set():
                return
            row = connection.execute("SELECT revision,incremental_scan,paths FROM media_libraries WHERE id=?", (library_id,)).fetchone()
            if not row or not row["incremental_scan"] or row["revision"] != revision:
                return
            if library_id in self.pending_scans and library_id not in self.pending_scan_targets:
                return  # An already queued full scan covers the batch.
            queued_revision, combined = self.pending_scan_targets.get(library_id, (revision, set()))
            if queued_revision != revision:
                combined = set()
            if targets is not None:
                for target in targets:
                    add_target(combined, target)
            if targets is None or len(combined) > MAX_TARGETS:
                # An overflow in a filesystem watcher only applies to local roots.
                combined = {t for t in combined if t.root.startswith(DAV_PREFIX)}
                combined.update(ScanTarget(root, ".", "tree") for root in json.loads(row["paths"])
                                if not root.startswith(DAV_PREFIX))
            if not combined:
                return
            self.pending_scan_targets[library_id] = (revision, combined)
            self.pending_scans.add(library_id)
            self._start_scan_worker()

    def start_scan(self, library_id=None, *, automatic=False, cloud_only=False):
        if library_id is not None:
            self._library_config(library_id)
        self.require_permission("scan_libraries")
        with self.state_lock, closing(self.connect()) as connection:
            if self.stop_event.is_set():
                return False
            if library_id is not None:
                self._library_config(library_id, connection)
            query = "SELECT id,paths,revision,webdav_scan_interval,webdav_last_scan FROM media_libraries"
            conditions, args = [], []
            if library_id is not None:
                conditions.append("id=?")
                args.append(library_id)
            elif cloud_only:
                conditions.append("webdav_scan_interval>0 AND COALESCE(webdav_last_scan,0)+webdav_scan_interval<=?")
                args.append(time.time())
            actor = self._actor(connection)
            if actor["role"] != "admin":
                conditions.append("id IN (SELECT library_id FROM user_libraries WHERE user_id=?)")
                args.append(actor["id"])
            if conditions:
                query += " WHERE " + " AND ".join(conditions)
            queued = False
            for row in connection.execute(query, args):
                identifier = row["id"]
                if automatic:
                    if identifier in self.pending_scans or identifier == self.current_scan:
                        continue
                    paths = json.loads(row["paths"])
                    interval = row["webdav_scan_interval"]
                    due = (interval == -1 and not cloud_only) or (
                        interval > 0 and (row["webdav_last_scan"] or 0) + interval <= time.time())
                    selected = [path for path in paths if (due if path.startswith(DAV_PREFIX) else not cloud_only)]
                    if not selected:
                        continue
                    if len(selected) < len(paths):
                        self.pending_scan_targets[identifier] = (row["revision"], {
                            ScanTarget(path, ".", "tree") for path in selected})
                else:
                    self.pending_scan_targets.pop(identifier, None)
                self.pending_scans.add(identifier)
                queued = True
            if not queued:
                return False
            self._start_scan_worker()
            return True

    def start(self):
        self.transcoding.start()
        self.image_search.start()
        self.library_covers.start()
        self.cache_manager.start()
        self.change_monitor.start()
        self.start_scan(automatic=True)
        self.periodic_thread = threading.Thread(target=self._periodic, name="scan-timer", daemon=True)
        self.periodic_thread.start()

    def _periodic(self):
        # A per-library cloud interval can run even with the local timer off.
        # Checking due times reads SQLite only, never contacts a remote server.
        cloud_deadline = time.monotonic() + 60
        revision = None
        while True:
            with self.scan_timer_condition:
                if self.stop_event.is_set():
                    return
                if revision != self.scan_timer_revision:
                    revision = self.scan_timer_revision
                    local_deadline = time.monotonic() + self.scan_interval if self.scan_interval > 0 else float("inf")
                deadline = min(local_deadline, cloud_deadline)
                while not self.stop_event.is_set() and revision == self.scan_timer_revision:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    self.scan_timer_condition.wait(remaining)
                if self.stop_event.is_set():
                    return
                if revision != self.scan_timer_revision:
                    continue
                now = time.monotonic()
                local_due = now >= local_deadline
                if local_due:
                    local_deadline = now + self.scan_interval
                if now >= cloud_deadline:
                    cloud_deadline = now + 60
            # A slow scan is already handling these sources. Do not queue a
            # duplicate full pass on every timer tick while it is still busy.
            with self.state_lock, self.scan_timer_condition:
                if not self.stop_event.is_set() and revision == self.scan_timer_revision and not self.scanning:
                    self.start_scan(automatic=True, cloud_only=not local_due)

    def set_scan_interval(self, seconds):
        with self.scan_timer_condition:
            self.scan_interval = seconds
            self.scan_timer_revision += 1
            self.scan_timer_condition.notify_all()

    def close(self):
        self.stop_event.set()
        with self.scan_event_condition:
            self.scan_event_condition.notify_all()
        self.change_monitor.close()
        self.source_pages.close()
        with self.scan_timer_condition:
            self.scan_timer_condition.notify_all()
        if self.periodic_thread and self.periodic_thread is not threading.current_thread():
            self.periodic_thread.join(timeout=5)
        self.task_scheduler.close()
        self.pdf.close()
        self.epub.close()
        self.sharing.close()
        self.cache_manager.close()
        self.library_covers.close()
        self.image_search.close()
        self.transcoding.close()
        with self.request_condition:
            self.request_stopping = True
            deadline = time.monotonic() + 30
            while self.active_requests and time.monotonic() < deadline:
                self.request_condition.wait(max(0.01, deadline - time.monotonic()))
        if self.scan_thread:
            self.scan_thread.join(timeout=30)
        if (not self.active_requests and (not self.scan_thread or not self.scan_thread.is_alive())
                and not self.transcoding.is_alive()
                and not self.cache_manager.is_alive()
                and not self.pdf.is_alive()
                and not self.library_covers.is_alive()
                and (not self.image_search.thread or not self.image_search.thread.is_alive())):
            self.service_lock.release()

    def _scan(self):
        try:
            while not self.stop_event.is_set():
                with self.state_lock:
                    if not self.pending_scans:
                        self.current_scan = None
                        self.scanning = False
                        return
                    library_id = sorted(self.pending_scans)[0]
                    self.pending_scans.remove(library_id)
                    scope = self.pending_scan_targets.pop(library_id, None)
                    self.current_scan = library_id
                try:
                    config = self._library_config(library_id)
                    if scope is None:
                        self._scan_library(config)
                    elif scope[0] == config["revision"]:
                        self._scan_library(config, sorted(scope[1]))
                except ReaderError as error:
                    if error.status != 404:
                        LOG.exception("Media library scan failed")
                except Exception:
                    LOG.exception("Media library scan failed")
                finally:
                    with self.state_lock:
                        self.current_scan = None
                    with self.scan_event_condition:
                        for pending in self.scan_event_listeners.values():
                            pending.add(library_id)
                        self.scan_event_condition.notify_all()
        finally:
            with self.state_lock:
                if self.scan_thread is threading.current_thread():
                    self.current_scan = None
                    self.scanning = False

    @contextmanager
    def scan_events(self):
        listener = object()
        pending = set()
        with self.scan_event_condition:
            if len(self.scan_event_listeners) >= 24:
                raise ReaderError("扫描通知连接过多，请稍后重试。", 503)
            self.scan_event_listeners[listener] = pending
        try:
            yield pending
        finally:
            with self.scan_event_condition:
                del self.scan_event_listeners[listener]

    def has_visible_scan_event(self, library_ids):
        with closing(self.connect()) as connection:
            clause, arguments = self._visible_library_scope(self._actor(connection))
            rows = connection.execute("SELECT l.id FROM media_libraries l WHERE " + clause, arguments)
            return any(row["id"] in library_ids for row in rows)

    def scan_task_status(self):
        with self.scan_activity_lock:
            current = dict(self.scan_activity) if self.scan_activity is not None else None
        queued = len(self.pending_scans)
        return {"stage": current["stage"] if current else "queued" if queued else "idle",
                "current": current, "queued": queued, "recent": self.task_runs.recent("scan")}

    def _update_scan_activity(self, run, **fields):
        with self.scan_activity_lock:
            if any(run[key] != value for key, value in fields.items()):
                run.update(fields, lastProgressAt=time.time())

    def _scan_library(self, config, targets=None):
        now = time.time()
        run = {"libraryId": config["id"], "libraryName": config["name"], "stage": "enumerating",
               "startedAt": now, "lastProgressAt": now, "work": None, "directory": None,
               "mode": "incremental" if targets is not None else "full",
               "directories": 0, "done": 0, "total": None, "warnings": 0, "lastFailure": None}
        with self.scan_activity_lock:
            self.scan_activity = run
        outcome = "failed"
        try:
            outcome = self._perform_scan(config, run, targets)
        except Exception:
            if not run["lastFailure"]:
                self._update_scan_activity(run, lastFailure={
                    "reason": "扫描失败，请检查服务端日志。", "work": run["work"], "at": time.time()})
            raise
        finally:
            with self.scan_activity_lock:
                if self.scan_activity is run:
                    self.scan_activity = None
            self.task_runs.finish("scan", run, outcome)

    @staticmethod
    def _scan_rows(library_id, targets, alias=""):
        prefix = f"{alias}." if alias else ""
        where = f"{prefix}library_id=?"
        args = [library_id]
        if targets is None:
            return where, args
        scopes = []
        for target in targets:
            path = f"{prefix}path"
            clause = f"{prefix}source_root=?"
            args.append(target.root)
            if target.kind == "tree" and target.path != ".":
                clause += f" AND ({path}=? OR ({path}>=? AND {path}<?))"
                args.extend((target.path, target.path + "/", target.path + "0"))
            elif target.kind != "tree":
                comparison = "=" if target.kind == "folder" else "<>"
                clause += f" AND {path}=? AND {prefix}format{comparison}'folder'"
                args.append(target.path)
            scopes.append("(" + clause + ")")
        return where + " AND (" + " OR ".join(scopes) + ")", args

    def _scan_entries(self, root, target, rules, walk_error, exact_case=False):
        if target is None or (target.kind == "tree" and target.path == "."):
            yield from os.walk(root, topdown=True, onerror=walk_error, followlinks=False)
            return
        relative = PurePosixPath(target.path)
        directory = relative.parent if target.kind == "file" else relative
        current = root
        for part in directory.parts:
            if exact_case:
                try:
                    with os.scandir(current) as siblings:
                        if not any(entry.name == part for entry in siblings):
                            return
                except OSError as error:
                    walk_error(error)
                    return
            current /= part
            if is_hidden(part) or current.is_relative_to(self.data):
                return
            try:
                info = current.lstat()
            except (FileNotFoundError, NotADirectoryError):
                return
            except OSError as error:
                walk_error(error)
                return
            if is_link_node(info):
                return
            if not stat.S_ISDIR(info.st_mode):
                # A replaced directory can now be a readable archive at the
                # same path. Both the old subtree and the new file are in scope.
                if target.kind == "tree" and current == root.joinpath(*relative.parts):
                    yield current.parent, [], [current.name]
                return
            if self._excluded(current.relative_to(root).as_posix(), rules, directory=True):
                return
        if target.kind == "tree":
            yield from os.walk(current, topdown=True, onerror=walk_error, followlinks=False)
        elif target.kind == "folder":
            try:
                with os.scandir(current) as entries:
                    names = [entry.name for entry in entries]
            except (FileNotFoundError, NotADirectoryError):
                return
            except OSError as error:
                walk_error(error)
                return
            yield current, [], names
        else:
            if exact_case:
                try:
                    with os.scandir(current) as siblings:
                        if not any(entry.name == relative.name for entry in siblings):
                            return
                except OSError as error:
                    walk_error(error)
                    return
            yield current, [], [relative.name]

    def _perform_scan(self, config, run, targets=None):
        library_id, revision = config["id"], config["revision"]
        errors, found, unreadable = [], [], []
        rules = json.loads(config["exclude_rules"])
        roots = json.loads(config["paths"]) or [config["path"]]
        old_errors = json.loads(config["errors"])
        where, scan_arguments = self._scan_rows(library_id, targets)
        joined_where, _ = self._scan_rows(library_id, targets, "b")
        archive_types = ARCHIVE_TYPES | {".rar"} if config["media_type"] == "magazine" else ARCHIVE_TYPES

        def report(path, message, kind="file", location=None):
            if len(errors) < 200:
                errors.append({"path": path, "message": str(message),
                               "scan_scope": [root_value, path if location is None else location, kind]})
            self._update_scan_activity(
                run, warnings=run["warnings"] + 1,
                lastFailure={"reason": str(message)[:300], "work": run["work"], "at": time.time()})

        def on_walk_error(error):
            try:
                path = Path(error.filename).relative_to(root).as_posix()
            except (TypeError, ValueError):
                path = "."
            unreadable.append((str(root), path))
            self._update_scan_activity(run, work=None)
            report(path, "无法读取此目录，请检查目录访问权限。", "tree")

        def entry_excluded(name):
            parts = PurePosixPath(name).parts
            return self._excluded(name, rules) or any(
                self._excluded("/".join(parts[:index]), rules, directory=True)
                for index in range(1, len(parts)))

        try:
            with closing(self.connect()) as connection:
                cached = {row["id"]: dict(row) for row in connection.execute(
                    "SELECT * FROM books WHERE " + where, scan_arguments)}
            # Only source/availability changes require another index pass.
            # Periodic scans also update metadata and last_scan, but must not
            # restart a slow full-catalogue reconciliation every five minutes.
            index_columns = ("id", "signature", "pages", "source_root", "path", "format")
            index_before = {tuple(row[key] for key in index_columns) for row in cached.values()
                            if row["active"] and not row["removed"]}
            cloud_ids = {(row["source_root"], row["path"]): row["id"]
                         for row in cached.values() if row["format"] == "webdav"}
            previous_ids = {(self._source_identity(Path(row["source_root"]), row["path"]),
                             row["format"] if row["format"] in ("folder", "pdf", "epub") else "archive"): row["id"]
                            for row in cached.values() if row["format"] != "webdav"}
            scopes = [(root, None) for root in roots] if targets is None else [(item.root, item) for item in targets]
            scans_remote = any(root.startswith(DAV_PREFIX) for root, _ in scopes)
            spellings = {}
            for target in targets or ():
                spellings.setdefault((target.root, target.path.casefold()), set()).add(target.path)
            validated_roots = {}
            for root_value, target in scopes:
                self._update_scan_activity(run, directory=None, work=None)
                if root_value.startswith(DAV_PREFIX):
                    try:
                        remote_books = self._cloud_books(config, root_value, cloud_ids, rules, run)
                        if not remote_books and any(row["source_root"] == root_value and row["active"]
                                                    for row in cached.values()):
                            raise ReaderError("网盘返回空目录，已保留上次扫描结果。请检查挂载和访问权限。")
                        found.extend(remote_books)
                    except ReaderError as error:
                        unreadable.append((root_value, "."))
                        report(".", str(error), "tree")
                    continue
                if root_value not in validated_roots:
                    try:
                        validated_roots[root_value] = self._directory_path(root_value)
                    except ReaderError as error:
                        validated_roots[root_value] = None
                        unreadable.append((root_value, "."))
                        report(root_value, str(error), "tree", ".")
                root = validated_roots[root_value]
                if root is None:
                    continue
                exact_case = target is not None and len(spellings[(target.root, target.path.casefold())]) > 1
                for directory, children, filenames in self._scan_entries(root, target, rules, on_walk_error, exact_case):
                    if self.stop_event.is_set():
                        return "interrupted"
                    folder = Path(directory)
                    self._update_scan_activity(run, directories=run["directories"] + int(target is None or target.kind != "file"),
                                               directory=folder.relative_to(root).as_posix(), work=None)
                    # A selected root may contain DATA_PATH; never catalogue our
                    # own database or anything below that directory.
                    children[:] = sorted((name for name in children if not is_hidden(name)
                        and safe_scan_directory(folder / name)
                        and not (folder / name == self.data or (folder / name).is_relative_to(self.data))
                        and not self._excluded((folder / name).relative_to(root).as_posix(), rules, directory=True)),
                        key=natural_key)
                    image_files = []
                    for name in sorted(filenames, key=natural_key):
                        if is_hidden(name):
                            continue
                        candidate = folder / name
                        suffix = candidate.suffix.lower()
                        if target is not None and target.kind == "folder" and suffix not in IMAGE_TYPES:
                            continue
                        if target is not None and target.kind == "file" and suffix in IMAGE_TYPES:
                            continue
                        if suffix not in IMAGE_TYPES and suffix not in archive_types and suffix not in (".pdf", ".epub"):
                            continue
                        relative = candidate.relative_to(root).as_posix()
                        if self._excluded(relative, rules):
                            continue
                        work = {"title": candidate.stem} if suffix not in IMAGE_TYPES else None
                        if work != run["work"]:
                            self._update_scan_activity(run, work=work)
                        try:
                            info = candidate.lstat()
                            if not stat.S_ISREG(info.st_mode) or is_link_node(info):
                                continue
                            if suffix in IMAGE_TYPES:
                                if info.st_size > 0:
                                    image_files.append((relative, info))
                                else:
                                    report(relative, "图片文件为空，已跳过。", "folder", folder.relative_to(root).as_posix())
                            elif suffix == ".epub":
                                book_id = previous_ids.get((self._source_identity(root, relative), "epub")) or self._book_id("source\0" + self._source_identity(root, relative), "epub", library_id)
                                with self._open_media_file(root, relative) as handle:
                                    current = os.fstat(handle.fileno())
                                    signature = pdf_source_version(current)
                                    previous = cached.get(book_id)
                                    metadata = json.loads(previous["epub_metadata"]) if previous else {}
                                    if not (previous and previous["signature"] == signature
                                            and previous["scan_revision"] == revision
                                            and metadata.get("metadata_version") == EPUB_METADATA_VERSION):
                                        metadata = self.epub.inspect(handle)
                                        if metadata["source_version"] != signature:
                                            raise ReaderError("EPUB 在扫描期间发生变化，请重新扫描。", 422)
                                pages = [f"epub:{index + 1:06d}" for index in range(metadata["page_count"])]
                                book = self._book(config, root, book_id, metadata.get("title") or candidate.stem,
                                                  folder, relative, "epub", pages, current.st_size, current.st_mtime, signature)
                                book["epub_metadata"] = json.dumps(metadata, ensure_ascii=False, separators=(",", ":"))
                                found.append(book)
                            elif suffix == ".pdf":
                                book_id = previous_ids.get((self._source_identity(root, relative), "pdf")) or self._book_id("source\0" + self._source_identity(root, relative), "pdf", library_id)
                                with self._open_media_file(root, relative) as handle:
                                    current = os.fstat(handle.fileno())
                                    signature = pdf_source_version(current)
                                    previous = cached.get(book_id)
                                    if (previous and previous["signature"] == signature
                                            and previous["scan_revision"] == revision):
                                        pages = json.loads(previous["pages"])
                                        sizes = json.loads(previous["pdf_sizes"])
                                    else:
                                        metadata = self.pdf.inspect(handle)
                                        if metadata["source_version"] != signature:
                                            raise ReaderError("PDF 在扫描期间发生变化，请重新扫描。", 422)
                                        pages = [pdf_page_key(index) for index in range(metadata["page_count"])]
                                        sizes = metadata["sizes"]
                                book = self._book(config, root, book_id, candidate.stem, folder, relative,
                                                  "pdf", pages, current.st_size, current.st_mtime, signature)
                                book["pdf_sizes"] = json.dumps(sizes, separators=(",", ":"))
                                found.append(book)
                            else:
                                # A renamed book may still own its old path-derived ID.
                                # A new work at that path must get an independent ID.
                                book_id = previous_ids.get((self._source_identity(root, relative), "archive")) or secrets.token_hex(12)
                                previous = cached.get(book_id)
                                signature = f"{info.st_size}:{info.st_mtime_ns}"
                                if suffix == ".rar":
                                    with self._open_media_file(root, relative) as handle:
                                        info = os.fstat(handle.fileno())
                                        identity = source_identity(handle, info)
                                        stamp = identity or file_identity(info)
                                        signature = "rar:" + ":".join(map(str, stamp))
                                        if (identity is not None and previous and previous["signature"] == signature
                                                and previous["scan_revision"] == revision):
                                            pages = json.loads(previous["pages"])
                                        else:
                                            with open_rar(handle, cancelled=self.stop_event.is_set) as archive:
                                                pages = sorted((entry.name for entry in rar_images(archive)), key=natural_key)
                                        if (source_identity(handle) or file_identity(os.fstat(handle.fileno()))) != stamp:
                                            raise RarError("RAR 在扫描期间发生变化，请重新扫描。")
                                elif (previous and previous["signature"] == signature
                                      and previous["scan_revision"] == revision):
                                    pages = json.loads(previous["pages"])
                                else:
                                    with self._open_media_file(root, relative) as handle:
                                        pages = archive_pages(handle)
                                pages = [page for page in pages if not entry_excluded(page)]
                                if pages:
                                    found.append(self._book(config, root, book_id, candidate.stem, folder, relative,
                                                            suffix[1:], pages, info.st_size,
                                                            info.st_mtime, signature))
                                else:
                                    report(relative, "压缩包中没有支持的图片，或图片已被排除规则过滤。")
                        except (OSError, ValueError, RuntimeError, NotImplementedError,
                                zipfile.BadZipFile, ReaderError) as error:
                            if target is not None and target.kind == "file" and isinstance(error, FileNotFoundError):
                                continue
                            message = str(error) if isinstance(error, (ReaderError, RarError)) else "无法读取作品，请检查文件是否损坏或权限是否正确。"
                            if suffix in IMAGE_TYPES:
                                report(relative, message, "folder", folder.relative_to(root).as_posix())
                            else:
                                report(relative, message)
                    if image_files:
                        self._update_scan_activity(run, work=None)
                        relative = folder.relative_to(root).as_posix()
                        if len(image_files) > MAX_PAGES:
                            report(relative, "此目录超过 10,000 张图片，请按章节拆分目录。", "folder")
                            continue
                        pages = [entry[0] for entry in image_files]
                        signature = hashlib.sha256(json.dumps(
                            [(name, info.st_size, info.st_mtime_ns) for name, info in image_files],
                            ensure_ascii=False).encode()).hexdigest()
                        book_id = previous_ids.get((self._source_identity(root, relative), "folder")) or secrets.token_hex(12)
                        found.append(self._book(config, root, book_id, folder.name,
                                                folder.parent, relative, "folder", pages,
                                                sum(entry[1].st_size for entry in image_files),
                                                max(entry[1].st_mtime for entry in image_files), signature))
            if self.stop_event.is_set():
                return "interrupted"
            # Lightweight page header inspection happens outside the SQLite
            # write transaction. Full decoding is exclusively a worker task.
            inspected = {}
            self._update_scan_activity(run, stage="inspecting", total=len(found), directory=None, work=None)
            for index, book in enumerate(found):
                if self.stop_event.is_set():
                    return "interrupted"
                self._update_scan_activity(run, done=index, work={"bookId": book["id"], "title": book["title"]})
                if book["format"] == "webdav":
                    continue  # Listing a cloud folder must not download every original.
                try:
                    inspected[book["id"]] = self.transcoding.inspect_book(book)
                except (OSError, ValueError, RuntimeError, ReaderError, zipfile.BadZipFile):
                    source_error = "无法读取源图片，请检查目录权限并重新扫描。"
                    self._update_scan_activity(
                        run, warnings=run["warnings"] + 1,
                        lastFailure={"reason": source_error, "work": run["work"], "at": time.time()})
                    inspected[book["id"]] = [dict(
                        page_key=key, page_index=index, source_version="unavailable",
                        size=0, width=0, height=0,
                        inspect_error=source_error)
                        for index, key in enumerate(json.loads(book["pages"]))]
            self._match_renamed_books(library_id, cached, found, inspected, targets)
            if self.stop_event.is_set():
                return "interrupted"
            self._update_scan_activity(run, stage="saving", done=len(found), work=None)
            scanned_at = time.time()
            with self.state_lock, closing(self.connect()) as connection, connection:
                if connection.execute("SELECT 1 FROM media_libraries WHERE id=?", (library_id,)).fetchone() is None:
                    return "interrupted"
                current = self._library_config(library_id, connection)
                if current["revision"] != revision:
                    self.pending_scans.add(library_id)
                    self.pending_scan_targets.pop(library_id, None)
                    return "superseded"
                index_versions = {(row["book_id"], row["page_key"]): row["source_version"] for row in connection.execute(
                    "SELECT p.book_id,p.page_key,p.source_version FROM is_pages p JOIN books b ON b.id=p.book_id WHERE " + joined_where, scan_arguments)}
                # Header inspection already obtained fresh per-file identity
                # (or ZIP CRC). A same-size/mtime replacement must still queue
                # reconciliation, without reading any large index payloads.
                index_sources_changed = any(
                    (book_id, page["page_key"]) in index_versions and
                    index_versions[(book_id, page["page_key"])] != page["source_version"]
                    for book_id, pages in inspected.items() for page in pages)
                connection.execute("UPDATE books SET active=0 WHERE " + where, scan_arguments)
                for row in cached.values():
                    if row["active"] and any(
                            row["source_root"] == source_root and (
                            prefix == "." or row["path"] == prefix or row["path"].startswith(prefix + "/"))
                            for source_root, prefix in unreadable):
                        connection.execute("UPDATE books SET active=1 WHERE id=? AND removed=0", (row["id"],))
                for book in found:
                    previous = cached.get(book["id"])
                    if book["format"] == "epub" and previous:
                        old_epub = json.loads(previous["epub_metadata"])
                        if old_epub.get("metadata_version") != EPUB_METADATA_VERSION:
                            self._migrate_epub_locations(connection, book)
                    saved = connection.execute("""
                        INSERT INTO books
                        (id,title,series,path,format,page_count,size,modified,added_at,pages,signature,active,
                         library_id,scan_revision,source_root,pdf_sizes,epub_metadata,webdav_versions)
                        VALUES (:id,:title,:series,:path,:format,:page_count,:size,:modified,:added_at,:pages,
                                :signature,1,:library_id,:scan_revision,:source_root,:pdf_sizes,:epub_metadata,:webdav_versions)
                        ON CONFLICT(id) DO UPDATE SET
                        title=excluded.title,series=excluded.series,path=excluded.path,
                        format=excluded.format,page_count=excluded.page_count,size=excluded.size,
                        modified=excluded.modified,pages=excluded.pages,signature=excluded.signature,
                        source_root=excluded.source_root,scan_revision=excluded.scan_revision,pdf_sizes=excluded.pdf_sizes,
                        epub_metadata=excluded.epub_metadata,webdav_versions=excluded.webdav_versions,active=1
                        WHERE books.removed=0
                    """, book)
                    if not saved.rowcount:
                        continue  # Removed while the scan was running, possibly at the previous path.
                    self._apply_book_defaults(connection, config, Path(book["source_root"]), book)
                    if book["id"] in inspected:
                        self.transcoding.apply_book(connection, book, inspected[book["id"]])
                    connection.execute("UPDATE progress SET page=MIN(page, ?) WHERE book_id=?",
                                       (book["page_count"] - 1, book["id"]))
                if targets is not None:
                    retained = [error for error in old_errors if "scan_scope" not in error or
                                not any(target.covers(ScanTarget(*error["scan_scope"])) for target in targets)]
                    errors = (errors + retained)[:200]
                connection.execute("""UPDATE media_libraries SET last_scan=?,errors=?,
                    webdav_last_scan=CASE WHEN ? THEN ? ELSE webdav_last_scan END WHERE id=?""",
                    (scanned_at, json.dumps(errors, ensure_ascii=False), scans_remote, scanned_at, library_id))
                index_after = {tuple(row[key] for key in index_columns) for row in connection.execute(
                    "SELECT * FROM books WHERE active=1 AND removed=0 AND " + where, scan_arguments)}
                index_changed = index_after != index_before or index_sources_changed or errors != old_errors
                if index_changed:
                    self.image_search.queue_catalogue_check(connection)
            if index_changed:
                self.image_search.wake_catalogue_check()
            LOG.info("Media library %s scan finished: %d books, %d warnings", config["name"], len(found), len(errors))
            self.library_covers.reconcile(library_id)
            if scans_remote and config["webdav_precache"]:
                self.library_covers.queue_webdav(library_id, revision,
                    [book["id"] for book in found if book["format"] == "webdav"])
            if targets is None or any(book["format"] == "pdf" for book in found) or any(
                    book["format"] == "pdf" for book in cached.values()):
                self.pdf.prune()
            return "warnings" if run["warnings"] else "completed"
        except Exception as error:
            LOG.exception("Media library %s scan failed", config["name"])
            message = str(error) if isinstance(error, ReaderError) else "扫描失败，请检查写真库挂载、目录权限和存储空间。"
            self._update_scan_activity(run, lastFailure={"reason": message[:300], "work": run["work"], "at": time.time()})
            with self.state_lock, closing(self.connect()) as connection, connection:
                if (connection.execute("SELECT 1 FROM media_libraries WHERE id=?", (library_id,)).fetchone() is not None
                        and self._library_config(library_id, connection)["revision"] == revision):
                    failure = {"path": ".", "message": message}
                    entries = [failure, *(entry for entry in old_errors if entry != failure)] if targets is not None else [failure]
                    connection.execute("UPDATE media_libraries SET errors=? WHERE id=?",
                        (json.dumps(entries[:200], ensure_ascii=False), library_id))
            return "failed"

    def _cloud_books(self, config, root, previous, rules, run):
        def exclude(path, directory):
            return is_hidden(path.rsplit("/", 1)[-1]) or self._excluded(path, rules, directory)

        # Stage the whole remote root before publishing it. A failed subtree
        # must never be confused with the removal of the remaining folders.
        results = []
        base = PurePosixPath(root[len(DAV_PREFIX):])
        for directory, entries in self.webdav.walk(root, IMAGE_TYPES, exclude):
            self._update_scan_activity(run, directories=run["directories"] + 1, directory=directory or ".")
            if not entries:
                continue
            entries.sort(key=lambda entry: natural_key(entry.name))
            pages = [str(PurePosixPath(directory) / entry.name) for entry in entries]
            identities = [(e.name, e.size, e.modified, e.etag) for e in entries]
            signature = hashlib.sha256(json.dumps(identities).encode()).hexdigest()
            folder = base / directory
            relative = directory or "."
            identifier = previous.get((root, relative)) or secrets.token_hex(12)
            book = self._book(config, base, identifier, folder.name, folder.parent, relative,
                              "webdav", pages, sum(e.size for e in entries),
                              max(e.modified for e in entries), signature)
            book["source_root"] = root
            book["webdav_versions"] = "".join(
                hashlib.sha256(json.dumps(item).encode()).hexdigest()[:PAGE_VERSION_CHARS] for item in identities)
            results.append(book)
        return results

    @staticmethod
    def _source_identity(root, relative):
        return os.path.normcase(os.path.abspath(root.joinpath(*PurePosixPath(relative).parts)))

    @staticmethod
    def _source_missing(book, destination):
        """Only a confirmed disappearance can be a rename. Never follow links."""
        current = Path(book["source_root"])
        check_case = book["path"].casefold() == destination.casefold()
        try:
            for component in safe_relative(book["path"]):
                if check_case:
                    # On case-insensitive volumes the old spelling still opens.
                    with os.scandir(current) as entries:
                        if not any(entry.name == component for entry in entries):
                            return True
                current /= component
                if is_link_node(current.lstat()):
                    return False
        except FileNotFoundError:
            return True
        except (OSError, ReaderError):
            pass
        return False

    @staticmethod
    def _rename_keys(book, pages):
        """Compare existing scan evidence without reading the source images again."""
        if book["format"] == "rar":
            # RAR has no tc_pages. Keep device/inode/size/mtime, drop change times.
            stamp = book["signature"].split(":")
            if len(stamp) >= 6 and stamp[0] == "rar" and stamp[2] != "0":
                yield book["source_root"], "rar", tuple(stamp[1:5])
            return
        for page in pages:
            version = page["source_version"]
            if version == "unavailable":
                continue
            # A folder key includes the directory being renamed. ZIP/CBZ keys
            # are already relative to the archive and carry entry CRC and size.
            name = page["page_key"]
            if book["format"] == "folder":
                name = name.rsplit("/", 1)[-1]
            yield book["source_root"], name, version

    def _match_renamed_books(self, library_id, cached, found, inspected, targets):
        """Retain an ID only for a one-to-one move within one library root."""
        added = {book["id"]: book for book in found if book["id"] not in cached
                 and book["format"] in ("folder", "zip", "cbz", "rar")}
        if not added:
            return
        roots = {book["source_root"] for book in added.values()}
        missing = {key: row for key, row in cached.items() if key not in inspected
                   and not row["removed"] and row["source_root"] in roots}
        with closing(self.connect()) as connection:
            if targets is not None:
                # A watcher can report deletion earlier, or only the destination.
                # Size/mtime just narrow the lookup; page evidence is still required.
                stamps = {(book["size"], book["modified"]) for book in added.values()}
                condition = "active=0"
                params = [library_id]
                if len(stamps) <= MAX_TARGETS:
                    pairs = ",".join("(?,?)" for _ in stamps)
                    condition += f" OR (size,modified) IN (VALUES {pairs})"
                    params.extend(value for pair in stamps for value in pair)
                for row in connection.execute(f"""SELECT id,source_root,path,format,page_count,signature
                        FROM books WHERE library_id=? AND removed=0 AND ({condition})""", params):
                    if row["source_root"] in roots and row["id"] not in inspected:
                        missing[row["id"]] = row

            # Index just one old page per missing work. Only load the remainder
            # when that page is present, even for a large batch of new imports.
            page_sql = "SELECT page_key,source_version FROM tc_pages WHERE book_id=?"
            anchors = defaultdict(list)
            for old in missing.values():
                if self.stop_event.is_set():
                    return
                first = connection.execute(page_sql + " LIMIT 1", (old["id"],))
                anchor = next(self._rename_keys(old, first), None)
                if anchor is not None:
                    anchors[anchor].append(old)
            if not anchors:
                return

            previous = defaultdict(list)
            destinations = defaultdict(list)
            for key, book in added.items():
                if self.stop_event.is_set():
                    return
                current = set(self._rename_keys(book, inspected[key]))
                for anchor in current:
                    for old in anchors.get(anchor, ()):
                        if old["format"] != "rar":
                            rows = connection.execute(page_sql, (old["id"],))
                            original = set(self._rename_keys(old, rows))
                            if len(original) != old["page_count"] or not original <= current:
                                continue
                        if self._source_missing(old, book["path"]):
                            previous[key].append(old["id"])
                            destinations[old["id"]].append(key)

        for key, choices in previous.items():
            if len(choices) == 1 and len(destinations[choices[0]]) == 1:
                old_id = choices[0]
                added[key]["id"] = old_id
                inspected[old_id] = inspected.pop(key)

    @staticmethod
    def _migrate_epub_locations(connection, book):
        """Upgrade former chapter locations once, atomically with the image catalogue."""
        metadata = json.loads(book["epub_metadata"])
        ranges, total = metadata["chapter_ranges"], book["page_count"]
        cover = connection.execute("SELECT cover_page FROM book_metadata WHERE book_id=?", (book["id"],)).fetchone()
        if cover:
            connection.execute("UPDATE book_metadata SET cover_page=? WHERE book_id=?",
                               (legacy_image_page(cover["cover_page"], 0, ranges, total), book["id"]))
        for row in connection.execute("SELECT user_id,page,position FROM progress WHERE book_id=?", (book["id"],)).fetchall():
            page = legacy_image_page(row["page"], row["position"], ranges, total)
            connection.execute("UPDATE progress SET page=?,position=0 WHERE user_id=? AND book_id=?",
                               (page, row["user_id"], book["id"]))
        marks = connection.execute("SELECT * FROM bookmarks WHERE book_id=? ORDER BY created_at,id", (book["id"],)).fetchall()
        groups = {}
        for row in marks:
            page = legacy_image_page(row["page"], row["position"], ranges, total)
            groups.setdefault((row["user_id"], page), []).append(row)
        # Empty text documents can map to the same following image. Preserve
        # every note when merging the former chapter bookmarks onto that page.
        if marks:
            connection.execute("DELETE FROM bookmarks WHERE book_id=?", (book["id"],))
        for (user_id, page), rows in groups.items():
            first = rows[0]
            notes = list(dict.fromkeys(row["note"] for row in rows if row["note"]))
            connection.execute("INSERT INTO bookmarks(id,user_id,book_id,page,note,created_at,position) VALUES(?,?,?,?,?,?,0)",
                               (first["id"], user_id, book["id"], page, "\n\n".join(notes), first["created_at"]))

    @staticmethod
    def _book_id(path, kind, library_id=None):
        namespace = "" if library_id is None else library_id + "\0"
        return hashlib.sha256((namespace + kind + "\0" + path).encode("utf-8")).hexdigest()[:24]

    def _book(self, config, root, book_id, title, parent, path, format_name, pages, size, modified, signature):
        series = "未分类" if parent == root or not parent.is_relative_to(root) else parent.name
        return dict(id=book_id, title=title, series=series, path=path, format=format_name,
                    page_count=len(pages), size=size, modified=modified, added_at=time.time(),
                    pages=json.dumps(pages, ensure_ascii=False), signature=signature, webdav_versions="",
                    library_id=config["id"], scan_revision=config["revision"], source_root=str(root), pdf_sizes="[]", epub_metadata="{}")

    @staticmethod
    def _photo_folder_model(root, book):
        """Infer only the supported model/work and selected-model/work layouts."""
        parts = PurePosixPath(book["path"]).parts
        model_name = root.name if len(parts) == 1 else parts[0] if len(parts) == 2 else ""
        # Some collections decorate just one side of the model directory,
        # such as "【模特甲". Strip only edge ornaments, never interior text.
        while True:
            cleaned = model_name.strip().strip("【】[]（）()「」『』").strip()
            if cleaned == model_name:
                break
            model_name = cleaned
        if (not model_name or len(model_name) > 100
                or any(unicodedata.category(char) == "Cc" for char in model_name)):
            model_name = ""
        return model_name

    @staticmethod
    def _folder_model(connection, name, *, automatic=False):
        normalized = unicodedata.normalize("NFKC", name).casefold()
        if automatic:
            if connection.execute("SELECT 1 FROM suppressed_model_names WHERE normalized_name=?", (normalized,)).fetchone():
                return None
        else:
            # Explicitly creating/selecting a name is an intentional way to
            # restore it; ordinary scans must respect an earlier deletion.
            connection.execute("DELETE FROM suppressed_model_names WHERE normalized_name=?", (normalized,))
        # A directory keeps pointing to its model after the display name is
        # edited. Resolving aliases first also covers new works in that folder.
        existing = connection.execute("SELECT model_id AS id FROM model_folder_names WHERE normalized_name=?",
                                      (normalized,)).fetchone()
        if existing:
            return existing["id"]
        existing = connection.execute("SELECT id FROM models WHERE normalized_name=?", (normalized,)).fetchone()
        model_id = existing["id"] if existing else secrets.token_hex(12)
        if existing is None:
            connection.execute("INSERT INTO models(id,name,normalized_name) VALUES(?,?,?)",
                               (model_id, name, normalized))
        connection.execute("INSERT INTO model_folder_names(normalized_name,model_id) VALUES(?,?)",
                           (normalized, model_id))
        return model_id

    def _apply_book_defaults(self, connection, config, root, book):
        media_type = config["media_type"]
        release_date = title_date_prefix(book["title"]) if media_type in ("photo", "magazine") else ""
        if media_type == "magazine" and book["format"] == "epub" and not release_date:
            # An EPUB can supply a display title that omits the date in its filename.
            release_date = title_date_prefix(PurePosixPath(book["path"]).stem)
        if media_type == "photo" or release_date:
            connection.execute("INSERT OR IGNORE INTO book_metadata(book_id) VALUES(?)", (book["id"],))
        connection.execute("UPDATE book_metadata SET release_date=? WHERE book_id=? AND release_date_manual=0",
                           (release_date, book["id"]))
        if media_type == "magazine":
            return
        previous = connection.execute(
            "SELECT models_manual,models_auto_suppressed,folder_model_id FROM book_metadata WHERE book_id=?",
            (book["id"],)).fetchone()
        if previous is None:
            return
        model_name = self._photo_folder_model(root, book) if media_type == "photo" else ""
        manual = bool(previous["models_manual"])
        suppressed = bool(previous["models_auto_suppressed"])
        default_model = config.get("default_author_id")
        # A chosen default and manual work bindings take precedence. In those
        # cases even creating a folder-derived registry entry would be wrong.
        model_id = (self._folder_model(connection, model_name, automatic=True)
                    if model_name and not default_model and not manual and not suppressed else None)
        if manual and not default_model and not suppressed:
            # Keep an already resolved folder label for compatibility without
            # creating any new registry entry behind a manual work selection.
            model_id = previous["folder_model_id"]
        connection.execute("UPDATE book_metadata SET folder_model_id=? WHERE book_id=?", (model_id, book["id"]))
        if not manual:
            connection.execute("DELETE FROM book_models WHERE book_id=?", (book["id"],))
            selected_model = default_model or model_id
            if selected_model is not None:
                connection.execute("INSERT INTO book_models(book_id,model_id,position) VALUES(?,?,0)",
                                   (book["id"], selected_model))

    @staticmethod
    def _export(row, models=None):
        book = {key: row[key] for key in ("id", "title", "series", "path", "format",
                                          "page_count", "size", "modified", "added_at",
                                          "library_id", "library_name", "author",
                                          "media_type", "library_reading_mode", "reading_mode", "reading_direction",
                                          "release_date", "reading_direction_override",
                                          "reading_mode_override", "source_root", "cover_source")}
        book["title"] = row["title_override"] or row["title"]
        book["source_title"] = row["title"]
        book["title_override"] = row["title_override"]
        if row["media_type"] == "magazine":
            book["magazine_info"] = row["magazine_info"]
        if not row["title_override"] and row["media_type"] in ("photo", "magazine") and row["hide_date_prefix"]:
            prefix = title_date_prefix(row["title"])
            if prefix:
                book["title"] = row["title"][len(prefix):].lstrip() or row["title"]
        book["cover_page"] = min(max(row["cover_page"], 0), max(row["page_count"] - 1, 0))
        book["cover_version"] = Library._cover_version(row)
        if row["format"] == "pdf":
            book["page_revision"] = hashlib.sha256(row["signature"].encode()).hexdigest()[:24]
        elif row["format"] == "epub":
            book["page_revision"] = row["signature"][:24]
            metadata = json.loads(row["epub_metadata"])
            book["reader_kind"] = "images"
            book["document_author"] = metadata.get("author", "")
            book["document_language"] = metadata.get("language", "")
        # Keep the resolved preference available when its direction is not
        # supported by the current layout. A hidden but authorized library
        # may not be present in the client's library list to resolve it again.
        book["reading_direction_stored"] = row["reading_direction"]
        if book["reading_mode"] == "webtoon":
            book["reading_direction"] = "ttb"
        elif book["reading_mode"] == "double" and book["reading_direction"] == "ttb":
            book["reading_direction"] = "ltr"
        book["reading_preferences"] = {"reading_mode": row["personal_reading_mode"],
                                       "reading_direction": row["personal_reading_direction"]}
        # Omit untouched switches so the reader can apply its defaults. An
        # explicit false is a saved choice, including on a different device.
        for field in ("cover_alone", "spread_offset"):
            if row[field] is not None:
                book["reading_preferences"][field] = bool(row[field])
        book["models"] = models or []
        book["favorite"] = bool(row["favorite"])
        book["progress"] = None if row["page"] is None else {
            "page": row["page"], "completed": bool(row["completed"]), "updated_at": row["updated_at"]}
        return book

    def _select(self, connection, book_id=None, library_id=None, visible=False, management=False):
        actor = self._actor(connection)
        access, arguments = self._access_sql(connection, visible=visible, management=management)
        # Directory exports never need the potentially huge page manifest or
        # PDF geometry. Single-book/internal callers retain the complete row.
        columns = 'b.*' if book_id is not None else ','.join('b.' + name for name in (
            'id', 'title', 'series', 'path', 'format', 'page_count', 'size', 'modified', 'added_at',
            'signature', 'library_id', 'source_root', 'epub_metadata'))
        sql = 'SELECT ' + columns + ', ' + COVER_SIGNATURE_SQL + ''' AS cover_signature,
            p.page, p.completed, p.updated_at, p.position AS read_position, COALESCE(f.favorite,0) AS favorite,
            l.name AS library_name, l.path AS library_path,
            CASE WHEN l.media_type='photo' THEN COALESCE(library_author.name,folder_model.name,l.default_author)
                 ELSE COALESCE(library_author.name,l.default_author) END AS author,
            l.media_type, l.reading_mode AS library_reading_mode,
            COALESCE(rp.reading_mode,m.reading_mode_override,l.reading_mode) AS reading_mode,
            COALESCE(rp.reading_direction,m.reading_direction_override,l.reading_direction) AS reading_direction,
            rp.reading_mode AS personal_reading_mode, rp.reading_direction AS personal_reading_direction,
            rp.cover_alone, rp.spread_offset,
            m.title AS title_override, COALESCE(m.release_date,'') AS release_date,
            COALESCE(m.magazine_info,'') AS magazine_info,
            COALESCE(m.cover_page,0) AS cover_page, m.reading_direction_override,
            m.reading_mode_override, l.hide_date_prefix,
            COALESCE(m.cover_source,'page') AS cover_source,
            COALESCE(m.cover_file,'') AS cover_file, COALESCE(m.cover_revision,0) AS cover_revision
            FROM books b LEFT JOIN progress p ON p.book_id=b.id AND p.user_id=?
            LEFT JOIN favorites f ON f.book_id=b.id AND f.user_id=?
            LEFT JOIN reading_preferences rp ON rp.book_id=b.id AND rp.user_id=?
            LEFT JOIN book_metadata m ON m.book_id=b.id
            LEFT JOIN models folder_model ON folder_model.id=m.folder_model_id
            JOIN media_libraries l ON l.id=b.library_id
            LEFT JOIN models library_author ON library_author.id=l.default_author_id WHERE b.active=1 AND ''' + access
        parameters = [actor['id']] * 3 + arguments
        if book_id is not None:
            return connection.execute(sql + ' AND b.id=?', [*parameters, book_id]).fetchone()
        if library_id is not None:
            return connection.execute(sql + ' AND b.library_id=?', [*parameters, library_id]).fetchall()
        return connection.execute(sql, parameters).fetchall()

    def save_reading_preferences(self, book_id, body):
        if not isinstance(body, dict) or set(body) - {'reading_mode', 'reading_direction', 'cover_alone', 'spread_offset'}:
            raise ReaderError('个人阅读偏好只接受阅读方式、方向和双页设置。')
        for field in ('cover_alone', 'spread_offset'):
            if field in body and not isinstance(body[field], bool):
                raise ReaderError('双页设置需要是开关值。')
        with closing(self.connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            book = self._select(connection, book_id)
            if book is None:
                raise ReaderError('作品不存在。', 404)
            mode = body.get('reading_mode', book['personal_reading_mode'])
            direction = body.get('reading_direction', book['personal_reading_direction'])
            if mode is not None and (not isinstance(mode, str) or mode not in ('single','double','webtoon')):
                raise ReaderError('阅读方式需要是 single、double、webtoon 或 null。')
            if direction is not None and (not isinstance(direction, str) or direction not in ('ltr','rtl','ttb')):
                raise ReaderError('阅读方向需要是 ltr、rtl、ttb 或 null。')
            connection.execute('''INSERT INTO reading_preferences(
                user_id,book_id,reading_mode,reading_direction,cover_alone,spread_offset)
                VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,book_id) DO UPDATE SET
                reading_mode=excluded.reading_mode,reading_direction=excluded.reading_direction,
                cover_alone=excluded.cover_alone,spread_offset=excluded.spread_offset''',
                (self._actor(connection)['id'], book_id, mode, direction,
                 body.get('cover_alone', book['cover_alone']), body.get('spread_offset', book['spread_offset'])))
        return {'book': self.book(book_id)}

    def book(self, book_id, internal=False, management=False):
        with closing(self.connect()) as connection:
            if management:
                self.require_admin(connection)
            row = self._select(connection, book_id, management=management)
            if row is None:
                raise ReaderError("作品不存在，可能已被移动，请重新扫描写真库。", 404)
            if internal:
                return dict(row)
            book = self._export(row, self._models_for_books(connection, [book_id]).get(book_id))
            if row["format"] == "pdf":
                book["page_sizes"] = json.loads(row["pdf_sizes"])
            elif row["format"] == "epub":
                metadata = json.loads(row["epub_metadata"])
                book["epub_chapters"] = metadata["chapters"]
                book["epub_toc"] = metadata["toc"]
            book["bookmarks"] = self._bookmarks(connection, book_id)
            return book

    def _models_for_books(self, connection, book_ids):
        result = {}
        access, arguments = self._access_sql(connection, 'other', visible=True)
        bindings, models = [], {}
        for offset in range(0, len(book_ids), 500):
            batch = book_ids[offset:offset + 500]
            marks = ','.join('?' for _ in batch)
            rows = connection.execute(f'''SELECT bm.book_id,m.id,m.name,m.avatar_file,m.avatar_revision FROM book_models bm
                JOIN models m ON m.id=bm.model_id WHERE bm.book_id IN ({marks})
                ORDER BY bm.book_id,bm.position,m.id''', batch)
            for row in rows:
                bindings.append((row['book_id'], row['id']))
                models[row['id']] = dict(row)
        fallback_ids = [identifier for identifier, model in models.items() if not model['avatar_file']]
        fallback = {}
        for offset in range(0, len(fallback_ids), 500):
            batch = fallback_ids[offset:offset + 500]
            marks = ','.join('?' for _ in batch)
            for row in connection.execute(f'''SELECT obm.model_id,MIN(other.id) AS cover_book_id
                FROM book_models obm JOIN books other ON other.id=obm.book_id
                WHERE obm.model_id IN ({marks}) AND other.active=1 AND {access} GROUP BY obm.model_id''',
                [*batch, *arguments]):
                fallback[row['model_id']] = row['cover_book_id']
        exported = {}
        for identifier, row in models.items():
            row['cover_book_id'] = fallback.get(identifier)
            model = {key: row[key] for key in ('id', 'name', 'avatar_revision')}
            model['avatar_url'] = self._model_avatar_url(row)
            exported[identifier] = model
        for book_id, identifier in bindings:
            result.setdefault(book_id, []).append(dict(exported[identifier]))
        return result

    def listing(self, library_id=None):
        # The catalogue and its scanning flag are one snapshot. Otherwise a
        # scan can publish between the row query and the libraries query,
        # returning old rows with scanning=False and ending client polling.
        with self.state_lock, closing(self.connect()) as connection:
            if library_id is not None:
                self._library_config(library_id, connection)
            rows = self._select(connection, library_id=library_id, visible=True)
            models = self._models_for_books(connection, [row["id"] for row in rows])
            books = [self._export(row, models.get(row["id"])) for row in rows]
            libraries = self.libraries(include_covers=False)["libraries"]
        books.sort(key=lambda book: (natural_key(book["title"]), natural_key(book["series"]), book["path"]))
        if library_id is not None:
            libraries = [item for item in libraries if item["id"] == library_id]
        scans = [item["last_scan"] for item in libraries if item["last_scan"] is not None]
        errors = [{**error, "library_id": item["id"], "library_name": item["name"]}
                  for item in libraries for error in item["errors"]]
        return dict(books=books, scanning=any(item["scanning"] for item in libraries),
                    last_scan=max(scans) if scans else None, errors=errors)

    @staticmethod
    def _text(value, label, maximum, blank=False, multiline=False):
        if not isinstance(value, str):
            raise ReaderError(f"{label}需要是文字。")
        value = value.strip()
        if len(value) > maximum or (not blank and not value):
            raise ReaderError(f"{label}需要{'不超过' if blank else ' 1 至 '}{maximum}个字符。")
        if any(unicodedata.category(char) == "Cc" and not (multiline and char in "\n\r\t")
               for char in value):
            raise ReaderError(f"{label}不能包含控制字符。")
        return value

    @staticmethod
    def _cover_version(book):
        signature = book["cover_signature"] if book["format"] == "webdav" else book["signature"]
        value = f"{signature}:{book['cover_source']}:{book['cover_page']}:{book['cover_revision']}"
        if book["format"] == "epub":
            value += ":epub-images-v2"
        return hashlib.sha256(value.encode()).hexdigest()[:24]

    @staticmethod
    def _thumbnail(data, allow_bmp=False):
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(BytesIO(data) if isinstance(data, (bytes, bytearray)) else data) as image:
                    if image.format not in (("JPEG", "PNG", "WEBP", "GIF", "AVIF", "BMP") if allow_bmp else ("JPEG", "PNG", "WEBP", "GIF", "AVIF")):
                        raise ReaderError("封面只支持 JPG、PNG、WebP、GIF 或 AVIF 图片。", 422)
                    if image.width <= 0 or image.height <= 0 or image.width * image.height > MAX_COVER_PIXELS:
                        raise ReaderError("封面图片不能超过 4000 万像素。", 422)
                    # JPEG can decode at a reduced resolution; readers still
                    # receive their untouched original page from /pages/{n}.
                    image.draft("RGB", (800, 1200))
                    image.seek(0)
                    image.load()
                    image = ImageOps.exif_transpose(image)
                    image.thumbnail((400, 600), Image.Resampling.LANCZOS)
                    if image.mode in ("RGBA", "LA") or "transparency" in image.info:
                        rgba = image.convert("RGBA")
                        rgb = Image.new("RGB", image.size, "white")
                        rgb.paste(rgba, mask=rgba.getchannel("A"))
                    else:
                        rgb = image.convert("RGB")
                    output = BytesIO()
                    rgb.save(output, "JPEG", quality=82, optimize=True)
                    return output.getvalue()
        except ReaderError:
            raise
        except (UnidentifiedImageError, OSError, ValueError, SyntaxError,
                Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
            raise ReaderError("封面图片损坏、不受支持或像素过大，请选择另一张图片。", 422) from error

    def _decode_cover_upload(self, value):
        if not isinstance(value, dict) or not isinstance(value.get("data"), str):
            raise ReaderError("上传封面需要包含 base64 编码的 data。")
        encoded = value["data"]
        if not encoded or len(encoded) > 4 * ((MAX_COVER_UPLOAD_BYTES + 2) // 3):
            raise ReaderError("上传封面不能超过 6 MiB。", 413)
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ReaderError("上传封面的 base64 数据无效。") from error
        if not data or len(data) > MAX_COVER_UPLOAD_BYTES:
            raise ReaderError("上传封面不能为空，且不能超过 6 MiB。", 413)
        return self._thumbnail(data)

    @staticmethod
    def _decode_avatar_upload(value):
        mime = None
        if isinstance(value, str):
            match = re.fullmatch(r"data:(image/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)", value)
            if match is None:
                raise ReaderError("头像需要是 JPG、PNG 或 WebP 图片的 data URL。")
            mime, encoded = match.groups()
        elif isinstance(value, dict) and isinstance(value.get("data"), str):
            encoded = value["data"]
            mime = value.get("mime")
            if mime is not None and mime not in ("image/jpeg", "image/png", "image/webp"):
                raise ReaderError("头像只支持 JPG、PNG 或 WebP 图片。", 422)
        else:
            raise ReaderError("上传头像需要包含 base64 编码的图片。")
        if not encoded or len(encoded) > 4 * ((MAX_COVER_UPLOAD_BYTES + 2) // 3):
            raise ReaderError("上传头像不能为空，且不能超过 6 MiB。", 413)
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ReaderError("上传头像的 base64 数据无效。") from error
        if not data or len(data) > MAX_COVER_UPLOAD_BYTES:
            raise ReaderError("上传头像不能为空，且不能超过 6 MiB。", 413)
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(BytesIO(data)) as source:
                    formats = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
                    if source.format not in formats or (mime and formats[source.format] != mime):
                        raise ReaderError("头像的格式无效，只支持 JPG、PNG 或 WebP 图片。", 422)
                    if source.width <= 0 or source.height <= 0 or source.width * source.height > MAX_COVER_PIXELS:
                        raise ReaderError("头像图片不能超过 4000 万像素。", 422)
                    source.draft("RGB", (512, 512))
                    source.seek(0)
                    source.load()
                    image = ImageOps.exif_transpose(source)
                    if image.mode in ("RGBA", "LA") or "transparency" in image.info:
                        rgba = image.convert("RGBA")
                        image = Image.new("RGB", rgba.size, "white")
                        image.paste(rgba, mask=rgba.getchannel("A"))
                    else:
                        image = image.convert("RGB")
                    image = ImageOps.fit(image, (256, 256), Image.Resampling.LANCZOS)
                    output = BytesIO()
                    image.save(output, "JPEG", quality=85, optimize=True)
                    return output.getvalue()
        except ReaderError:
            raise
        except (UnidentifiedImageError, OSError, ValueError, SyntaxError,
                Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
            raise ReaderError("头像图片损坏、不受支持或像素过大，请选择另一张图片。", 422) from error

    def _avatar_change(self, body, prefix, previous, decoded=None):
        reset = body.get("avatar_reset", False)
        if type(reset) is not bool:
            raise ReaderError("恢复默认头像需要 true 或 false。")
        if reset and "avatar_upload" in body:
            raise ReaderError("上传头像和恢复默认头像不能同时提交。")
        if "avatar_upload" not in body and not reset:
            return previous["avatar_file"], previous["avatar_revision"], None
        revision = previous["avatar_revision"] + 1
        if reset:
            return "", revision, None
        data = decoded if decoded is not None else self._decode_avatar_upload(body["avatar_upload"])
        name = prefix + "-" + secrets.token_hex(12) + ".jpg"
        temporary = self.avatars / (".tmp-" + secrets.token_hex(12))
        try:
            with temporary.open("xb") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, self.avatars / name)
        finally:
            temporary.unlink(missing_ok=True)
        return name, revision, name

    def _discard_avatar(self, name):
        if name and re.fullmatch(r"(?:user-[1-9][0-9]*|model-[a-f0-9]{24})-[a-f0-9]{24}\.jpg", name):
            try:
                (self.avatars / name).unlink(missing_ok=True)
            except OSError:
                LOG.warning("Could not remove obsolete avatar %s", name)

    def avatar(self, kind, identifier):
        with self.avatar_lock, closing(self.connect()) as connection:
            if kind == "user" and identifier.isdecimal() and len(identifier) <= 10:
                actor = self._actor(connection)
                if actor["role"] != "admin" and int(identifier) != actor["id"]:
                    raise ReaderError("头像不存在。", 404)
                row = connection.execute("SELECT * FROM users WHERE id=?", (int(identifier),)).fetchone()
                prefix = "user-" + identifier
            elif kind == "models":
                row = self._model_access(connection, identifier)
                prefix = "model-" + identifier
            else:
                row = None
            if row is None or not row["avatar_file"]:
                raise ReaderError("自定义头像不存在。", 404)
            name = row["avatar_file"]
            if not re.fullmatch(re.escape(prefix) + r"-[a-f0-9]{24}\.jpg", name):
                raise ReaderError("头像文件无效，请重新上传。", 422)
            try:
                path = self.avatars / name
                attributes = path.lstat()
                if not stat.S_ISREG(attributes.st_mode) or is_link_node(attributes) or attributes.st_size > MAX_COVER_UPLOAD_BYTES:
                    raise ReaderError("头像文件无效，请重新上传。", 422)
                data = path.read_bytes()
            except OSError as error:
                raise ReaderError("头像文件不存在，请重新上传。", 404) from error
            return data, "image/jpeg", '"' + hashlib.sha256(data).hexdigest() + '"'

    def _write_cover(self, name, data):
        temporary = self.covers / (".tmp-" + secrets.token_hex(12))
        try:
            with temporary.open("xb") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, self.covers / name)
            if hasattr(self, "cache_manager"):
                self.cache_manager.enforce_cover_limit()
        finally:
            temporary.unlink(missing_ok=True)

    def _prune_covers(self, book_id, keep):
        # Only remove files created by this reader, never arbitrary /data files.
        for candidate in self.covers.glob(book_id + "-*.jpg"):
            if candidate.name not in keep and re.fullmatch(
                    re.escape(book_id) + r"-(?:page|upload)-[a-f0-9]{24}\.jpg", candidate.name):
                try:
                    candidate.unlink()
                except OSError:
                    LOG.warning("Could not remove obsolete cover %s", candidate.name)

    @staticmethod
    def _model_ids(connection, value):
        if (not isinstance(value, list) or len(value) > 100
                or any(not isinstance(item, str) or not re.fullmatch(r"[a-f0-9]{24}", item) for item in value)):
            raise ReaderError("模特需要是最多 100 个有效模特 ID 组成的数组。")
        model_ids = list(dict.fromkeys(value))
        if model_ids:
            marks = ",".join("?" for _ in model_ids)
            count = connection.execute(f"SELECT COUNT(*) FROM models WHERE id IN ({marks})", model_ids).fetchone()[0]
            if count != len(model_ids):
                raise ReaderError("所选模特不存在，请刷新模特列表。")
        return model_ids

    @staticmethod
    def _replace_book_models(connection, book_id, model_ids):
        connection.execute("DELETE FROM book_models WHERE book_id=?", (book_id,))
        connection.executemany("INSERT INTO book_models(book_id,model_id,position) VALUES(?,?,?)",
            [(book_id, model_id, index) for index, model_id in enumerate(model_ids)])

    def save_book_metadata(self, book_id, body):
        with self.cover_lock, closing(self.connect()) as connection, connection:
            book = self._select(connection, book_id)
            if book is None:
                raise ReaderError("作品不存在，请重新扫描写真库。", 404)
            self.require_permission("edit_metadata", connection)
            updates = {}
            if "magazine_info" in body:
                if book["media_type"] != "magazine":
                    raise ReaderError("杂志资料只能填写在杂志中。")
                value = body["magazine_info"]
                if not isinstance(value, str):
                    raise ReaderError("杂志资料需要是文字。")
                value = value.replace("\r\n", "\n").replace("\r", "\n")
                if len(value) > MAX_MAGAZINE_INFO_CHARS:
                    raise ReaderError(f"杂志资料最多可填写 {MAX_MAGAZINE_INFO_CHARS:,} 个字符。")
                if any(unicodedata.category(char) in ("Cc", "Cs") and char not in "\n\t" for char in value):
                    raise ReaderError("杂志资料不能包含控制字符。")
                updates["magazine_info"] = value
            if "title" in body:
                value = body["title"]
                updates["title"] = None if value is None else self._text(value, "作品名称", 200, blank=True) or None
            if "release_date" in body:
                value = body["release_date"]
                if not isinstance(value, str):
                    raise ReaderError("发布日期需要是 YYYY-MM-DD 或空字符串。")
                if value:
                    try:
                        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
                            raise ValueError()
                        date.fromisoformat(value)
                    except ValueError as error:
                        raise ReaderError("发布日期需要是有效的 YYYY-MM-DD 日期。") from error
                updates["release_date"] = value
                updates["release_date_manual"] = 1
            if "cover_page" in body:
                value = body["cover_page"]
                if type(value) is not int or not 0 <= value < book["page_count"]:
                    raise ReaderError("封面页码需要在作品的页码范围内。")
                updates["cover_page"] = value
            cover_source = body.get("cover_source")
            if "cover_source" in body and cover_source not in ("page", "upload"):
                raise ReaderError("封面来源需要是 page 或 upload。")
            if "cover_upload" in body and cover_source == "page":
                raise ReaderError("上传封面时不能同时选择作品内页封面。")
            if cover_source == "upload" and "cover_upload" not in body and book["cover_source"] != "upload":
                raise ReaderError("请先上传封面图片。")
            if "reading_direction" in body:
                value = body["reading_direction"]
                if value not in (None, "ltr", "rtl", "ttb"):
                    raise ReaderError("阅读方向需要是 ltr、rtl、ttb，或 null 跟随写真库。")
                updates["reading_direction_override"] = value
            if "reading_mode" in body:
                value = body["reading_mode"]
                if value not in (None, "", "single", "double", "webtoon"):
                    raise ReaderError("阅读方式需要是 single、double、webtoon，或 null 跟随写真库。")
                updates["reading_mode_override"] = value or None
            model_ids = None
            if "model_ids" in body:
                if book["media_type"] == "magazine":
                    raise ReaderError("杂志没有模特关联。")
                model_ids = self._model_ids(connection, body["model_ids"])
                updates["models_manual"] = 1
            upload_name = None
            if "cover_upload" in body:
                thumbnail = self._decode_cover_upload(body["cover_upload"])
                upload_name = book_id + "-upload-" + secrets.token_hex(12) + ".jpg"
                self._write_cover(upload_name, thumbnail)
                updates.update(cover_source="upload", cover_file=upload_name,
                               cover_revision=book["cover_revision"] + 1)
            elif cover_source == "page" or ("cover_page" in body and cover_source is None):
                if (book["cover_source"] != "page" or book["cover_file"]
                        or updates.get("cover_page", book["cover_page"]) != book["cover_page"]):
                    updates.update(cover_source="page", cover_file="",
                                   cover_revision=book["cover_revision"] + 1)
            if updates:
                try:
                    connection.execute("INSERT OR IGNORE INTO book_metadata(book_id) VALUES(?)", (book_id,))
                    fields = ",".join(key + "=?" for key in updates)
                    connection.execute(f"UPDATE book_metadata SET {fields} WHERE book_id=?", [*updates.values(), book_id])
                    if model_ids is not None:
                        self._replace_book_models(connection, book_id, model_ids)
                    connection.commit()
                except BaseException:
                    if upload_name:
                        (self.covers / upload_name).unlink(missing_ok=True)
                    raise
                if "cover_source" in updates:
                    self._prune_covers(book_id, {updates["cover_file"]})
        return {"book": self.book(book_id)}

    @staticmethod
    def _model_avatar_url(row):
        if row["avatar_file"]:
            return f"/api/avatars/models/{row['id']}?v={row['avatar_revision']}"
        if row["cover_book_id"]:
            return f"/api/books/{row['cover_book_id']}/cover"
        return None

    def _models(self, connection, model_id=None):
        actor = self._actor(connection)
        access, arguments = self._access_sql(connection, visible=model_id is None)
        sql = f'''SELECT m.id,m.name,m.avatar_file,m.avatar_revision,COUNT(b.id) AS book_count,MIN(b.id) AS cover_book_id
            FROM models m LEFT JOIN book_models bm ON bm.model_id=m.id
            LEFT JOIN books b ON b.id=bm.book_id AND b.active=1 AND {access}'''
        parameters = list(arguments)
        if model_id is not None:
            sql += ' WHERE m.id=?'
            parameters.append(model_id)
        sql += ' GROUP BY m.id'
        if actor['role'] != 'admin':
            sql += ' HAVING COUNT(b.id)>0 OR MAX(m.created_by)=?'
            parameters.append(actor['id'])
        elif model_id is None:
            # Keep unused registry entries manageable while hiding models whose
            # active works all belong to personally hidden libraries.
            sql += ''' HAVING COUNT(b.id)>0 OR NOT EXISTS(SELECT 1 FROM book_models all_bm
                JOIN books all_b ON all_b.id=all_bm.book_id AND all_b.active=1 WHERE all_bm.model_id=m.id)'''
        rows = connection.execute(sql, parameters).fetchall()
        result = []
        for row in rows:
            model = {key: row[key] for key in ('id','name','book_count','cover_book_id','avatar_revision')}
            model['avatar_url'] = self._model_avatar_url(row)
            result.append(model)
        return result

    def models(self):
        with closing(self.connect()) as connection:
            models = self._models(connection)
            if self._actor(connection)["role"] == "admin":
                used = self._used_model_ids(connection)
                for model in models:
                    model["unused"] = model["id"] not in used
        models.sort(key=lambda model: natural_key(model["name"]))
        return {"models": models}

    @staticmethod
    def _used_model_ids(connection):
        # Visible work counts can omit hidden libraries and offline sources.
        # A folder binding can also survive a manual edit of the work's models.
        return {row[0] for row in connection.execute("""
            SELECT model_id FROM book_models
            UNION SELECT folder_model_id FROM book_metadata WHERE folder_model_id IS NOT NULL
            UNION SELECT default_author_id FROM media_libraries WHERE default_author_id IS NOT NULL
        """)}

    def regenerate_model_avatar(self, model_id, body):
        """Return a small draft avatar; saving the model is a separate action."""
        from avatar_face_crop import MAX_COVERS, MAX_COVER_BYTES, MAX_AVATAR_BYTES
        with self.avatar_lock, closing(self.connect()) as connection:
            model = self._model_access(connection, model_id, editing=True)
            self.require_permission("manage_models", connection)
            if not isinstance(body, dict) or set(body) - {"exclude_book_id"}:
                raise ReaderError("重新生成头像只接受上一次选择的作品编号。")
            excluded = body.get("exclude_book_id")
            if excluded is not None and (not isinstance(excluded, str)
                                         or not re.fullmatch(r"[a-f0-9]{24}", excluded)):
                raise ReaderError("头像来源的作品编号无效。")
            access, arguments = self._access_sql(connection)
            eligible = f'''SELECT b.id FROM book_models bm JOIN books b ON b.id=bm.book_id
                WHERE bm.model_id=? AND b.active=1 AND b.removed=0 AND {access}'''
            candidates = [row["id"] for row in connection.execute(
                eligible + " ORDER BY b.id", [model_id, *arguments])]
            if not candidates:
                raise ReaderError("此模特还没有可用于生成头像的已入库作品。", 422)
            avoided = excluded or (candidates[0] if not model["avatar_file"] else None)
            choices = [book_id for book_id in candidates if book_id != avoided] or candidates
            secrets.SystemRandom().shuffle(choices)

        # Avatar reads/saves remain available while the isolated CPU worker is
        # running or waiting for a shared task slot. Only bounded cached covers
        # enter the detector; neither originals nor arbitrary paths are passed.
        covers, sources = [], []
        last_error = None
        for book_id in choices[:MAX_COVERS]:
            try:
                data, mime, _ = self.cover(book_id)
                if mime != "image/jpeg" or not data or len(data) > MAX_COVER_BYTES:
                    raise ReaderError("作品封面无效，请重新生成作品封面。", 422)
                with Image.open(BytesIO(data)) as image:
                    if image.format != "JPEG" or not (0 < image.width <= 400 and 0 < image.height <= 600):
                        raise ReaderError("作品封面尺寸无效，请重新生成作品封面。", 422)
                covers.append(data)
                sources.append(book_id)
            except ReaderError as error:
                if error.status in (401, 403):
                    raise
                last_error = error
            except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as error:
                last_error = error
        while covers:
            result = self.image_search.avatar_preview(covers)
            if (not isinstance(result, dict) or type(result.get("index")) is not int
                    or not 0 <= result["index"] < len(covers)
                    or type(result.get("face_found")) is not bool
                    or not isinstance(result.get("avatar"), bytes)
                    or not 0 < len(result["avatar"]) <= MAX_AVATAR_BYTES):
                raise ReaderError("头像生成结果无效，请重试。", 422)
            avatar, index = result["avatar"], result["index"]
            try:
                with Image.open(BytesIO(avatar)) as image:
                    if image.format != "JPEG" or image.size != (256, 256):
                        raise ValueError("Invalid avatar dimensions")
                    image.load()
            except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as error:
                raise ReaderError("头像生成结果无效，请重试。", 422) from error
            book_id = sources[index]
            with self.avatar_lock, closing(self.connect()) as connection:
                self._model_access(connection, model_id, editing=True)
                self.require_permission("manage_models", connection)
                access, arguments = self._access_sql(connection)
                valid = connection.execute(f'''SELECT 1 FROM book_models bm JOIN books b ON b.id=bm.book_id
                    WHERE bm.model_id=? AND b.id=? AND b.active=1 AND b.removed=0 AND {access}''',
                    [model_id, book_id, *arguments]).fetchone()
            if not valid:
                # The chosen work may have been removed while processing. Drop
                # it and try the remaining bounded batch, never expose its draft.
                covers.pop(index)
                sources.pop(index)
                continue
            return {"avatar_upload": "data:image/jpeg;base64," + base64.b64encode(avatar).decode("ascii"),
                    "cover_book_id": book_id, "crop_method": "face" if result["face_found"] else "center"}
        raise ReaderError("暂时无法从关联作品封面生成头像，请检查作品封面后重试。", 422) from last_error

    def save_model(self, body, model_id=None):
        with self.avatar_lock, closing(self.connect()) as connection, connection:
            if model_id is not None:
                self._model_access(connection, model_id, editing=True)
            self.require_permission("manage_models", connection)
            previous = connection.execute("SELECT * FROM models WHERE id=?", (model_id,)).fetchone() if model_id is not None else None
            if model_id is not None and previous is None:
                raise ReaderError("模特不存在，请刷新后重试。", 404)
            name = self._text(body.get("name", previous["name"] if previous else None), "模特名称", 100)
            normalized = unicodedata.normalize("NFKC", name).casefold()
            # Decode before any changes so a malformed avatar cannot partly
            # create or rename a model. Reusing an existing name does not edit it.
            decoded = self._decode_avatar_upload(body["avatar_upload"]) if "avatar_upload" in body else None
            if "avatar_reset" in body and type(body["avatar_reset"]) is not bool:
                raise ReaderError("恢复默认头像需要 true 或 false。")
            if body.get("avatar_reset") and "avatar_upload" in body:
                raise ReaderError("上传头像和恢复默认头像不能同时提交。")
            existing = connection.execute("SELECT id FROM models WHERE normalized_name=?", (normalized,)).fetchone()
            if existing and existing["id"] != model_id:
                self._model_access(connection, existing["id"])
                if model_id is not None:
                    raise ReaderError("已有同名模特，请使用不同名称。", 409)
                connection.execute("DELETE FROM suppressed_model_names WHERE normalized_name=?", (normalized,))
                return {"model": self._models(connection, existing["id"])[0]}, 200
            if model_id is None:
                model_id = secrets.token_hex(12)
                try:
                    connection.execute("INSERT INTO models(id,name,normalized_name,created_by) VALUES(?,?,?,?)",
                                       (model_id, name, normalized, self._actor(connection)["id"]))
                except sqlite3.IntegrityError:
                    # Concurrent creation of the same name reuses the winning
                    # model rather than introducing duplicate relationships.
                    existing = connection.execute("SELECT id FROM models WHERE normalized_name=?", (normalized,)).fetchone()
                    if existing is None:
                        raise
                    return {"model": self._models(connection, existing["id"])[0]}, 200
                status = 201
            else:
                try:
                    connection.execute("UPDATE models SET name=?,normalized_name=? WHERE id=?", (name, normalized, model_id))
                    connection.execute("UPDATE media_libraries SET default_author=? WHERE default_author_id=?",
                                       (name, model_id))
                    connection.execute("INSERT OR IGNORE INTO model_folder_names(normalized_name,model_id) VALUES(?,?)",
                                       (previous["normalized_name"], model_id))
                except sqlite3.IntegrityError as error:
                    raise ReaderError("已有同名模特，请使用不同名称。", 409) from error
                status = 200
            connection.execute("DELETE FROM suppressed_model_names WHERE normalized_name=?", (normalized,))
            before = previous or {"avatar_file": "", "avatar_revision": 0}
            avatar = self._avatar_change(body, "model-" + model_id, before, decoded)
            try:
                connection.execute("UPDATE models SET avatar_file=?,avatar_revision=? WHERE id=?",
                                   (avatar[0], avatar[1], model_id))
                connection.commit()
            except BaseException:
                self._discard_avatar(avatar[2])
                raise
            if avatar[0] != before["avatar_file"]:
                self._discard_avatar(before["avatar_file"])
            return {"model": self._models(connection, model_id)[0]}, status

    def remove_model(self, model_id):
        return self.batch_models({"action": "remove", "ids": [model_id]})

    def batch_models(self, body):
        if body.get("action") != "remove":
            raise ReaderError("模特批量操作仅支持移除。")
        ids = self._batch_ids(body.get("ids"))
        selected = set(ids)
        expected = body.get("expected_unused", [])
        unused = set(self._batch_ids(expected)) if expected != [] else set()
        if not unused <= selected:
            raise ReaderError("未使用的模特必须在所选范围内。")
        marks = ",".join("?" for _ in ids)
        with self.state_lock, self.avatar_lock, closing(self.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self.require_permission("manage_models", connection)
            self._validate_targets(connection, "models", ids)
            if unused and not unused.isdisjoint(self._used_model_ids(connection)):
                raise ReaderError("所选模特中有人已被使用，本次未移除任何模特。请重新选择。", 409)
            connection.execute(f"""INSERT OR IGNORE INTO suppressed_model_names(normalized_name)
                SELECT normalized_name FROM models WHERE id IN ({marks})""", ids)
            connection.execute(f"""INSERT OR IGNORE INTO suppressed_model_names(normalized_name)
                SELECT normalized_name FROM model_folder_names WHERE model_id IN ({marks})""", ids)
            # Collect affected books once, even when several selected models
            # appear in the same work. Preserve every other model association.
            connection.execute(f"""WITH chosen AS (SELECT id FROM models WHERE id IN ({marks}))
                INSERT INTO book_metadata(book_id,models_auto_suppressed)
                SELECT id,1 FROM books WHERE
                    id IN (SELECT book_id FROM book_metadata WHERE folder_model_id IN chosen)
                    OR id IN (SELECT book_id FROM book_models WHERE model_id IN chosen)
                    OR library_id IN (SELECT id FROM media_libraries
                        WHERE default_author_id IN chosen AND media_type='photo')
                ON CONFLICT(book_id) DO UPDATE SET models_auto_suppressed=1""", ids)
            connection.execute(f"UPDATE book_metadata SET folder_model_id=NULL WHERE folder_model_id IN ({marks})", ids)
            connection.execute(f"DELETE FROM book_models WHERE model_id IN ({marks})", ids)
            # A running scan with this former default must discard its stale
            # configuration rather than restore a removed foreign key.
            connection.execute(f"""UPDATE media_libraries SET default_author_id=NULL,
                default_author='',revision=revision+1 WHERE default_author_id IN ({marks})""", ids)
            connection.execute(f"DELETE FROM model_folder_names WHERE model_id IN ({marks})", ids)
            connection.execute(f"DELETE FROM models WHERE id IN ({marks})", ids)
            connection.commit()
            for candidate in self.avatars.glob("model-*.jpg"):
                if candidate.name.split("-")[1] in selected:
                    self._discard_avatar(candidate.name)
        return {"removed": ids}

    def _bookmarks(self, connection, book_id=None):
        access, arguments = self._access_sql(connection, visible=book_id is None)
        sql = f'''SELECT k.*,b.page_count,b.format FROM bookmarks k JOIN books b ON b.id=k.book_id
            WHERE k.user_id=? AND b.active=1 AND {access}'''
        parameters = [self._actor(connection)['id'], *arguments]
        if book_id is not None:
            sql += ' AND k.book_id=?'
            parameters.append(book_id)
        rows = connection.execute(sql + ' ORDER BY k.created_at DESC,k.id', parameters).fetchall()
        return [{'id': row['id'], 'book_id': row['book_id'],
                 'page': min(row['page'], max(0,row['page_count']-1)),
                 'note': row['note'], 'created_at': row['created_at'],
                 } for row in rows]

    def bookmarks(self):
        with closing(self.connect()) as connection:
            bookmarks = self._bookmarks(connection)
            rows = self._select(connection, visible=True)
            models = self._models_for_books(connection, [row["id"] for row in rows])
            books = {row["id"]: self._export(row, models.get(row["id"])) for row in rows}
            for bookmark in bookmarks:
                bookmark["book"] = books[bookmark["book_id"]]
        return {"bookmarks": bookmarks}

    def save_bookmark(self, book_id, body):
        page = body.get('page')
        position = self._reading_position(body)
        note = self._text(body.get('note',''), '书签备注', 1000, blank=True, multiline=True)
        with closing(self.connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            book = self._select(connection, book_id)
            if book is None:
                raise ReaderError('作品不存在。', 404)
            if type(page) is not int or not 0 <= page < book['page_count']:
                raise ReaderError('书签页码需要在作品的页码范围内。')
            user_id = self._actor(connection)['id']
            existing = connection.execute('SELECT id FROM bookmarks WHERE user_id=? AND book_id=? AND page=?',
                                          (user_id,book_id,page)).fetchone()
            bookmark_id = existing['id'] if existing else secrets.token_hex(12)
            connection.execute('''INSERT INTO bookmarks(id,user_id,book_id,page,note,created_at,position) VALUES(?,?,?,?,?,?,?)
                ON CONFLICT(user_id,book_id,page) DO UPDATE SET note=excluded.note,position=excluded.position''',
                (bookmark_id,user_id,book_id,page,note,time.time(),0))
            bookmark = next(item for item in self._bookmarks(connection,book_id) if item['id']==bookmark_id)
        return {'bookmark':bookmark}, 200 if existing else 201

    def delete_bookmark(self, bookmark_id):
        with closing(self.connect()) as connection, connection:
            user_id = self._actor(connection)['id']
            row = connection.execute('SELECT book_id FROM bookmarks WHERE id=? AND user_id=?', (bookmark_id,user_id)).fetchone()
            if row is None or self._select(connection,row['book_id']) is None:
                raise ReaderError('书签不存在。',404)
            connection.execute('DELETE FROM bookmarks WHERE id=? AND user_id=?',(bookmark_id,user_id))
        return {'ok':True}

    @staticmethod
    def _reading_position(body):
        position = body.get('position', 0)
        if type(position) not in (int, float) or not 0 <= position <= 1:
            raise ReaderError('章节内的位置需要在 0～1 之间。')
        return float(position)

    def set_progress(self, book_id, body):
        page, completed = body.get('page'), body.get('completed')
        position = self._reading_position(body)
        if type(page) is not int or type(completed) is not bool:
            raise ReaderError('阅读进度需要整数页码和完成状态。')
        with closing(self.connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            book = self._select(connection,book_id)
            if book is None:
                raise ReaderError('作品不存在。',404)
            if not 0 <= page < book['page_count']:
                raise ReaderError('页码超出作品范围。')
            updated_at = time.time()
            position = 0
            connection.execute('''INSERT INTO progress(user_id,book_id,page,completed,updated_at,position) VALUES(?,?,?,?,?,?)
                ON CONFLICT(user_id,book_id) DO UPDATE SET page=excluded.page,
                completed=excluded.completed,updated_at=excluded.updated_at,position=excluded.position''',
                (self._actor(connection)['id'],book_id,page,int(completed),updated_at,position))
        return {'progress':{'page':page,'completed':completed,'updated_at':updated_at,
                            }}

    def set_favorite(self, book_id, body):
        favorite = body.get('favorite')
        if type(favorite) is not bool:
            raise ReaderError('收藏状态需要 true 或 false。')
        with closing(self.connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            if self._select(connection,book_id) is None:
                raise ReaderError('作品不存在。',404)
            connection.execute('''INSERT INTO favorites(user_id,book_id,favorite) VALUES(?,?,?)
                ON CONFLICT(user_id,book_id) DO UPDATE SET favorite=excluded.favorite''',
                (self._actor(connection)['id'],book_id,int(favorite)))
        return {'favorite':favorite}

    def image(self, book_id, index, management=False, width=None):
        """Byte interface for consumers such as authenticated share encryption."""
        with self.open_image(book_id, index, management=management, width=width) as (source, length, mime, etag):
            data = source.read(length)
            if (len(data) != length or (not isinstance(source, BytesIO) and not getattr(source, 'immutable_snapshot', False)
                    and '"' + hashlib.sha256(data).hexdigest() + '"' != etag)):
                raise ReaderError("源图片在读取期间发生变化，请重新扫描后重试。", 422)
            return data, mime, etag

    def _prepare_image_stream(self, source, size, mime, *, output=None):
        if size <= 0:
            raise ReaderError("图片文件为空，请检查文件。", 422)
        digest = hashlib.sha256()
        remaining = size
        while remaining:
            if self.stop_event.is_set():
                raise ReaderError("阅读器正在停止，请稍后重试。", 503)
            chunk = source.read(min(IMAGE_CHUNK_BYTES, remaining))
            if not chunk:
                raise ReaderError("源图片在读取期间发生变化，请重新扫描后重试。", 422)
            remaining -= len(chunk)
            digest.update(chunk)
            if output is not None:
                output.write(chunk)
        if source.read(1):
            raise ReaderError("源图片在读取期间发生变化，请重新扫描后重试。", 422)
        result = source if output is None else output
        if output is not None:
            output.flush()
        result.seek(0)
        return result, size, mime, '"' + digest.hexdigest() + '"'

    @contextmanager
    def open_image(self, book_id, index, management=False, width=None):
        """Keep safe source handles alive while a page is sent in bounded chunks."""
        book = self.book(book_id, internal=True, management=management)
        if index is None:
            index = min(max(book["cover_page"], 0), max(0, book["page_count"] - 1))
        if index < 0 or index >= book["page_count"]:
            raise ReaderError("图片页码不存在。", 404)
        if book["format"] == "pdf":
            book["pdf_source_version"] = book["signature"]
            data, mime, etag = self.pdf.image(book, index, 1600 if width is None else width)
            with BytesIO(data) as source:
                yield source, len(data), mime, etag
            return
        if book["format"] == "epub":
            data, mime, etag = self.epub.image(book, index)
            with BytesIO(data) as source:
                yield source, len(data), mime, etag
            return
        page = json.loads(book["pages"])[index]
        if book["format"] == "webdav":
            mime = IMAGE_TYPES.get(PurePosixPath(page).suffix.lower())
            if not mime:
                raise ReaderError("网盘图片类型不受支持。", 422)
            content = self.webdav.read(book["source_root"], page)
            with BytesIO(content) as source:
                try:
                    with Image.open(source) as image:
                        if image.format not in ("JPEG", "PNG", "WEBP", "GIF", "AVIF"):
                            raise ValueError
                        mime = Image.MIME.get(image.format, mime)
                except (OSError, ValueError, Image.DecompressionBombError):
                    raise ReaderError("网盘没有返回有效图片，请检查 WebDAV 代理设置。", 422) from None
                source.seek(0)
                yield self._prepare_image_stream(source, len(content), mime)
            return
        if not management:
            try:
                optimized = self.transcoding.optimized_image(book, page)
            except (OSError, KeyError, zipfile.BadZipFile, RuntimeError, EOFError, NotImplementedError) as error:
                raise ReaderError("无法读取这一页的来源或优化图片，请管理员重新扫描和处理。", 422) from error
            if optimized is not None:
                data, mime, etag = optimized
                with BytesIO(data) as source:
                    yield source, len(data), mime, etag
                return
        mime = IMAGE_TYPES.get(PurePosixPath(page).suffix.lower(), "application/octet-stream")
        try:
            root = self._directory_path(book["source_root"])
            if book["format"] == "folder":
                with self._open_media_file(root, page) as handle:
                    before = os.fstat(handle.fileno())
                    identity = source_identity(handle, before)
                    stamp = file_identity(before)
                    key = ('folder', str(root), page, identity) if identity is not None else None
                    def verify():
                        after = os.fstat(handle.fileno())
                        if file_identity(after) != stamp or identity is not None and source_identity(handle, after) != identity:
                            raise ReaderError("源图片在读取期间发生变化，请重新扫描后重试。", 422)
                    def build(output):
                        prepared = self._prepare_image_stream(handle, before.st_size, mime, output=output)
                        verify()
                        return prepared[2], prepared[3]
                    with self.source_pages.open(key, before.st_size, build) as cached:
                        if cached is None:
                            handle.seek(0)
                            result = self._prepare_image_stream(handle, before.st_size, mime)
                        else:
                            result = cached
                        verify()
                        yield result
            else:
                with self._open_media_file(root, book["path"]) as handle:
                    before = os.fstat(handle.fileno())
                    identity = source_identity(handle, before)
                    stamp = file_identity(before)
                    def verify():
                        after = os.fstat(handle.fileno())
                        if file_identity(after) != stamp or identity is not None and source_identity(handle, after) != identity:
                            raise ReaderError("源图片在读取期间发生变化，请重新扫描后重试。", 422)
                    if book["format"] == "rar":
                        key = ('rar', str(root), book['path'], identity, page) if identity is not None else None
                        with open_rar(handle, cancelled=self.stop_event.is_set) as archive:
                            entry = next((entry for entry in rar_images(archive) if entry.name == page), None)
                            if entry is None:
                                raise RarError("RAR 中的图片已移动或删除，请重新扫描。")
                            def build(output):
                                prepared = self._prepare_image_stream(archive, entry.size, mime, output=output)
                                verify()
                                return prepared[2], prepared[3]
                            with self.source_pages.open(key, entry.size, build) as cached:
                                verify()
                                if cached is not None:
                                    yield cached
                                else:
                                    with TemporaryFile(dir=self.data) as output:
                                        result = self._prepare_image_stream(archive, entry.size, mime, output=output)
                                        verify()
                                        yield result
                        return
                    check_zip_directory(handle)
                    with zipfile.ZipFile(handle) as archive:
                        if len(archive.infolist()) > MAX_ZIP_ENTRIES:
                            raise ReaderError("压缩包中的文件过多，请重新整理写真。", 422)
                        info = archive.getinfo(page)
                        validate_archive_image(info)
                        key = ('archive', str(root), book['path'], identity, page,
                               info.CRC, info.file_size, info.compress_size, info.header_offset,
                               info.compress_type, info.flag_bits) if identity is not None else None
                        def build(output):
                            with archive.open(info) as source:
                                prepared = self._prepare_image_stream(source, info.file_size, mime, output=output)
                            verify()
                            return prepared[2], prepared[3]
                        with self.source_pages.open(key, info.file_size, build) as cached:
                            verify()
                            if cached is not None:
                                yield cached
                            else:
                                with archive.open(info) as source:
                                    result = self._prepare_image_stream(source, info.file_size, mime)
                                    verify()
                                    yield result
        except RarError as error:
            raise ReaderError(str(error), 422) from error
        except (OSError, KeyError, zipfile.BadZipFile, RuntimeError, EOFError, NotImplementedError) as error:
            raise ReaderError("无法读取这一页，文件可能已移动或损坏，请重新扫描。", 422) from error

    def cover(self, book_id, *, remote_cancelled=None):
        with self.cover_lock:
            book = self.book(book_id, internal=True)
            remote = book["format"] == "webdav"
            if not remote:
                self._directory_path(book["source_root"])
            if book["cover_source"] == "upload":
                name = book["cover_file"]
                if not re.fullmatch(re.escape(book_id) + r"-upload-[a-f0-9]{24}\.jpg", name):
                    raise ReaderError("上传的封面文件无效，请重新上传。", 422)
                try:
                    data = (self.covers / name).read_bytes()
                except OSError as error:
                    raise ReaderError("上传的封面不存在，请重新上传或选择作品内页。", 422) from error
            else:
                page_index = min(max(book["cover_page"], 0), max(0, book["page_count"] - 1))
                page = json.loads(book["pages"])[page_index]
                stamp = "webdav"
                if not remote:
                    relative = page if book["format"] == "folder" else book["path"]
                    try:
                        with self._open_media_file(book["source_root"], relative) as handle:
                            info = os.fstat(handle.fileno())
                            stamp = f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"
                    except OSError as error:
                        raise ReaderError("无法读取封面来源，请重新扫描写真库。", 422) from error
                version = hashlib.sha256((self._cover_version(book) + stamp).encode()).hexdigest()[:24]
                name = book_id + "-page-" + version + ".jpg"
                candidate = self.covers / name
                try:
                    data = candidate.read_bytes()
                except FileNotFoundError:
                    data = None
                    if remote:
                        # Preserve an existing on-disk thumbnail when upgrading
                        # from the previous whole-book cache key.
                        legacy = self._cover_version({**book, "cover_signature": book["signature"]})
                        old_version = hashlib.sha256((legacy + stamp).encode()).hexdigest()[:24]
                        old_path = self.covers / (book_id + "-page-" + old_version + ".jpg")
                        if old_path != candidate and old_path.is_file():
                            os.replace(old_path, candidate)
                            data = candidate.read_bytes()
                        remote_lock = self.remote_cover_locks.setdefault(name, threading.Lock())
                    else:
                        with self.open_image(book_id, page_index, width=600) as (source, _length, _mime, _etag):
                            data = self._thumbnail(source, allow_bmp=book["format"] == "epub")
                        self._write_cover(name, data)
                        self._prune_covers(book_id, {name})
        if data is None:
            # A tile, a montage and a background job may all need the same
            # image. Serialize this one file only, never network I/O globally.
            with remote_lock:
                with self.cover_lock:
                    current = self.book(book_id, internal=True)
                    if self._cover_version(current) != self._cover_version(book):
                        raise ReaderError("封面已更改，请重新加载。", 409)
                    try:
                        data = candidate.read_bytes()
                    except FileNotFoundError:
                        pass
                if data is None:
                    if remote_cancelled and remote_cancelled():
                        raise ReaderError("封面生成已取消。", 409)
                    with self.open_image(book_id, page_index) as (source, _length, _mime, _etag):
                        data = self._thumbnail(source)
                    with self.cover_lock:
                        current = self.book(book_id, internal=True)
                        if self._cover_version(current) != self._cover_version(book):
                            raise ReaderError("封面已更改，请重新加载。", 409)
                        if not remote_cancelled or not remote_cancelled():
                            self._write_cover(name, data)
                            self._prune_covers(book_id, {name})
        etag = '"' + hashlib.sha256(data).hexdigest() + '"'
        return data, "image/jpeg", etag


def _private_address(value):
    """Only addresses usable by another device on a private network."""
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return False
    if address.version == 4:
        return any(address in network for network in (
            ipaddress.ip_network("10.0.0.0/8"), ipaddress.ip_network("172.16.0.0/12"),
            ipaddress.ip_network("192.168.0.0/16")))
    return address in ipaddress.ip_network("fc00::/7")


def _windows_default_ipv4():
    """Read the default-route interface using IP Helper, without opening sockets."""
    import ctypes

    helper = ctypes.WinDLL("iphlpapi")

    def table(name):
        size = ctypes.c_ulong(0)
        function = getattr(helper, name)
        function.argtypes = (ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong), ctypes.c_int)
        function.restype = ctypes.c_ulong
        if function(None, ctypes.byref(size), 0) != 122:  # ERROR_INSUFFICIENT_BUFFER
            return b""
        buffer = ctypes.create_string_buffer(size.value)
        if function(buffer, ctypes.byref(size), 0):
            return b""
        return buffer.raw[:size.value]

    routes, addresses = table("GetIpForwardTable"), table("GetIpAddrTable")
    if len(routes) < 4 or len(addresses) < 4:
        return []
    # MIB_IPFORWARDROW contains fourteen DWORDs; MIB_IPADDRROW has five
    # DWORDs and two WORDs. Both tables start with a DWORD row count.
    route_rows = [struct.unpack_from("=14I", routes, offset)
                  for offset in range(4, min(len(routes), 4 + struct.unpack_from("=I", routes)[0] * 56), 56)
                  if offset + 56 <= len(routes)]
    address_rows = [struct.unpack_from("=5I2H", addresses, offset)
                    for offset in range(4, min(len(addresses), 4 + struct.unpack_from("=I", addresses)[0] * 24), 24)
                    if offset + 24 <= len(addresses)]
    default_routes = sorted((row for row in route_rows if row[0] == row[1] == 0 and row[5] == 4),
                            key=lambda row: row[9])
    result = []
    for route in default_routes:
        for row in address_rows:
            value = socket.inet_ntoa(struct.pack("=I", row[0]))
            if row[1] == route[4] and _private_address(value) and value not in result:
                result.append(value)
    return result


def _linux_default_ipv4():
    import fcntl

    routes = []
    for line in Path("/proc/net/route").read_text(encoding="ascii").splitlines()[1:]:
        fields = line.split()
        if len(fields) >= 8 and fields[1] == fields[7] == "00000000" and int(fields[3], 16) & 3 == 3:
            routes.append((int(fields[6]), fields[0]))
    result = []
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as descriptor:
        for _, interface in sorted(routes):
            try:
                raw = fcntl.ioctl(descriptor.fileno(), 0x8915, struct.pack("256s", interface.encode()[:15]))
                value = socket.inet_ntoa(raw[20:24])
                if _private_address(value) and value not in result:
                    result.append(value)
            except OSError:
                continue
    return result


def _macos_default_ipv4():
    """Read the default-route IPv4 interface without contacting the network."""
    import subprocess
    environment = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C"}
    try:
        route = subprocess.run(["/sbin/route", "-n", "get", "default"],
                               capture_output=True, text=True, timeout=2,
                               check=False, env=environment)
        if route.returncode or len(route.stdout) > 16384:
            return []
        interfaces = re.findall(r"^\s*interface:\s*(\S+)\s*$", route.stdout, re.MULTILINE)
        if len(interfaces) != 1 or not re.fullmatch(r"[A-Za-z][A-Za-z0-9]{0,15}", interfaces[0]):
            return []
        address = subprocess.run(["/usr/sbin/ipconfig", "getifaddr", interfaces[0]],
                                 capture_output=True, text=True, timeout=2,
                                 check=False, env=environment)
        value = address.stdout.strip()
        if address.returncode or len(value) > 64:
            return []
        try:
            ipaddress.IPv4Address(value)
        except ipaddress.AddressValueError:
            return []
        return [value] if _private_address(value) else []
    except (OSError, subprocess.TimeoutExpired):
        return []


def _lan_ipv4_addresses():
    try:
        if sys.platform == "darwin":
            return _macos_default_ipv4()
        return _windows_default_ipv4() if os.name == "nt" else _linux_default_ipv4()
    except (OSError, ValueError, ImportError, AttributeError):
        return []


def _container_runtime():
    return Path("/.dockerenv").exists() or Path("/run/.containerenv").exists()


def access_urls(host, secure, server_address):
    """Prefer the browser's address: it preserves Docker mappings and proxy TLS."""
    empty = {"lan_url": None, "lan_urls": []}
    if not host or any(character.isspace() for character in host) or any(character in host for character in "/\\?#@"):
        return empty
    try:
        parsed = urlsplit("//" + host)
        hostname = parsed.hostname
        port = parsed.port
        if not hostname or port == 0:
            return empty
    except ValueError:
        return empty
    try:
        address = ipaddress.ip_address(hostname)
    except ValueError:
        # A DNS name can be a NAS hostname or the name of its reverse proxy.
        if len(hostname) > 253 or not all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label)
                                          for label in hostname.rstrip(".").split(".")):
            return empty
        address = None
    scheme = "https" if secure else "http"
    local = (address is not None and (address.is_loopback or address.is_unspecified)
             or hostname.casefold().rstrip(".") == "localhost"
             or hostname.casefold().rstrip(".").endswith(".localhost"))
    if not local:
        if address is not None and not _private_address(hostname):
            return empty
        url = f"{scheme}://{host}"
        return {"lan_url": url, "lan_urls": [url]}
    # A loopback-only listener is not reachable from other devices. Container
    # loopback provides no reliable information about the NAS's published port.
    binding = server_address[0]
    if ipaddress.ip_address(binding).is_loopback or _container_runtime():
        return empty
    addresses = [binding] if _private_address(binding) else _lan_ipv4_addresses()
    port = port or (443 if secure else server_address[1])
    suffix = "" if port == (443 if secure else 80) else f":{port}"
    urls = [f"{scheme}://{'[' + value + ']' if ':' in value else value}{suffix}"
            for value in addresses if _private_address(value)]
    return {"lan_url": urls[0] if urls else None, "lan_urls": urls}


class ReaderServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def server_bind(self):
        # HTTPServer's reverse DNS lookup can block startup on offline networks.
        # The reader only needs the bound address and actual port, not a FQDN.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]

    def __init__(self, address, library, *, share_port=8081, https_port=8443, runtime=None):
        self.library = library
        self.network_owner = self
        self.share_only = False
        self.runtime = runtime or ("docker" if _container_runtime() else "desktop" if getattr(sys, "frozen", False) else "source")
        if self.runtime not in {"docker", "desktop", "source"}:
            raise ValueError("网络运行环境无效。")
        self.share_port = 8081 if self.runtime == "docker" else share_port
        if type(self.share_port) is not int or not 1 <= self.share_port <= 65535:
            raise ValueError("分享端口需要在 1～65535 之间。")
        self.https_port = 8443 if self.runtime == "docker" else https_port
        if type(self.https_port) is not int or not 1 <= self.https_port <= 65535:
            raise ValueError("HTTPS 端口需要在 1～65535 之间。")
        self.ssl_context = None
        self.https_server = None
        self.https_thread = None
        self.https_error = ""
        self.share_server = None
        self.share_thread = None
        self.share_error = ""
        self.network_closing = False
        self.image_search_slots = threading.BoundedSemaphore(2)
        self.image_search_rate_lock = threading.Lock()
        self.image_search_attempts = {}
        self.static = Path(__file__).resolve().parent / "static"
        repository, configuration_error = release_configuration()
        self.updates = UpdateChecker(VERSION, repository, configuration_error)
        super().__init__(address, ReaderHandler)
        if self.library is not None:
            value = self.library.network.current()
            context = None
            try:
                if value["connection_mode"] == "https":
                    context = self._certificate_context(value)
                    self.https_server, self.https_thread = self._new_listener(self.https_port, context=context)
            except (ValueError, OSError) as error:
                self.https_error = (str(error) if isinstance(error, HTTPSSettingsError)
                                    else "HTTPS 端口不可用，请检查端口占用和启动配置。")
            if value["share_port_enabled"]:
                if value["connection_mode"] == "https" and (context is None or self.https_error):
                    self.share_error = "HTTPS 配置不可用，独立分享未启动；请通过 HTTP 管理入口修正设置。"
                else:
                    try:
                        self._start_share_listener(context)
                    except OSError:
                        self.share_error = "独立分享端口不可用，请检查端口占用和启动配置。"
            if self.https_error:
                LOG.error(self.https_error)
            if self.share_error:
                LOG.error(self.share_error)

    def get_request(self):
        connection, address = TCPServer.get_request(self)
        context = self.ssl_context
        if context is not None:
            try:
                connection.settimeout(20)
                # Handshake in the bounded request thread, not the accept loop.
                connection = context.wrap_socket(connection, server_side=True, do_handshake_on_connect=False)
            except BaseException:
                connection.close()
                raise
        return connection, address

    def _certificate_context(self, value):
        if self.https_port == self.server_port or (value["share_port_enabled"] and self.https_port == self.share_port):
            raise HTTPSSettingsError("HTTPS 端口不能与 HTTP 或独立分享端口相同。")
        return load_context(value["certificate_path"], self.library.network.certificate_password(value))

    def _new_listener(self, port, *, context=None, share_only=False):
        if port == self.server_port:
            raise OSError("listener ports overlap")
        listener = ThreadingHTTPServer.__new__(ReaderServer)
        listener.library = self.library
        listener.network_owner = self
        listener.share_only = share_only
        listener.ssl_context = context
        listener.static = self.static
        listener.updates = self.updates
        listener.image_search_slots = self.image_search_slots
        listener.image_search_rate_lock = self.image_search_rate_lock
        listener.image_search_attempts = self.image_search_attempts
        ThreadingHTTPServer.__init__(listener, (self.server_address[0], port), ReaderHandler)
        thread = threading.Thread(target=listener.serve_forever, kwargs={"poll_interval": .1},
                                  name="share-https" if share_only and context else "share-http" if share_only else "reader-https", daemon=True)
        try:
            thread.start()
        except BaseException:
            ThreadingHTTPServer.server_close(listener)
            raise
        return listener, thread

    def _start_share_listener(self, context=None):
        if self.share_port == self.server_address[1]:
            raise OSError("独立分享端口不能与阅读器端口相同。")
        self.share_server, self.share_thread = self._new_listener(self.share_port, context=context, share_only=True)
        self.share_error = ""

    def _stop_share_listener(self):
        listener, thread = self.share_server, self.share_thread
        self.share_server = self.share_thread = None
        if listener is not None:
            ThreadingHTTPServer.shutdown(listener)
            ThreadingHTTPServer.server_close(listener)
        if thread is not None:
            thread.join(timeout=5)

    def _stop_https_listener(self):
        listener, thread = self.https_server, self.https_thread
        self.https_server = self.https_thread = None
        if listener is not None:
            ThreadingHTTPServer.shutdown(listener)
            ThreadingHTTPServer.server_close(listener)
        if thread is not None:
            thread.join(timeout=5)

    def network_snapshot(self):
        if self.network_owner is not self:
            return self.network_owner.network_snapshot()
        with self.library.network.lock:
            value = self.library.network.current()
            return {key: item for key, item in value.items() if key not in {"entry_epoch", "certificate_password_ciphertext"}} | {
                "security_entry_path": "/" + value["security_entry_code"] if value["security_entry_enabled"] else "/",
                "share_port": self.share_port, "share_listening": bool(self.share_server and self.share_thread and self.share_thread.is_alive()),
                "share_error": self.share_error, "runtime": self.runtime,
                "certificate_password_set": bool(value["certificate_password_ciphertext"]),
                "https_port": self.https_port, "https_listening": bool(self.https_server and self.https_thread and self.https_thread.is_alive()),
                "https_error": self.https_error, "share_scheme": "https" if value["connection_mode"] == "https" else "http"}

    def configure_network(self, body):
        if self.network_owner is not self:
            return self.network_owner.configure_network(body)
        with self.library.network.lock:
            if self.network_closing:
                raise ReaderError("阅读器正在停止。", 503)
            old = self.library.network.current()
            upload_requested = isinstance(body, dict) and "certificate_upload" in body
            upload = body.get("certificate_upload") if upload_requested else None
            try:
                if upload_requested:
                    if "certificate_path" in body:
                        raise HTTPSSettingsError("上传证书时请勿同时填写服务器证书路径。")
                    settings = {key: item for key, item in body.items() if key != "certificate_upload"}
                    value = self.library.network.prepare(settings) if settings else old.copy()
                    if value["connection_mode"] != "https":
                        raise HTTPSSettingsError("请先启用 HTTPS，再上传证书。")
                else:
                    value = self.library.network.prepare(body)
            except ValueError as error:
                raise ReaderError(str(error)) from error
            context = None
            staged = None
            started_share = started_https = False
            try:
                if upload_requested:
                    staged = self.library.network.certificates.stage(upload)
                    value["certificate_path"] = str(staged)
                elif old["certificate_path"] != value["certificate_path"]:
                    self.library.network.certificates.validate_reference(value["certificate_path"])
                if value["connection_mode"] == "https":
                    context = self._certificate_context(value)
                    if self.https_server is None:
                        self.https_server, self.https_thread = self._new_listener(self.https_port, context=context)
                        started_https = True
                if value["share_port_enabled"] and self.share_server is None:
                    self._start_share_listener(context)
                    started_share = True
                self.library.network.persist(value)
            except (ValueError, OSError) as error:
                if started_share:
                    self._stop_share_listener()
                if started_https:
                    self._stop_https_listener()
                if staged is not None:
                    self._discard_certificate(staged, required=True)
                message = str(error) if isinstance(error, HTTPSSettingsError) else "网络端口不可用，设置未保存。请检查端口占用和启动配置。"
                raise ReaderError(message, 400 if isinstance(error, HTTPSSettingsError) else 409) from error
            except BaseException:
                if started_share:
                    self._stop_share_listener()
                if started_https:
                    self._stop_https_listener()
                if staged is not None:
                    self._discard_certificate(staged, required=True)
                raise
            # Accepted connections still run the current gate. TLS mode refuses
            # any plaintext sharing request accepted immediately before this swap.
            if self.https_server is not None and context is not None:
                self.https_server.ssl_context = context
            if self.share_server is not None:
                self.share_server.ssl_context = context
            self.https_error = ""
            if not value["share_port_enabled"]:
                self._stop_share_listener()
                self.share_error = ""
            else:
                self.share_error = ""
            if value["connection_mode"] != "https":
                self._stop_https_listener()
            if old["certificate_path"] and old["certificate_path"] != value["certificate_path"]:
                self._discard_certificate(old["certificate_path"])
            return self.network_snapshot()

    def _discard_certificate(self, path, *, required=False):
        # Filesystem cleanup must not turn an already committed, live TLS
        # configuration into an apparent failed save or mask its real error.
        try:
            removed = self.library.network.certificates.discard(path)
        except Exception:
            removed = False
        if required and not removed:
            LOG.warning("无法清理未使用的 HTTPS 上传证书，请检查资料目录权限。")

    def shutdown(self):
        if self.network_owner is self and self.library is not None:
            with self.library.network.lock:
                self.network_closing = True
                self._stop_share_listener()
                self._stop_https_listener()
        return ThreadingHTTPServer.shutdown(self)

    def server_close(self):
        if self.network_owner is self and self.library is not None:
            with self.library.network.lock:
                self.network_closing = True
                self._stop_share_listener()
                self._stop_https_listener()
        return ThreadingHTTPServer.server_close(self)


class ReaderHandler(BaseHTTPRequestHandler):
    server_version = "Gravelle/" + VERSION
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def setup(self):
        super().setup()
        self.connection.settimeout(20)

    def log_request(self, code="-", size="-"):
        if code == 200 and self.path in {"/api/image-search/activity", "/api/scan/events"}:
            return
        super().log_request(code, size)

    def log_message(self, format_string, *args):
        message = re.sub(r"(/(?:api/)?share/)[A-Za-z0-9_-]{43}", r"\1[redacted]", format_string % args)
        current = self.library.network.current()
        if getattr(self, "_network_sensitive", False) or current["security_entry_enabled"] or current["security_entry_code"]:
            # Redact the whole request target, including rejected entry guesses.
            message = re.sub(r'("[A-Z]+ )[^ ]+( HTTP/[^" ]+")', r'\1[protected]\2', message)
        LOG.info("%s %s", self.client_address[0], message.translate(
            {code: "?" for code in range(32)}))

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        if urlsplit(self.path).path.startswith(("/share/", "/api/share/")):
            self.send_header("X-Robots-Tag", "noindex, nofollow, noarchive")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        super().end_headers()

    @property
    def library(self):
        return self.server.library

    def respond(self, payload, status=200, headers=None):
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def respond_scan_events(self):
        with self.library.scan_events() as pending:
            self.close_connection = True
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store, no-transform")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(b"retry: 5000\n: connected\n\n")
            self.wfile.flush()
            condition = self.library.scan_event_condition
            heartbeat_at = time.monotonic() + 15
            while not self.library.stop_event.is_set():
                with condition:
                    condition.wait_for(lambda: pending or self.library.stop_event.is_set(),
                                       max(0, heartbeat_at - time.monotonic()))
                    library_ids = pending.copy()
                    pending.clear()
                if self.library.stop_event.is_set():
                    break
                if library_ids:
                    try:
                        self.network_gate()
                        self.require_auth()
                        if self.library.has_visible_scan_event(library_ids):
                            self.wfile.write(b"event: scan-complete\ndata: {}\n\n")
                            self.wfile.flush()
                            heartbeat_at = time.monotonic() + 15
                    except (ReaderError, sqlite3.Error):
                        break
                if time.monotonic() >= heartbeat_at:
                    self.wfile.write(b": keep-alive\n\n")
                    self.wfile.flush()
                    heartbeat_at = time.monotonic() + 15

    def session_token(self):
        try:
            cookies = SimpleCookie()
            cookies.load(self.headers.get("Cookie", ""))
            cookie = cookies.get(COOKIE_NAME)
            return cookie.value if cookie else None
        except Exception:
            return None

    def secure_connection(self):
        # Direct TLS needs no proxy header. Preserve the existing proxy mode.
        return (isinstance(self.connection, ssl.SSLSocket)
                or self.headers.get("X-Forwarded-Proto", "").lower() == "https")

    def share_session_token(self):
        try:
            cookies = SimpleCookie()
            cookies.load(self.headers.get("Cookie", ""))
            value = cookies.get("gravelle_share")
            return value.value if value else ""
        except Exception:
            return ""

    def share_cookie_header(self, token, session, expires_at):
        cookie = SimpleCookie()
        cookie["gravelle_share"] = session
        cookie["gravelle_share"]["path"] = "/api/share/" + token
        cookie["gravelle_share"]["httponly"] = True
        cookie["gravelle_share"]["samesite"] = "Strict"
        cookie["gravelle_share"]["max-age"] = max(0, int(expires_at - time.time()))
        if not session:
            cookie["gravelle_share"]["expires"] = "Thu, 01 Jan 1970 00:00:00 GMT"
        if self.secure_connection():
            cookie["gravelle_share"]["secure"] = True
        return cookie.output(header="").strip()

    def authenticated(self):
        return self.library.valid_session(self.session_token())

    def require_auth(self):
        session = self.library.session(self.session_token())
        if not session["authenticated"] or session["user"] is None:
            raise ReaderError("请先登录个人账户。", 401)
        self.library.request_context.user_id = session["user"]["id"]

    def read_body(self, maximum=MAX_BODY_BYTES):
        if self.headers.get_content_type() != "application/json":
            raise ReaderError("请求需要使用 application/json。", 415)
        if self.headers.get("Transfer-Encoding"):
            raise ReaderError("不支持分块请求。")
        try:
            length = int(self.headers.get("Content-Length", "-1"))
        except ValueError as error:
            raise ReaderError("请求长度无效。") from error
        if length < 0:
            raise ReaderError("请求缺少 Content-Length。", 411)
        if length > maximum:
            raise ReaderError("请求内容过大。", 413)
        try:
            data = self.rfile.read(length)
            if len(data) != length:
                raise ValueError("incomplete body")
            payload = json.loads(data.decode("utf-8"))
        except (ValueError, UnicodeError) as error:
            raise ReaderError("请求中的 JSON 无效。") from error
        if not isinstance(payload, dict):
            raise ReaderError("请求内容需要是 JSON 对象。")
        return payload

    @contextmanager
    def image_search_upload(self):
        """Bound binary uploads separately from small JSON control requests."""
        if self.headers.get_content_type() not in ("image/jpeg", "image/png", "image/webp"):
            raise ReaderError("请选择 JPG、PNG 或 WebP 图片。", 415)
        if self.headers.get("Transfer-Encoding") or self.headers.get("Content-Encoding"):
            raise ReaderError("图片搜索不支持分块或压缩请求。")
        lengths = self.headers.get_all("Content-Length", [])
        if not lengths:
            raise ReaderError("请求缺少 Content-Length。", 411)
        if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,10}", lengths[0]):
            raise ReaderError("请求长度无效。")
        length = int(lengths[0])
        if not length:
            raise ReaderError("请选择一张图片。")
        if length > MAX_QUERY_BYTES:
            raise ReaderError("搜索图片不能超过 64 MiB。", 413)
        if not self.library.image_search.enabled():
            raise ReaderError("图片搜索尚未启用，请联系管理员。", 409)
        if not self.server.image_search_slots.acquire(blocking=False):
            raise ReaderError("图片搜索正在处理其他请求，请稍后重试。", 429)
        try:
            actor = self.library._actor()
            now = time.monotonic()
            key = (actor["id"], self.client_address[0])
            with self.server.image_search_rate_lock:
                attempts = self.server.image_search_attempts
                for other in list(attempts):
                    if not attempts[other] or now - attempts[other][-1] >= 60:
                        attempts.pop(other, None)
                history = attempts.setdefault(key, deque(maxlen=10))
                while history and now - history[0] >= 60:
                    history.popleft()
                if len(history) >= 10:
                    raise ReaderError("图片搜索请求过于频繁，请一分钟后重试。", 429)
                history.append(now)
            yield length
        finally:
            self.server.image_search_slots.release()

    def query_image(self, library_ids=None):
        with self.image_search_upload() as length:
            data = self.rfile.read(length)
            if len(data) != length:
                raise ReaderError("图片上传不完整，请重新选择。")
            user_id = self.library._actor()["id"]
            result = self.library.image_search.query(data, user_id, library_ids=library_ids)
            # A query can outlive logout, revocation or a hidden-library change.
            # Revalidate the session and visible catalogue before returning it.
            with self.library.auth_lock, closing(self.library.connect()) as connection:
                self.require_auth()
                access, parameters = self.library.image_search.query_access(connection, library_ids)
                if not self.library.image_search.enabled():
                    raise ReaderError("图片搜索已关闭。", 409)
                matches = []
                for item in result.get("results", [])[:30]:
                    book_id = item["book_id"]
                    allowed = connection.execute(
                        f"SELECT 1 FROM books b WHERE b.id=? AND {access}",
                        [book_id, *parameters]).fetchone()
                    if not allowed:
                        continue
                    try:
                        book = self.library.book(book_id)
                    except ReaderError as error:
                        if error.status == 404:
                            continue
                        raise
                    if not 0 <= item["page"] < book["page_count"]:
                        continue
                    book = {key: value for key, value in book.items() if key not in ("path", "source_root")}
                    matches.append({"book": book, "page": item["page"], "match": item["match"],
                                    **({"distance": item["distance"]} if "distance" in item else {})})
                self.respond({"results": matches, "total": len(matches),
                              "indexing": bool(result.get("indexing"))})

    def check_origin(self):
        origin = self.headers.get("Origin")
        if origin is None:
            return
        try:
            parsed = urlsplit(origin)
            host = self.headers.get("Host", "")
            valid = parsed.scheme in ("http", "https") and parsed.netloc.casefold() == host.casefold()
            valid = valid and not parsed.path and not parsed.query and not parsed.fragment and not parsed.username
        except ValueError:
            valid = False
        if not valid:
            raise ReaderError("请求来源不匹配，请从阅读器页面重试。", 403)

    def cookie_header(self, value, clear=False):
        cookie = SimpleCookie()
        cookie[COOKIE_NAME] = value
        cookie[COOKIE_NAME]["path"] = "/"
        cookie[COOKIE_NAME]["httponly"] = True
        cookie[COOKIE_NAME]["samesite"] = "Strict"
        cookie[COOKIE_NAME]["max-age"] = 0 if clear else SESSION_SECONDS
        if self.secure_connection():
            cookie[COOKIE_NAME]["secure"] = True
        return cookie.output(header="").strip()

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        self._handle(self.get_route)

    def do_POST(self):
        self._handle(self.post_route)

    def do_OPTIONS(self):
        self._handle(lambda: self.respond({"error": "不允许跨站请求。"}, 405, {"Allow": "GET, HEAD, POST"}))

    def send_error(self, code, message=None, explain=None):
        if getattr(self.server, "share_only", False):
            self.close_connection = True
            self.respond({"error": "页面不存在。"}, 404)
            return
        return super().send_error(code, message, explain)

    def entry_cookie_header(self, clear=False):
        cookie = SimpleCookie()
        cookie[ENTRY_COOKIE] = "" if clear else self.library.network.issue_cookie()
        cookie[ENTRY_COOKIE]["path"] = "/"
        cookie[ENTRY_COOKIE]["httponly"] = True
        cookie[ENTRY_COOKIE]["samesite"] = "Strict"
        cookie[ENTRY_COOKIE]["max-age"] = 0 if clear else ENTRY_SECONDS
        if self.secure_connection():
            cookie[ENTRY_COOKIE]["secure"] = True
        return cookie.output(header="").strip()

    def network_gate(self):
        """Exact listener allowlist runs before account or body processing."""
        request = urlsplit(self.path)
        path = request.path
        try:
            target = self.raw_requestline.split()[1].decode("ascii")
        except (IndexError, UnicodeError):
            raise ReaderError("页面不存在。", 404)
        canonical = (target == self.path and target.startswith("/") and "#" not in target
                     and not any(c in path for c in "%\\"))
        get = self.command in {"GET", "HEAD"}
        share_route = bool((get and (SHARE_PAGE.fullmatch(path) or SHARE_GET.fullmatch(path)))
                           or (self.command == "POST" and SHARE_POST.fullmatch(path)))
        resource = get and path in SHARE_STATIC and not request.query
        with self.library.network.lock:
            value = self.library.network.current()
            self._network_sensitive = (getattr(self, "_network_sensitive", False)
                                       or value["security_entry_enabled"] or bool(value["security_entry_code"]))
            if self.server.share_only:
                if not canonical or not value["share_port_enabled"] or not (share_route or resource):
                    raise ReaderError("页面不存在。", 404)
                if value["connection_mode"] == "https" and not isinstance(self.connection, ssl.SSLSocket):
                    raise ReaderError("页面不存在。", 404)
                return
            if value["share_port_enabled"] and path.startswith(("/share/", "/api/share/")):
                raise ReaderError("页面不存在。", 404)
            if share_route:
                if not canonical or value["share_port_enabled"]:
                    raise ReaderError("页面不存在。", 404)
                if value["connection_mode"] == "https" and not isinstance(self.connection, ssl.SSLSocket):
                    raise ReaderError("页面不存在。", 404)
                return
            if resource:
                if not canonical:
                    raise ReaderError("页面不存在。", 404)
                return
            if get and path == "/api/health" and canonical and not request.query:
                return
            if value["security_entry_enabled"]:
                if (get and canonical and not request.query
                        and hmac.compare_digest(path.encode(), ("/" + value["security_entry_code"]).encode())):
                    self._network_entry = True
                    self._network_cookie = self.entry_cookie_header()
                    return
                cookies = SimpleCookie()
                try:
                    cookies.load(self.headers.get("Cookie", ""))
                    cookie = cookies.get(ENTRY_COOKIE)
                    authorized = self.library.network.valid_cookie(cookie.value if cookie else "")
                except Exception:
                    authorized = False
                if not canonical or not authorized:
                    raise ReaderError("页面不存在。", 404)

    def _handle(self, callback):
        with self.library.request_condition:
            if self.library.request_stopping:
                self.close_connection = True
                self.respond({"error": "阅读器正在停止，请稍后重试。"}, 503)
                return
            self.library.active_requests += 1
        # A new HTTP request must never inherit the internal administrator
        # default, including a second request on a keep-alive connection.
        self.library.request_context.user_id = None
        self._network_entry = False
        self._network_cookie = None
        try:
            self.network_gate()
            callback()
        except ReaderError as error:
            if self.command == "POST":
                # An early rejection may leave unread bytes on this connection.
                self.close_connection = True
            error_path = urlsplit(self.path).path
            retry = (300 if error_path.startswith("/api/share/") else 60
                     if error_path.startswith("/api/image-search/") else self.library.login_retry(self.client_address[0]))
            headers = {"Retry-After": str(retry)} if error.status == 429 else None
            self.respond({"error": str(error)}, error.status, headers)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            self.close_connection = True
        except Exception:
            LOG.exception("Request failed")
            self.close_connection = True
            try:
                self.respond({"error": "服务器处理失败，请稍后重试。"}, 500)
            except (BrokenPipeError, ConnectionResetError):
                pass
        finally:
            if hasattr(self.library.request_context, "user_id"):
                del self.library.request_context.user_id
            with self.library.request_condition:
                self.library.active_requests -= 1
                self.library.request_condition.notify_all()

    def get_route(self):
        request = urlsplit(self.path)
        path = request.path
        if self._network_entry:
            path = "/"
        query = parse_qs(request.query, keep_blank_values=True)
        if path == "/api/health":
            network = self.server.network_owner.network_snapshot()
            self.respond({"status": "ok", "version": VERSION,
                          **{key: network[key] for key in ("connection_mode", "https_port", "https_listening")}})
            return
        if path == "/api/session":
            self.respond(self.library.session(self.session_token()))
            return
        if path.startswith("/api/share/"):
            match = re.fullmatch(r"/api/share/([A-Za-z0-9_-]{43})(?:/(manifest|pages/([0-9]{1,6})))?", path)
            if match is None:
                raise ReaderError("分享接口不存在。", 404)
            token, media, index = match.groups()
            if set(query) - ({"width"} if index is not None else set()) or any(len(values) != 1 for values in query.values()):
                raise ReaderError("分享参数无效。")
            session = self.share_session_token()
            if index is None:
                self.respond(self.library.sharing.manifest(token, session) if media == "manifest" else self.library.sharing.info(token, session))
                return
            width = query.get("width", ["1600"])[0]
            if width not in ("800", "1600", "2400"):
                raise ReaderError("分享图片尺寸无效。")
            response_started = False
            try:
                with self.library.sharing.image_response(token, session, int(index), width=int(width)) as response:
                    response.check()
                    # A share never serves plaintext or a conditional cached
                    # response. Its lease covers the entire network transfer.
                    self.send_response(200)
                    self.send_header("Content-Type", response.mime)
                    self.send_header("Content-Length", str(response.length))
                    self.send_header("Cache-Control", "private, no-store")
                    self.send_header("Pragma", "no-cache")
                    self.send_header("Vary", "Cookie")
                    response_started = True
                    self.end_headers()
                    if self.command != "HEAD":
                        remaining = response.length
                        while remaining:
                            response.check()
                            chunk = response.source.read(min(IMAGE_CHUNK_BYTES, remaining))
                            if not chunk:
                                raise ReaderError("分享图片读取中断，请重新打开分享。", 422)
                            self.wfile.write(chunk)
                            remaining -= len(chunk)
            except (OSError, ReaderError, EOFError, RuntimeError):
                if not response_started:
                    raise
                self.close_connection = True
            return
        if path.startswith("/api/"):
            self.require_auth()
            if path == "/api/scan/events":
                if request.query:
                    raise ReaderError("扫描通知不接受查询参数。")
                if self.command != "GET":
                    self.respond({"error": "请使用 GET 接收扫描通知。"}, 405, {"Allow": "GET"})
                    return
                if self.headers.get("Sec-Fetch-Site") in {"cross-site", "same-site"}:
                    raise ReaderError("不允许跨站接收扫描通知。", 403)
                self.respond_scan_events()
                return
            if path == "/api/catalog/status":
                if request.query:
                    raise ReaderError("目录状态不接受查询参数。")
                self.respond(self.library.catalog_status())
                return
            if path == "/api/network-settings":
                self.library.require_admin()
                if request.query:
                    raise ReaderError("网络设置不接受查询参数。")
                with self.library.network.lock:
                    self.network_gate()
                    result = self.server.network_owner.network_snapshot()
                self.respond(result)
                return
            if path == "/api/shares":
                if request.query:
                    raise ReaderError("分享管理不接受查询参数。")
                self.respond(self.library.sharing.listing())
                return
            if path == "/api/performance":
                self.library.require_admin()
                if request.query:
                    raise ReaderError("性能设置不接受查询参数。")
                self.respond(self.library.task_scheduler.snapshot())
                return
            if path == "/api/image-search/status":
                if request.query:
                    raise ReaderError("图片搜索不接受外部路径或查询参数。")
                self.respond(self.library.image_search.snapshot(include_search_libraries=True))
                return
            if path == "/api/image-search/activity":
                if request.query:
                    raise ReaderError("图片索引状态不接受查询参数。")
                self.respond(self.library.image_search.activity_status(include_runs=True))
                return
            search_preview = re.fullmatch(r"/api/image-search/thumbnail/([a-f0-9]{24})/([0-9]{1,6})", path)
            if search_preview:
                if request.query:
                    raise ReaderError("图片搜索预览不接受外部路径或查询参数。")
                self.respond_image(*self.library.image_search.thumbnail(search_preview[1], int(search_preview[2])))
                return
            if path in ("/api/transcoding", "/api/transcoding/summary"):
                self.library.require_admin()
                if request.query:
                    raise ReaderError("优化管理不接受外部路径或查询参数。")
                result = (self.library.transcoding.snapshot() if path == "/api/transcoding"
                          else self.library.transcoding.summary())
                self.respond(result)
                return
            if path == "/api/image-search/failures":
                self.library.require_admin()
                page, page_size = self.pagination_query(query, 20)
                self.respond(self.library.image_search.failures(page=page, page_size=page_size))
                return
            optimization_details = re.fullmatch(r"/api/transcoding/books/([a-f0-9]{24})/details", path)
            if optimization_details:
                self.library.require_admin()
                page, page_size = self.pagination_query(query, 40)
                self.respond(self.library.transcoding.details(optimization_details[1], page=page, page_size=page_size))
                return
            if path == "/api/cache":
                self.library.require_admin()
                if request.query:
                    raise ReaderError("缓存管理不接受查询参数。")
                self.respond(self.library.cache_manager.snapshot())
                return
            library_cover = re.fullmatch(r"/api/libraries/([a-f0-9]{24})/cover", path)
            if library_cover:
                if set(query) - {"v"} or any(len(values) != 1 for values in query.values()):
                    raise ReaderError("写真库封面参数无效。")
                with self.library.auth_lock:
                    self.require_auth()
                    self.respond_image(*self.library.library_covers.image(library_cover[1]))
                return
            transcode_preview = re.fullmatch(r"/api/transcoding/books/([a-f0-9]{24})/pages/([0-9]{1,6})", path)
            if transcode_preview:
                self.library.require_admin()
                if request.query:
                    raise ReaderError("优化预览不接受外部路径或查询参数。")
                self.respond_page(transcode_preview[1], int(transcode_preview[2]), management=True)
                return
            if path == "/api/updates":
                self.library.require_admin()
                if request.query:
                    raise ReaderError("版本检查不接受外部地址或查询参数。")
                self.respond(self.server.updates.check())
                return
            if path == "/api/access":
                self.library.require_admin()
                secure = self.secure_connection()
                result = access_urls(self.headers.get("Host", ""), secure, self.server.server_address)
                value = self.library.network.current()
                if value["security_entry_enabled"]:
                    suffix = "/" + value["security_entry_code"]
                    result = {"lan_url": result["lan_url"] + suffix if result["lan_url"] else None,
                              "lan_urls": [url + suffix for url in result["lan_urls"]]}
                self.respond(result)
                return
            if path == "/api/libraries":
                self.respond(self.library.libraries())
                return
            if path == "/api/my-libraries":
                self.respond(self.library.my_libraries())
                return
            if path == "/api/users":
                self.respond(self.library.users())
                return
            if path == "/api/directories":
                self.respond(self.library.directories(query.get("path", [None])[0]))
                return
            if path in ("/api/webdav", "/api/storage"):
                self.respond(self.library.webdav.inventory(details=path == "/api/storage"))
                return
            if path == "/api/library":
                self.respond(self.library.listing(query.get("library_id", [None])[0]))
                return
            if path == "/api/models":
                self.respond(self.library.models())
                return
            if path == "/api/bookmarks":
                self.respond(self.library.bookmarks())
                return
            match = re.fullmatch(r"/api/books/([a-f0-9]{24})/epub/(chapters/([0-9]{1,5})|resources/([a-f0-9]{32}))", path)
            if match:
                book_id, _, index, token = match.groups()
                book = self.library.book(book_id, internal=True)
                if book["format"] != "epub":
                    raise ReaderError("EPUB 作品不存在。", 404)
                if set(query) - {"v"} or any(len(values) != 1 for values in query.values()):
                    raise ReaderError("EPUB 参数无效。")
                if "v" in query:
                    version = query["v"][0]
                    if not re.fullmatch(r"[a-f0-9]{24}", version):
                        raise ReaderError("EPUB 版本无效。")
                    if version != book["signature"][:24]:
                        raise ReaderError("EPUB 已更新，请重新打开作品。", 409)
                if index is not None:
                    self.respond(self.library.epub.chapter(book, int(index)))
                else:
                    self.respond_image(*self.library.epub.resource(book, token))
                return
            match = re.fullmatch(r"/api/avatars/(user|models)/([1-9][0-9]{0,9}|[a-f0-9]{24})", path)
            if match:
                self.respond_image(*self.library.avatar(*match.groups()))
                return
            match = re.fullmatch(r"/api/books/([a-f0-9]{24})(?:/(cover|pages/([0-9]+)))?", path)
            if match:
                book_id, media, index = match.groups()
                if media is None:
                    self.respond(self.library.book(book_id))
                else:
                    if index is not None and len(index) > 6:
                        raise ReaderError("图片页码不存在。", 404)
                    width = None
                    if (media != "cover" and query
                            and self.library.book(book_id, internal=True)["format"] == "pdf"):
                        if set(query) - {"width", "v"} or any(len(values) != 1 for values in query.values()):
                            raise ReaderError("页面参数无效。")
                        if "width" in query:
                            value = query["width"][0]
                            if not value.isascii() or not value.isdigit() or not 1 <= len(value) <= 4 or not 1 <= int(value) <= 4096:
                                raise ReaderError("页面宽度需要在 1～4096 之间。")
                            width = int(value)
                        if "v" in query and not re.fullmatch(r"[a-f0-9]{24}", query["v"][0]):
                            raise ReaderError("页面版本无效。")
                    if media == "cover":
                        self.respond_image(*self.library.cover(book_id))
                    else:
                        self.respond_page(book_id, int(index), width=width)
                return
            raise ReaderError("接口不存在。", 404)
        is_share_page = re.fullmatch(r"/share/[A-Za-z0-9_-]{43}", path) is not None
        if is_share_page and request.query:
            raise ReaderError("分享页面地址无效。", 400)
        name = "share.html" if is_share_page else STATIC_FILES.get(path)
        if name is None:
            raise ReaderError("页面不存在。", 404)
        candidate = self.server.static / name
        try:
            data = candidate.read_bytes()
        except OSError as error:
            raise ReaderError("页面文件不存在，请检查部署文件是否完整。", 404) from error
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        if name.endswith(".js"):
            mime = "text/javascript"
        elif name.endswith(".ttf"):
            mime = "font/ttf"
        if mime.startswith("text/") or name.endswith(".webmanifest"):
            mime += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store" if is_share_page or self._network_cookie else "no-cache")
        if self._network_cookie:
            self.send_header("Set-Cookie", self._network_cookie)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    @staticmethod
    def pagination_query(query, default_size):
        if set(query) - {"page", "page_size"} or any(len(values) != 1 for values in query.values()):
            raise ReaderError("分页参数无效。")
        values = []
        for key, default in (("page", 1), ("page_size", default_size)):
            value = query.get(key, [str(default)])[0]
            if not re.fullmatch(r"[1-9][0-9]{0,5}", value):
                raise ReaderError("分页参数需要是正整数。")
            values.append(int(value))
        return values

    def respond_page(self, book_id, index, management=False, width=None):
        response_started = False
        try:
            with self.library.open_image(book_id, index, management=management, width=width) as (source, length, mime, etag):
                # Hashing a large source can outlive a logout or access change.
                self.require_auth()
                self.library.book(book_id, internal=True, management=management)
                if self.headers.get("If-None-Match") == etag:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", "private, no-cache")
                    response_started = True
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(length))
                self.send_header("Cache-Control", "private, no-cache")
                self.send_header("ETag", etag)
                response_started = True
                self.end_headers()
                if self.command == "HEAD":
                    return
                # Buffered PDF/EPUB/optimized pages are immutable snapshots.
                # Raw sources can change during this second pass; withhold the
                # final chunk unless the exact transmitted bytes match ETag.
                digest = None if isinstance(source, BytesIO) or getattr(source, 'immutable_snapshot', False) else hashlib.sha256()
                remaining = length
                while remaining:
                    if self.library.stop_event.is_set():
                        raise ReaderError("阅读器正在停止，请稍后重试。", 503)
                    chunk = source.read(min(IMAGE_CHUNK_BYTES, remaining))
                    if not chunk:
                        raise ReaderError("源图片在读取期间发生变化，请重新扫描后重试。", 422)
                    if digest is not None:
                        digest.update(chunk)
                        if remaining == len(chunk) and (source.read(1) or '"' + digest.hexdigest() + '"' != etag):
                            raise ReaderError("源图片在读取期间发生变化，请重新扫描后重试。", 422)
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (OSError, ReaderError, EOFError, RuntimeError, zipfile.BadZipFile):
            if not response_started:
                raise
            # Include handle/context cleanup errors here, too. Once headers
            # escaped, never append a second JSON/HTTP response to the image.
            self.close_connection = True

    def respond_image(self, data, mime, etag):
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "private, no-cache")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, no-cache")
        self.send_header("ETag", etag)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def post_route(self):
        self.check_origin()
        request = urlsplit(self.path)
        path = request.path
        if path.startswith("/api/share/"):
            match = re.fullmatch(r"/api/share/([A-Za-z0-9_-]{43})/(unlock|logout)", path)
            if match is None:
                raise ReaderError("分享接口不存在。", 404)
            if request.query:
                raise ReaderError("分享请求不接受查询参数。")
            lengths = self.headers.get_all("Content-Length", [])
            if self.headers.get("Content-Encoding") or self.headers.get("Transfer-Encoding"):
                self.close_connection = True
                raise ReaderError("分享请求不支持分块或压缩请求。")
            if len(lengths) > 1 or (lengths and not re.fullmatch(r"[0-9]{1,10}", lengths[0])):
                self.close_connection = True
                raise ReaderError("请求长度无效。")
            body = self.read_body(maximum=2048)
            token = match[1]
            if match[2] == "logout":
                if body:
                    raise ReaderError("退出分享不接受其他参数。")
                self.respond(self.library.sharing.logout(token, self.share_session_token()),
                             headers={"Set-Cookie": self.share_cookie_header(token, "", 0)})
                return
            if set(body) != {"password"}:
                raise ReaderError("请输入分享密码。")
            result = dict(self.library.sharing.unlock(token, body["password"], self.share_session_token(), self.client_address[0]))
            session = result.pop("session")
            self.respond(result, headers={"Set-Cookie": self.share_cookie_header(token, session, result["session_expires_at"])})
            return
        if path not in ("/api/register", "/api/login", "/api/logout"):
            self.require_auth()
        if path == "/api/webdav":
            self.library.require_admin()
            if request.query:
                raise ReaderError("请通过表单提交网盘设置。")
            self.respond(self.library.webdav.manage(self.read_body()))
            return
        if path == "/api/network-settings":
            self.library.require_admin()
            if request.query:
                raise ReaderError("网络设置不接受查询参数。")
            lengths = self.headers.get_all("Content-Length", [])
            if (self.headers.get("Content-Encoding") or self.headers.get("Transfer-Encoding")
                    or len(lengths) > 1 or (lengths and not re.fullmatch(r"[0-9]{1,10}", lengths[0]))):
                raise ReaderError("网络设置请求长度或编码无效。")
            # Receiving a potentially large certificate must not hold the gate
            # lock and stall unrelated reading/health requests. Re-check the
            # current entry and administrator session after the body arrives.
            body = self.read_body(MAX_CERTIFICATE_BODY_BYTES)
            with self.library.network.lock:
                self.network_gate()
                self.require_auth()
                self.library.require_admin()
                result = self.server.network_owner.configure_network(body)
                header = self.entry_cookie_header(clear=not result["security_entry_enabled"])
            self.respond(result, headers={"Set-Cookie": header})
            return
        if path == "/api/shares":
            if request.query:
                raise ReaderError("创建分享不接受查询参数。")
            self.respond(self.library.sharing.create(self.read_body()), 201)
            return
        share_close = re.fullmatch(r"/api/shares/([a-f0-9]{32})/close", path)
        if share_close:
            if request.query or self.read_body():
                raise ReaderError("关闭分享不接受其他参数。")
            self.respond(self.library.sharing.revoke(share_close[1]))
            return
        share_delete = re.fullmatch(r"/api/shares/([a-f0-9]{32})/delete", path)
        if share_delete:
            if request.query or self.read_body():
                raise ReaderError("删除分享不接受其他参数。")
            self.respond(self.library.sharing.delete(share_delete[1]))
            return
        share_password = re.fullmatch(r"/api/shares/([a-f0-9]{32})/password", path)
        if share_password:
            if request.query or self.read_body(maximum=2048):
                raise ReaderError("查看分享密码不接受其他参数。")
            self.respond(self.library.sharing.reveal_password(share_password[1]))
            return
        if path == "/api/performance":
            self.library.require_admin()
            if urlsplit(self.path).query:
                raise ReaderError("性能设置不接受查询参数。")
            self.respond(self.library.task_scheduler.configure(self.read_body()))
            self.library.transcoding.wake.set()
            self.library.image_search.wake.set()
            return
        if path == "/api/image-search/query":
            query = urlsplit(self.path).query
            if query and not re.fullmatch(r"library_ids=[0-9a-f]{24}(?:,[0-9a-f]{24})*", query):
                raise ReaderError("图片搜索仅接受有效的媒体库编号。")
            self.query_image(query.removeprefix("library_ids=").split(",") if query else None)
            return
        if path == "/api/image-search/retry":
            self.library.require_admin()
            if urlsplit(self.path).query:
                raise ReaderError("图片索引重试不接受查询参数。")
            self.respond(self.library.image_search.retry_failures(self.read_body()))
            return
        library_shuffle = re.fullmatch(r"/api/libraries/([a-f0-9]{24})/cover/shuffle", path)
        if library_shuffle:
            self.library.require_admin()
            if urlsplit(self.path).query or self.read_body():
                raise ReaderError("换一组封面不接受其他参数。")
            with self.library.auth_lock:
                self.require_auth()
                self.respond(self.library.library_covers.shuffle(library_shuffle[1]))
            return
        if path in ("/api/image-search/settings", "/api/image-search/actions"):
            self.library.require_admin()
            if urlsplit(self.path).query:
                raise ReaderError("图片搜索管理不接受查询参数。")
            body = self.read_body()
            expected = ({"enabled"}, {"library_ids"}) if path.endswith("/settings") else ({"action"},)
            if set(body) not in expected:
                raise ReaderError("图片搜索配置包含不支持的字段。")
            self.respond(self.library.image_search.configure(body))
            return
        if path == "/api/libraries/order":
            if request.query:
                raise ReaderError("媒体库排序不接受查询参数。")
            self.respond(self.library.order_libraries(self.read_body(4 * MAX_BODY_BYTES)))
            return
        if path == "/api/models/batch":
            self.library.require_permission("manage_models")
            self.respond(self.library.batch_models(self.read_body(2 * MAX_BODY_BYTES)))
            return
        if re.fullmatch(r"/api/books/[a-f0-9]{24}/metadata", path):
            maximum = MAX_METADATA_BODY_BYTES
        elif re.fullmatch(r"/api/models(?:/[a-f0-9]{24})?", path) or path == "/api/profile":
            maximum = MAX_COVER_BODY_BYTES
        else:
            maximum = MAX_BODY_BYTES
        body = self.read_body(maximum)
        if path in ("/api/cache/settings", "/api/cache/clear"):
            self.library.require_admin()
            if urlsplit(self.path).query:
                raise ReaderError("缓存管理不接受查询参数。")
            operation = self.library.cache_manager.save_settings if path.endswith("/settings") else self.library.cache_manager.clear
            self.respond(operation(body))
            return
        if path in ("/api/transcoding/rules/preview", "/api/transcoding/rules", "/api/transcoding/actions", "/api/transcoding/cleanup"):
            self.library.require_admin()
            if urlsplit(self.path).query:
                raise ReaderError("优化管理不接受查询参数。")
            operation = {"/api/transcoding/rules/preview": self.library.transcoding.preview_rules,
                         "/api/transcoding/rules": self.library.transcoding.save_rules,
                         "/api/transcoding/actions": self.library.transcoding.actions,
                         "/api/transcoding/cleanup": self.library.transcoding.cleanup}[path]
            self.respond(operation(body))
            return
        if path in ("/api/register", "/api/login"):
            # Password validation and token creation must be atomic with an
            # administrator resetting/disabling/deleting that account.
            with self.library.auth_lock:
                user_id = (self.library.register(body, self.client_address[0]) if path == "/api/register" else
                           self.library.login(body, self.client_address[0]))
                token = self.library.make_session(user_id)
                session = self.library.session(token)
            self.respond(session, 201 if path == "/api/register" else 200,
                         headers={"Set-Cookie": self.cookie_header(token)})
            return
        if path == "/api/logout":
            self.library.revoke_session(self.session_token())
            self.respond(self.library.session(None),
                         headers={"Set-Cookie": self.cookie_header("", clear=True)})
            return
        if path == "/api/profile":
            with self.library.auth_lock:
                user_id = self.library._actor()["id"]
                password_changed = self.library.save_profile(body, self.client_address[0])
                token = self.library.make_session(user_id) if password_changed else self.session_token()
                session = self.library.session(token)
            self.respond(session, headers={"Set-Cookie": self.cookie_header(token)} if password_changed else None)
            return
        if path == "/api/users":
            self.respond(self.library.save_user(body), 201)
            return
        match = re.fullmatch(r"/api/users/([1-9][0-9]{0,9})(/delete)?", path)
        if match:
            user_id, delete = match.groups()
            self.respond(self.library.delete_user(int(user_id)) if delete else self.library.save_user(body, int(user_id)))
            return
        if path == "/api/my-libraries":
            self.respond(self.library.save_my_libraries(body))
            return
        match = re.fullmatch(r"/api/books/([a-f0-9]{24})/reading-preferences", path)
        if match:
            self.respond(self.library.save_reading_preferences(match[1], body))
            return
        if path == "/api/scan":
            scanning = self.library.start_scan(body.get("library_id"))
            self.respond({"scanning": scanning}, 202)
            return
        if path == "/api/libraries":
            self.respond(self.library.save_library(body), 201)
            return
        if path == "/api/libraries/batch":
            result = self.library.batch_libraries(body)
            self.respond(result, 202 if body.get("action") == "scan" else 200)
            return
        if path == "/api/books/batch":
            self.respond(self.library.batch_books(body))
            return
        match = re.fullmatch(r"/api/(libraries|books)/([a-f0-9]{24})/remove", path)
        if match:
            kind, identifier = match.groups()
            operation = self.library.batch_libraries if kind == "libraries" else self.library.batch_books
            self.respond(operation({"action": "remove", "ids": [identifier]}))
            return
        if path == "/api/models":
            payload, status = self.library.save_model(body)
            self.respond(payload, status)
            return
        match = re.fullmatch(r"/api/models/([a-f0-9]{24})/avatar/regenerate", path)
        if match:
            if request.query:
                raise ReaderError("重新生成模特头像不接受查询参数。")
            self.respond(self.library.regenerate_model_avatar(match[1], body))
            return
        match = re.fullmatch(r"/api/models/([a-f0-9]{24})/remove", path)
        if match:
            self.respond(self.library.remove_model(match[1]))
            return
        match = re.fullmatch(r"/api/models/([a-f0-9]{24})", path)
        if match:
            payload, status = self.library.save_model(body, match[1])
            self.respond(payload, status)
            return
        match = re.fullmatch(r"/api/bookmarks/([a-f0-9]{24})/delete", path)
        if match:
            self.respond(self.library.delete_bookmark(match[1]))
            return
        match = re.fullmatch(r"/api/libraries/([a-f0-9]{24})(/scan)?", path)
        if match:
            library_id, scan = match.groups()
            if scan:
                scanning = self.library.start_scan(library_id)
                self.respond({"scanning": scanning}, 202)
            else:
                self.respond(self.library.save_library(body, library_id))
            return
        match = re.fullmatch(r"/api/books/([a-f0-9]{24})/(progress|favorite|metadata|bookmarks)", path)
        if match:
            book_id, action = match.groups()
            if action == "metadata":
                self.respond(self.library.save_book_metadata(book_id, body))
            elif action == "bookmarks":
                payload, status = self.library.save_bookmark(book_id, body)
                self.respond(payload, status)
            else:
                self.respond(self.library.set_progress(book_id, body) if action == "progress"
                             else self.library.set_favorite(book_id, body))
            return
        raise ReaderError("接口不存在。", 404)


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    library = None
    try:
        port = int(os.environ.get("PORT", "8080"))
        https_port = int(os.environ.get("HTTPS_PORT", "8443"))
        interval = float(os.environ.get("SCAN_INTERVAL", "300"))
        if not 0 <= port <= 65535 or not 0 <= interval <= 31 * 24 * 60 * 60:
            raise ValueError("PORT 或 SCAN_INTERVAL 超出有效范围。")
        library = Library(Path(os.environ.get("LIBRARY_PATH", "./library")),
                          Path(os.environ.get("DATA_PATH", "./data")),
                          os.environ.get("READER_PASSWORD", ""), interval)
        server = ReaderServer((os.environ.get("HOST", "0.0.0.0"), port), library, https_port=https_port)
    except (OSError, ValueError, RuntimeError, sqlite3.Error) as error:
        if library is not None:
            library.close()
        LOG.error("无法启动阅读器：%s", error)
        return 1

    def stop(signum, frame):
        library.stop_event.set()
        threading.Thread(target=server.shutdown, name="http-shutdown", daemon=True).start()

    signal.signal(signal.SIGINT, stop)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, stop)
    library.start()
    LOG.info("Gravelle %s listening on port %s", VERSION, server.server_address[1])
    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        library.close()
        server.server_close()
    return 0


if __name__ == "__main__":
    # Private worker helpers import this module's validation functions. Share
    # the running module so ReaderError keeps one identity under python server.py.
    sys.modules.setdefault("server", sys.modules[__name__])
    if sys.argv[1:2] == ["--pdf-worker"]:
        from pdf_reader import worker_main
        raise SystemExit(worker_main(sys.argv[2:]))
    if sys.argv[1:2] == ["--reset-security-entry"]:
        from network_settings import main as reset_security_entry_main
        raise SystemExit(reset_security_entry_main(sys.argv[2:]))
    if sys.argv[1:2] == ["--restore-database-backup"]:
        from database_backup import main as restore_database_main
        raise SystemExit(restore_database_main(sys.argv[2:]))
    raise SystemExit(main())

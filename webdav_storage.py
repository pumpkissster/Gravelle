"""Read-only WebDAV sources. Only opaque local aliases appear in media paths."""
import base64
from contextlib import closing
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
import http.client
import ipaddress
import json
import os
from pathlib import PurePosixPath
import re
import socket
import ssl
import threading
import time
from urllib.parse import quote, unquote, urlsplit
import xml.etree.ElementTree as ET

from cryptography.fernet import Fernet, InvalidToken


PREFIX = "dav://"
MAX_PAGE = 64 * 1024 * 1024
MAX_LISTING = 8 * 1024 * 1024
DAV = "{DAV:}"

# One fixed-width digest per page. Select only the chosen cover's identity
# for lists and montages, without transferring the whole manifest to Python.
PAGE_VERSION_CHARS = 24
COVER_SIGNATURE_SQL = f"""CASE WHEN b.format='webdav' THEN
    COALESCE(NULLIF(substr(b.webdav_versions,
        1 + {PAGE_VERSION_CHARS} * MIN(MAX(COALESCE(m.cover_page,0),0), MAX(b.page_count-1,0)),
        {PAGE_VERSION_CHARS}), ''), b.signature)
    ELSE b.signature END"""


@dataclass(frozen=True)
class Entry:
    name: str
    folder: bool
    size: int
    modified: int
    etag: str


class WebDAVStorage:
    def __init__(self, library, error):
        self.library = library
        self.error = error
        self.key_file = library.data / "webdav.key"
        self.slots = threading.BoundedSemaphore(4)
        with closing(library.connect()) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS webdav_sources (name TEXT PRIMARY KEY, config BLOB NOT NULL)")

    def _vault(self, create=False):
        try:
            if create and not self.key_file.exists():
                with os.fdopen(os.open(self.key_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL
                                       | getattr(os, "O_BINARY", 0), 0o600), "wb") as handle:
                    handle.write(Fernet.generate_key())
                    handle.flush()
                    os.fsync(handle.fileno())
            if self.key_file.is_symlink():
                raise ValueError
            return Fernet(self.key_file.read_bytes())
        except (OSError, ValueError):
            raise self.error("网盘密钥不可用，请检查资料目录或恢复 webdav.key。", 503) from None

    def _parts(self, path):
        if not isinstance(path, str) or len(path) > 2048:
            raise self.error("网盘目录路径无效。")
        parts = path.split("/") if path else []
        for part in parts:
            if (not part or part in (".", "..") or "\\" in part or len(part) > 512
                    or re.search(r"[\x00-\x1f\x7f]|%(?:2e|2f|5c|25)", part, re.I)):
                raise self.error("网盘目录包含不安全的路径。")
        return parts

    def split(self, root):
        if not isinstance(root, str) or not root.startswith(PREFIX):
            raise self.error("请选择网盘目录。")
        alias, _, path = root[len(PREFIX):].partition("/")
        if not re.fullmatch(r"[\w\u4e00-\u9fff -]{1,40}", alias) or alias.strip() != alias:
            raise self.error("连接名称请使用 1 至 40 个汉字、字母、数字、空格、下划线或短横线。")
        self._parts(path)
        return alias, path

    def _decrypt(self, key, blob):
        try:
            config = json.loads(self._vault().decrypt(blob))
        except (InvalidToken, ValueError):
            raise self.error("无法读取网盘凭据，请检查资料目录的密钥。", 503) from None
        if config["name"] != key:
            raise self.error("网盘连接信息不匹配。", 503)
        return config

    def _config(self, root):
        key, path = self.split(root)
        with closing(self.library.connect()) as db:
            row = db.execute("SELECT config FROM webdav_sources WHERE name=?", (key,)).fetchone()
        if not row:
            raise self.error("找不到此网盘连接，请重新选择。", 404)
        return self._decrypt(key, row[0]), path

    def names(self):
        self.library.require_admin()
        with closing(self.library.connect()) as db:
            return [row[0] for row in db.execute("SELECT name FROM webdav_sources ORDER BY name")]

    @staticmethod
    def _references(db):
        used = {}
        for row in db.execute("SELECT name,path,paths FROM media_libraries ORDER BY name"):
            for item in json.loads(row["paths"]) or [row["path"]]:
                if item.startswith(PREFIX):
                    key, _, path = item[len(PREFIX):].partition("/")
                    refs = used.setdefault(key, {"libraries": [], "paths": set()})
                    if not refs["libraries"] or refs["libraries"][-1] != row["name"]:
                        refs["libraries"].append(row["name"])
                    refs["paths"].add(path)
        return used

    def inventory(self, *, details=False):
        """No network requests while opening a library editor. Never return passwords."""
        self.library.require_admin()
        sources = []
        with closing(self.library.connect()) as db:
            used = self._references(db) if details else {}
            for key, blob in db.execute("SELECT name,config FROM webdav_sources ORDER BY name"):
                source = {"id": key, "name": key}
                try:
                    config = self._decrypt(key, blob)
                    source["name"] = config.get("label", key)
                    if details:
                        source.update(url=config["url"], username=config["username"],
                                      revision=config.get("revision", ""))
                except self.error as error:
                    source["error"] = str(error)
                if details:
                    source["libraries"] = used[key]["libraries"] if key in used else []
                sources.append(source)
        result = {"sources": sources, "connections": [s["id"] for s in sources]}
        if details:
            result["local"] = []
            for root in self.library.roots:
                item = {"path": str(root)}
                try:
                    self.library._directory_path(str(root))
                except self.error as error:
                    item["error"] = str(error)
                result["local"].append(item)
        return result

    def _validate_name(self, value):
        if not isinstance(value, str) or "/" in value:
            raise self.error("请填写网盘连接名称。")
        self.split(PREFIX + value)
        return value

    def manage(self, body):
        self.library.require_admin()
        action = body.get("action")
        key = self._validate_name(body["id"]) if "id" in body else None
        if action == "remove":
            key = key or self._validate_name(body.get("name"))
            with self.library.state_lock, closing(self.library.connect()) as db, db:
                if key in self._references(db):
                    raise self.error("有媒体库正在使用此连接，请先移除对应的网盘目录。", 409)
                if "revision" in body:
                    self._existing(key, body)
                if not db.execute("DELETE FROM webdav_sources WHERE name=?", (key,)).rowcount:
                    raise self.error("该连接已移除，请刷新。", 404)
            return {"removed": True}
        if action == "check" and key:
            entries = self._list(self._existing(key, body), "")
            return {"folders": sum(entry.folder for entry in entries)}
        if action not in ("test", "save", "update") or (action == "update" and not key) or (action == "save" and key):
            raise self.error("不支持此网盘操作。")
        name = self._validate_name(body.get("name"))
        previous = self._existing(key, body) if key else None
        config = {"name": key or name, "label": name}
        for field in ("url", "username", "password"):
            value = body.get(field)
            if field == "password" and previous and value in ("", None):
                if any(previous[k] != config[k] for k in ("url", "username")):
                    raise self.error("更改地址或用户名后，请重新输入 WebDAV 密码。")
                value = previous["password"]
            if not isinstance(value, str) or not value or len(value) > 1024 or re.search(r"[\x00-\x1f\x7f]", value):
                raise self.error("请填写 WebDAV 地址、用户名和密码。")
            config[field] = value
        if ":" in config["username"]:
            raise self.error("WebDAV 用户名不能包含冒号。")
        entries = self._list(config, "")
        # A replacement server may accept the login but lack existing library
        # folders. Check those outside the catalogue lock before saving.
        checked_paths = None
        if previous and any(previous[k] != config[k] for k in ("url", "username")):
            with closing(self.library.connect()) as db:
                checked_paths = self._references(db).get(key, {}).get("paths", set())
            for path in sorted(checked_paths - {""}):
                try:
                    self._list(config, path)
                except self.error as error:
                    raise self.error(f"无法读取媒体库正在使用的目录 /{path}。{error}", error.status) from None
        if action != "test":
            # Keep the original key in dav:// paths across display-name changes.
            # Check the revision again after the network round trip.
            with self.library.state_lock, closing(self.library.connect()) as db, db:
                if key and self._existing(key, body) != previous:
                    raise self.error("连接已发生变化，请刷新后重试。", 409)
                if checked_paths is not None and self._references(db).get(key, {}).get("paths", set()) - checked_paths:
                    raise self.error("关联的媒体库目录已发生变化，请刷新后重试。", 409)
                others = [s for s in self.inventory()["sources"] if s["id"] != key]
                if any(s["name"].casefold() == name.casefold() for s in others):
                    raise self.error("该连接名称已经存在，请更换名称。", 409)
                if not key and any(s["id"] == name for s in others):
                    config["name"] = os.urandom(12).hex()
                config["revision"] = os.urandom(12).hex()
                blob = self._vault(create=True).encrypt(json.dumps(config).encode())
                if key:
                    db.execute("UPDATE webdav_sources SET config=? WHERE name=?", (blob, key))
                else:
                    db.execute("INSERT INTO webdav_sources VALUES (?, ?)", (config["name"], blob))
        return {"path": PREFIX + config["name"], "folders": sum(entry.folder for entry in entries)}

    def _existing(self, key, body):
        config, _ = self._config(PREFIX + key)
        if "revision" in body and config.get("revision", "") != body["revision"]:
            raise self.error("连接已发生变化，请刷新后重试。", 409)
        return config

    def _request(self, config, relative, listing):
        self._parts(relative)
        try:
            url = urlsplit(config["url"])
            if (url.scheme not in ("http", "https") or not url.hostname or url.username is not None
                    or url.query or url.fragment or "\\" in url.netloc or "%" in url.netloc or url.port == 0):
                raise ValueError
            base = unquote(url.path, errors="strict").strip("/")
            self._parts(base)
            path = "/" + "/".join(part for part in (base, relative) if part)
            if listing and not path.endswith("/"):
                path += "/"
            port = url.port or (443 if url.scheme == "https" else 80)
        except (UnicodeError, ValueError):
            raise self.error("请填写完整的 WebDAV 地址，不能包含凭据、查询参数或片段。") from None
        if not self.slots.acquire(timeout=10):
            raise self.error("网盘正忙，请稍后再试。", 503)
        conn = None
        try:
            # Resolve once. Never forward Basic credentials to redirects, external
            # plaintext HTTP destinations, or link-local infrastructure services.
            addresses = socket.getaddrinfo(url.hostname, port, type=socket.SOCK_STREAM)
            allowed = []
            for family, _, _, _, addr in addresses:
                ip = ipaddress.ip_address(addr[0])
                if ip.version == 6 and ip.ipv4_mapped:
                    ip = ip.ipv4_mapped
                lan = ip.is_loopback or any(ip in network for network in _LAN)
                if lan or (url.scheme == "https" and ip.is_global and not ip.is_multicast):
                    allowed.append((family, addr))
            if not allowed:
                raise self.error("仅本机和局域网可用 HTTP，公网连接请使用 HTTPS。")
            conn = (http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection)(
                url.hostname, port, timeout=12)
            # Preserve HTTP Host and TLS hostname verification when dialing the pinned IP.
            family, addr = allowed[0]
            sock = socket.socket(family, socket.SOCK_STREAM)
            try:
                sock.settimeout(12)
                sock.connect(addr)
                if url.scheme == "https":
                    sock = ssl.create_default_context().wrap_socket(sock, server_hostname=url.hostname)
                conn.sock = sock
            except BaseException:
                sock.close()
                raise
            token = base64.b64encode((config["username"] + ":" + config["password"]).encode()).decode()
            headers = {"Authorization": "Basic " + token, "Connection": "close"}
            if listing:
                headers.update({"Depth": "1", "Content-Type": "application/xml; charset=utf-8"})
            conn.request("PROPFIND" if listing else "GET", quote(path, safe="/"),
                         _PROPS if listing else None, headers)
            with conn.getresponse() as response:
                if response.status in (401, 403):
                    raise self.error("WebDAV 拒绝访问，请检查专用账号、密码和只读权限。", 422)
                if 300 <= response.status < 400:
                    raise self.error("网盘返回了跳转，请使用最终地址，并在 OpenList 开启 WebDAV 本地代理。", 422)
                if response.status != (207 if listing else 200):
                    raise self.error(f"网盘请求失败（HTTP {response.status}），请检查 WebDAV 路径。", 502)
                limit = MAX_LISTING if listing else MAX_PAGE
                if response.length is not None and response.length > limit:
                    raise self.error("目录响应或图片超过大小限制。", 422)
                expected = response.length
                result = bytearray()
                deadline = time.monotonic() + 35
                while len(result) <= limit:
                    if self.library.stop_event.is_set() or time.monotonic() > deadline:
                        raise self.error("网盘读取已停止或超时。", 503)
                    block = response.read1(65536)
                    if not block:
                        break
                    result.extend(block)
                if len(result) > limit or (expected is not None and len(result) != expected):
                    raise self.error("网盘响应过大或传输不完整。", 502)
                return bytes(result), path
        except (OSError, UnicodeError, http.client.HTTPException, ValueError):
            raise self.error("无法连接网盘，请检查地址、网络和 HTTPS 证书。", 502) from None
        finally:
            if conn:
                conn.close()
            self.slots.release()

    def _list(self, config, relative):
        data, requested = self._request(config, relative, True)
        try:
            xml = data.decode("utf-8-sig")
            if "<!DOCTYPE" in xml or "<!ENTITY" in xml or "\0" in xml:
                raise ValueError
            root = ET.fromstring(xml)
            if root.tag != DAV + "multistatus":
                raise ValueError
            entries = {}
            saw_self = False
            for node in root.findall(DAV + "response"):
                href = node.findtext(DAV + "href")
                if not href:
                    raise ValueError
                path = unquote(urlsplit(href).path, errors="strict").rstrip("/")
                # Never issue requests to a server-supplied URL. Accept only
                # a direct child of the queried collection, and rebuild its URL.
                prop = next((s.find(DAV + "prop") for s in node.findall(DAV + "propstat")
                             if " 200" in s.findtext(DAV + "status", "")), None)
                if prop is None:
                    raise ValueError
                folder = prop.find(DAV + "resourcetype/" + DAV + "collection") is not None
                if path == requested.rstrip("/"):
                    saw_self = folder
                    continue
                if not path.startswith(requested):
                    raise ValueError
                name = path[len(requested):]
                if len(self._parts(name)) != 1 or name in entries:
                    raise ValueError
                size = int(prop.findtext(DAV + "getcontentlength") or "0")
                if not 0 <= size <= 2**60:
                    raise ValueError
                date = prop.findtext(DAV + "getlastmodified")
                modified = int(parsedate_to_datetime(date).timestamp()) if date else 0
                entries[name] = Entry(name, folder, size, modified, prop.findtext(DAV + "getetag") or "")
            if not saw_self:
                raise ValueError
            return list(entries.values())
        except (ET.ParseError, ValueError, TypeError, OverflowError, OSError):
            raise self.error("WebDAV 目录响应不完整，请检查地址和文件夹读取权限。", 502) from None

    def validate(self, root):
        self._config(root)
        return root.rstrip("/")

    def browse(self, root):
        self.library.require_admin()
        config, path = self._config(root)
        base = PREFIX + config["name"]
        root = root.rstrip("/")
        entries = self._list(config, path)
        return {"path": root, "root_path": base, "root_paths": [base],
                "parent": root.rsplit("/", 1)[0] if path else None,
                "directories": [{"name": item.name, "path": root + "/" + item.name}
                                for item in sorted(entries, key=lambda e: e.name.casefold()) if item.folder
                                and not item.name.startswith(".")]}

    def walk(self, root, allowed, excluded):
        config, path = self._config(root)
        stack = [""]
        visited = count = 0
        while stack:
            relative = stack.pop()
            visited += 1
            if visited > 500 or relative.count("/") > 30:
                raise self.error("此网盘目录过大，请分成每个不超过 500 个文件夹的目录。")
            if self.library.stop_event.is_set():
                raise self.error("网盘扫描已停止。", 503)
            entries = self._list(config, "/".join(s for s in (path, relative) if s))
            images = []
            for entry in entries:
                child = (relative + "/" if relative else "") + entry.name
                if excluded(child, entry.folder):
                    continue
                if entry.folder:
                    stack.append(child)
                elif PurePosixPath(entry.name).suffix.lower() in allowed:
                    if entry.size > MAX_PAGE:
                        raise self.error("网盘单张图片不能超过 64 MiB。")
                    count += 1
                    if count > 50000 or len(images) >= 10000:
                        raise self.error("网盘目录过大，请拆分为每个根目录最多 5 万张、单部最多 1 万张图片。")
                    images.append(entry)
            yield relative, images

    def read(self, root, page):
        config, path = self._config(root)
        if not self._parts(page):
            raise self.error("图片路径无效。")
        return self._request(config, (path + "/" if path else "") + page, False)[0]


_LAN = tuple(ipaddress.ip_network(s) for s in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"))
_PROPS = (b'<?xml version="1.0" encoding="utf-8"?>'
          b'<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/>'
          b'<d:getlastmodified/><d:getetag/></d:prop></d:propfind>')

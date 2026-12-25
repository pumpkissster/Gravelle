"""A disposable HTTP WebDAV fixture; never contacts users' cloud drives."""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from urllib.parse import quote, unquote
from unittest.mock import patch

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import Library, ReaderError


class DAVHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body=b""):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_PROPFIND(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.server.requests.append(("PROPFIND", self.path))
        if self.headers.get("Authorization") != "Basic " + base64.b64encode(b"reader:test-only").decode():
            return self.reply(401)
        path = unquote(self.path)
        if self.headers.get("Depth") != "1" or path not in self.server.tree:
            return self.reply(404)
        if self.server.offline == path:
            return self.reply(503)
        if self.server.invalid:
            return self.reply(207, self.server.invalid)
        xml = '<d:multistatus xmlns:d="DAV:">'
        for name in ["", *self.server.tree[path]]:
            folder = '<d:collection/>' if not name or name.endswith("/") else ""
            xml += (f'<d:response><d:href>{quote(path + name)}</d:href><d:propstat><d:prop>'
                    f'<d:resourcetype>{folder}</d:resourcetype><d:getetag>v1</d:getetag>'
                    '<d:getcontentlength>128</d:getcontentlength></d:prop>'
                    '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>')
        self.reply(207, (xml + '</d:multistatus>').encode())

    def do_GET(self):
        self.server.requests.append(("GET", unquote(self.path)))
        if self.server.redirect:
            self.send_response(302)
            self.send_header("Location", "/not-allowed")
            self.end_headers()
            return
        image = BytesIO()
        Image.new("RGB", (200, 280), "pink").save(image, "PNG")
        self.reply(200, image.getvalue())


def fixture():
    dav = ThreadingHTTPServer(("127.0.0.1", 0), DAVHandler)
    dav.requests = []
    dav.offline = dav.invalid = dav.redirect = None
    dav.tree = {"/dav/": ["115/", "夸克/", "阿里云盘/", "百度网盘/"],
                "/dav/115/": ["图册 01/", ".hidden/", "skip/"],
                "/dav/115/图册 01/": ["10.png", "2.png", "note.txt", "book.zip"],
                "/dav/夸克/": ["1.png"], "/dav/阿里云盘/": ["a.png"], "/dav/百度网盘/": ["b.png"]}
    threading.Thread(target=dav.serve_forever, kwargs={"poll_interval": .05}, daemon=True).start()
    return dav


class CloudTest(unittest.TestCase):
    def setUp(self):
        self.dav = fixture()
        self.addCleanup(self.dav.server_close)
        self.addCleanup(self.dav.shutdown)
        scratch = ROOT / "work" / "webdav-tests"
        scratch.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "media").mkdir()
        self.app = Library(self.root / "media", self.root / "data", "", 0)
        self.addCleanup(self.app.close)
        self.app.transcoding.auto_start = self.app.image_search.auto_start = False
        self.config = dict(action="save", name="家里的网盘", url=f"http://127.0.0.1:{self.dav.server_port}/dav/",
                           username="reader", password="test-only")

    def wait(self):
        until = time.monotonic() + 8
        while self.app.scanning and time.monotonic() < until:
            time.sleep(.02)
        self.assertFalse(self.app.scanning)
        return self.app.listing()["books"]

    def create(self, **kwargs):
        path = self.app.webdav.manage(self.config)["path"]
        return self.app.save_library(dict(name="远程相册", media_type="photo", path=path + "/115",
                                          exclude_rules=["skip/"], **kwargs))["library"]["id"]

    def test_list_scan_read_and_retain_on_error(self):
        result = self.app.webdav.manage({**self.config, "action": "test"})
        self.assertEqual(result["folders"], 4)
        self.assertEqual(self.app.webdav.names(), [])
        lib = self.create(incremental_scan=True)
        books = self.wait()
        self.assertEqual(len(books), 1)
        book = books[0]
        self.assertEqual((book["title"], book["page_count"]), ("图册 01", 2))
        self.assertEqual(self.app._incremental_routes(), {})
        self.assertFalse(any(method == "GET" for method, _ in self.dav.requests))
        self.assertEqual(len(self.app.directories(result["path"])["directories"]), 4)
        data, mime, _ = self.app.image(book["id"], 0)
        self.assertTrue(data.startswith(b"\x89PNG"))
        self.assertEqual(mime, "image/png")
        self.assertEqual(self.dav.requests[-1], ("GET", "/dav/115/图册 01/2.png"))
        self.assertEqual(self.app.cover(book["id"])[1], "image/jpeg")
        num = len(self.dav.requests)
        self.app.cover(book["id"])
        self.assertEqual(len(self.dav.requests), num)
        for path in ("/dav/115/", "/dav/115/图册 01/"):
            self.dav.offline = path
            self.app.start_scan(lib)
            self.assertEqual(self.wait()[0]["id"], book["id"])
        self.dav.offline = None
        self.dav.tree["/dav/115/"] = []
        self.app.start_scan(lib)
        self.assertEqual(self.wait()[0]["id"], book["id"])
        self.assertTrue(self.app.libraries()["libraries"][0]["errors"])

    def test_mixed_sources_metadata_and_permissions(self):
        self.app.register({"username": "owner", "password": "test-owner-password"}, "fixture")
        child = self.app.save_user({"username": "child", "password": "test-child-password", "library_ids": []})["user"]
        local = self.root / "media" / "local"
        local.mkdir()
        Image.new("RGB", (30, 40)).save(local / "1.png")
        root = self.app.webdav.manage(self.config)["path"]
        paths = [str(local), root + "/百度网盘", root + "/夸克", root + "/阿里云盘"]
        lib = self.app.save_library(dict(name="杂志", paths=paths, media_type="magazine"))["library"]["id"]
        books = self.wait()
        self.assertEqual(len(books), 4)
        book = next(b for b in books if b["format"] == "webdav")
        self.app.save_book_metadata(book["id"], {"title": "New title"})
        self.app.start_scan(lib)
        self.wait()
        self.assertEqual(self.app.book(book["id"])["title"], "New title")
        with self.app.acting_as(child["id"]):
            self.assertEqual(self.app.listing()["books"], [])
            for fn in (self.app.webdav.names, self.app.webdav.inventory,
                       lambda: self.app.webdav.inventory(details=True),
                       lambda: self.app.webdav.manage({"action": "check", "id": self.config["name"]}),
                       lambda: self.app.directories(root),
                       lambda: self.app.webdav.manage(self.config), lambda: self.app.image(book["id"], 0)):
                with self.assertRaises(ReaderError):
                    fn()

    def test_manual_cloud_schedule_and_watcher_overflow_leave_cloud_alone(self):
        lib = self.create(incremental_scan=True)
        book = self.wait()[0]
        self.dav.requests.clear()
        self.assertFalse(self.app.start_scan(automatic=True))
        self.assertFalse(self.app.start_scan(automatic=True, cloud_only=True))
        self.assertEqual(self.dav.requests, [])
        self.assertFalse(self.app.library_covers.webdav_queue)
        remote = "dav://" + self.config["name"] + "/115"
        local = self.app.root / "Local"
        local.mkdir()
        Image.new("RGB", (40, 50)).save(local / "1.png")
        self.app.save_library({"paths": [remote, str(local)]}, lib)
        self.assertEqual(len(self.wait()), 2)
        self.dav.requests.clear()
        Image.new("RGB", (40, 50)).save(local / "2.png")
        self.assertTrue(self.app.start_scan(automatic=True))
        books = self.wait()
        self.assertEqual(next(b for b in books if b["format"] == "folder")["page_count"], 2)
        self.assertTrue(any(b["id"] == book["id"] for b in books))
        self.app._queue_incremental_scan(lib, self.app._library_config(lib)["revision"], None)
        self.assertEqual(len(self.wait()), 2)
        self.assertEqual(self.dav.requests, [])
        self.app.start_scan(lib)
        self.wait()
        self.assertTrue(self.dav.requests)

    def test_independent_cloud_deadline_preserves_local_books_and_scan_errors(self):
        lib = self.create(webdav_scan_interval=3600)
        self.wait()
        local = self.app.root / "杂志"
        local.mkdir()
        Image.new("RGB", (40, 50)).save(local / "1.png")
        remote = "dav://" + self.config["name"] + "/115"
        config = self.app.save_library({"paths": [remote, str(local)]}, lib)["library"]
        self.assertEqual(config["webdav_scan_interval"], 3600)
        self.assertEqual(len(self.wait()), 2)
        self.dav.requests.clear()
        self.assertFalse(self.app.start_scan(automatic=True, cloud_only=True))
        self.app.start_scan(automatic=True)
        self.wait()
        self.assertEqual(self.dav.requests, [])
        with closing(self.app.connect()) as db, db:
            db.execute("UPDATE media_libraries SET webdav_last_scan=0 WHERE id=?", (lib,))
        self.dav.offline = "/dav/115/"
        with patch.object(self.app, "_directory_path", side_effect=AssertionError("Local root was scanned")):
            self.assertTrue(self.app.start_scan(automatic=True, cloud_only=True))
            self.assertEqual(len(self.wait()), 2)
        self.assertTrue(self.dav.requests)
        self.assertFalse(self.app.start_scan(automatic=True, cloud_only=True))
        self.app.start_scan(automatic=True)
        self.wait()
        self.assertTrue(self.app.libraries()["libraries"][0]["errors"])
        self.dav.offline = None
        self.app.save_library({"webdav_scan_interval": -1}, lib)
        self.wait()
        self.dav.requests.clear()
        self.assertTrue(self.app.start_scan(automatic=True))
        self.wait()
        self.assertTrue(self.dav.requests)
        self.assertFalse(self.app.libraries()["libraries"][0]["errors"])
        for invalid in ({"webdav_scan_interval": 1}, {"webdav_scan_interval": False},
                        {"webdav_scan_interval": "0"}, {"webdav_precache": "false"}):
            with self.assertRaises(ReaderError):
                self.app.save_library(invalid, lib)

    def test_persistent_cover_uses_selected_page_and_survives_restart(self):
        lib = self.create()
        first = self.wait()[0]
        original = self.app.cover(first["id"])
        self.dav.tree["/dav/115/图册 01/"].append("11.png")
        self.app.start_scan(lib)
        after = self.wait()[0]
        self.assertEqual(after["page_count"], 3)
        self.assertEqual(after["cover_version"], first["cover_version"])
        self.app.close()
        self.app = Library(self.root / "media", self.root / "data", "", 0)
        self.addCleanup(self.app.close)
        self.app.transcoding.auto_start = self.app.image_search.auto_start = False
        with patch.object(self.app.webdav, "read", side_effect=AssertionError("Offline")):
            self.assertEqual(self.app.cover(first["id"]), original)
        self.dav.tree["/dav/115/图册 01/"].insert(0, "1.png")
        self.app.start_scan(lib)
        changed = self.wait()[0]
        self.assertNotEqual(changed["cover_version"], first["cover_version"])
        self.app.cover(first["id"])
        self.assertEqual(self.dav.requests[-1], ("GET", "/dav/115/图册 01/1.png"))
        self.assertEqual(len(list(self.app.covers.glob("*.jpg"))), 1)

    def test_upgrade_keeps_legacy_schedule_and_migrates_existing_cover_offline(self):
        lib = self.create()
        book = self.wait()[0]
        with closing(self.app.connect()) as db, db:
            db.execute("UPDATE books SET webdav_versions=''")
        thumbnail = self.app.cover(book["id"])
        self.app.close()
        with closing(sqlite3.connect(self.app.database)) as db, db:
            db.execute("DROP TRIGGER catalog_revision_books_update")
            db.execute("DROP TRIGGER catalog_revision_media_libraries_update")
            db.execute("ALTER TABLE books DROP COLUMN webdav_versions")
            for name in ("webdav_scan_interval", "webdav_last_scan", "webdav_precache"):
                db.execute(f"ALTER TABLE media_libraries DROP COLUMN {name}")
            db.execute("PRAGMA user_version=2")
        self.app = Library(self.root / "media", self.root / "data", "", 0)
        self.addCleanup(self.app.close)
        self.app.transcoding.auto_start = self.app.image_search.auto_start = False
        self.assertTrue(self.app.migration_backup.is_file())
        self.assertEqual(self.app._library_config(lib)["webdav_scan_interval"], -1)
        self.assertTrue(self.app.start_scan(automatic=True))
        self.wait()
        with patch.object(self.app.webdav, "read", side_effect=AssertionError("Unexpected re-download")):
            self.assertEqual(self.app.cover(book["id"]), thumbnail)

    def test_preload_opt_in_covers_all_books_and_clear_cancels_pending(self):
        self.dav.tree["/dav/115/"] = [str(n) + "/" for n in range(6)]
        for n in range(6):
            self.dav.tree[f"/dav/115/{n}/"] = ["a.png", "b.png"]
        lib = self.create(webdav_precache=True)
        books = self.wait()
        self.assertEqual(len(books), 6)
        manager = self.app.library_covers
        self.assertIn(lib, manager.webdav_queue)
        self.assertFalse(any(method == "GET" for method, _ in self.dav.requests))
        for _ in range(12):
            if not manager.run_once() and not manager._precache_one():
                break
        self.assertFalse(manager.webdav_queue)
        downloads = [path for method, path in self.dav.requests if method == "GET"]
        self.assertEqual(len(downloads), 6)
        self.assertTrue(all(path.endswith("/a.png") for path in downloads))
        self.app.start_scan(lib)
        self.wait()
        self.assertIn(lib, manager.webdav_queue)
        self.app.cache_manager.clear({"kind": "covers", "confirm": True})
        self.assertFalse(manager.webdav_queue)
        self.assertFalse(list(self.app.covers.glob("*.jpg")))

    def test_concurrent_cover_requests_share_one_download(self):
        self.create()
        book = self.wait()[0]
        gate = threading.Barrier(4)
        def fetch(_):
            gate.wait(3)
            return self.app.cover(book["id"])
        with ThreadPoolExecutor(max_workers=4) as pool:
            covers = list(pool.map(fetch, range(4)))
        self.assertEqual(len(set(covers)), 1)
        self.assertEqual(sum(method == "GET" for method, _ in self.dav.requests), 1)

    def test_storage_inventory_and_reconnect(self):
        store = self.app.webdav
        key = self.config["name"]
        self.create()
        self.wait()
        self.dav.requests.clear()
        self.assertEqual(store.inventory(), {"sources": [{"id": key, "name": key}], "connections": [key]})
        info = store.inventory(details=True)
        self.assertEqual(self.dav.requests, [])
        self.assertEqual(info["local"], [{"path": str(self.app.root)}])
        source, = info["sources"]
        self.assertEqual(source["url"], self.config["url"])
        self.assertEqual(source["username"], "reader")
        self.assertEqual(source["libraries"], ["远程相册"])
        self.assertNotIn("password", source)
        self.assertNotIn("test-only", json.dumps(info))
        check = dict(action="check", id=key, revision=source["revision"])
        self.dav.offline = "/dav/"
        with self.assertRaises(ReaderError):
            store.manage(check)
        self.dav.offline = None
        self.assertEqual(store.manage(check), {"folders": 4})
        self.app.root.rmdir()
        self.assertTrue(store.inventory(details=True)["local"][0]["error"])

    def test_rename_preserves_library_and_edit_cannot_overwrite_newer_config(self):
        store = self.app.webdav
        key = self.config["name"]
        lib = self.create()
        book = self.wait()[0]
        source, = store.inventory(details=True)["sources"]
        update = dict(self.config, id=key, name="改名后的网盘", revision=source["revision"],
                      action="update", password="")
        self.assertEqual(store.manage(dict(update, action="test"))["folders"], 4)
        self.assertEqual(store.inventory(details=True)["sources"], [source])
        self.assertEqual(store.manage(update)["path"], "dav://" + key)
        for action in ("update", "check"):
            with self.assertRaisesRegex(ReaderError, "已发生变化"):
                store.manage(dict(update, action=action))
        with self.assertRaisesRegex(ReaderError, "正在使用"):
            store.manage({"action": "remove", "id": key})
        renamed, = store.inventory(details=True)["sources"]
        self.assertEqual(renamed["name"], update["name"])
        self.assertEqual(renamed["id"], key)
        self.assertNotEqual(renamed["revision"], source["revision"])
        self.assertNotEqual(store.manage(self.config)["path"], "dav://" + key)
        with self.assertRaisesRegex(ReaderError, "已.*存在"):
            store.manage(dict(self.config, name=renamed["name"]))
        self.app.start_scan(lib)
        self.assertEqual(self.wait()[0]["id"], book["id"])
        self.assertEqual(self.app.image(book["id"], 0)[1], "image/png")

    def test_edit_revalidates_destination_before_replacing_stored_login(self):
        store = self.app.webdav
        self.create()
        self.wait()
        source, = store.inventory(details=True)["sources"]
        update = dict(self.config, id=source["id"], action="update", revision=source["revision"])
        self.dav.requests.clear()
        for field in ("url", "username"):
            for action in ("test", "update"):
                with self.assertRaisesRegex(ReaderError, "重新输入"):
                    store.manage({**update, field: update[field] + "new", "password": "", "action": action})
        self.assertFalse(self.dav.requests)
        with self.assertRaisesRegex(ReaderError, "拒绝访问"):
            store.manage(dict(update, password="wrong"))
        self.dav.tree["/new/"] = []
        alternate = dict(update, url=self.config["url"].replace("/dav/", "/new/"))
        with self.assertRaisesRegex(ReaderError, "正在使用的目录 /115"):
            store.manage(alternate)
        self.assertEqual(store.inventory(details=True)["sources"], [source])
        self.dav.tree["/new/115/"] = []
        store.manage(alternate)
        self.assertEqual(store.inventory(details=True)["sources"][0]["url"], alternate["url"])

    def test_legacy_connection_can_be_updated_and_stale_delete_is_blocked(self):
        store = self.app.webdav
        key = self.config["name"]
        config = {k: self.config[k] for k in ("name", "url", "username", "password")}
        blob = store._vault(create=True).encrypt(json.dumps(config).encode())
        with closing(self.app.connect()) as db, db:
            db.execute("INSERT INTO webdav_sources VALUES (?, ?)", (key, blob))
        source, = store.inventory(details=True)["sources"]
        self.assertEqual(source["name"], key)
        self.assertEqual(source["revision"], "")
        store.manage(dict(self.config, action="update", id=key, revision="", name="新名称", password=""))
        with self.assertRaisesRegex(ReaderError, "已发生变化"):
            store.manage(dict(action="remove", id=key, revision=""))
        current, = store.inventory(details=True)["sources"]
        store.manage(dict(action="remove", id=key, revision=current["revision"]))
        self.assertEqual(store.inventory()["sources"], [])

    def test_no_credentials_disclosed_or_followed(self):
        self.create()
        book = self.wait()[0]
        with closing(self.app.connect()) as conn:
            stored = conn.execute("SELECT config FROM webdav_sources").fetchone()[0]
            self.assertNotIn(b"test-only", stored)
        self.assertNotIn("test-only", json.dumps([self.app.webdav.names(), self.app.libraries(), book]))
        with self.assertRaises(ReaderError):
            self.app.webdav.manage({"action": "remove", "name": self.config["name"]})
        self.dav.redirect = True
        with self.assertRaisesRegex(ReaderError, "跳转"):
            self.app.image(book["id"], 1)
        self.assertNotIn(("GET", "/not-allowed"), self.dav.requests)

    def test_slow_remote_cover_does_not_block_local_work(self):
        self.create()
        book = self.wait()[0]
        entered, resume = threading.Event(), threading.Event()
        read = self.app.webdav.read
        results = []

        def slow(*args):
            entered.set()
            resume.wait(5)
            return read(*args)

        with patch.object(self.app.webdav, "read", slow):
            thread = threading.Thread(target=lambda: results.append(self.app.cover(book["id"])))
            thread.start()
            try:
                self.assertTrue(entered.wait(3))
                self.assertTrue(self.app.cover_lock.acquire(timeout=.5))
                self.app.cover_lock.release()
            finally:
                resume.set()
                thread.join(5)
        self.assertEqual(results[0][1], "image/jpeg")

    def test_restart_and_removal_of_unused_connection(self):
        from webdav_storage import WebDAVStorage
        path = self.app.webdav.manage(self.config)["path"]
        reopened = WebDAVStorage(self.app, ReaderError)
        self.assertEqual(len(reopened.browse(path)["directories"]), 4)
        reopened.manage({"action": "remove", "name": self.config["name"]})
        self.assertEqual(self.app.webdav.names(), [])
        with self.assertRaises(ReaderError):
            self.app.directories(path)

    def test_invalid_paths_and_failed_tests_are_not_saved(self):
        for opts in [{"password": "incorrect"}, {"url": "file:///etc"}, {"url": self.config["url"] + "?key=a"},
                     {"url": self.config["url"] + "../"}, {"url": "http://169.254.169.254/"}]:
            with self.assertRaises(ReaderError):
                self.app.webdav.manage({**self.config, **opts})
        self.dav.invalid = b'<!DOCTYPE d><d:multistatus xmlns:d="DAV:"/>'
        with self.assertRaises(ReaderError):
            self.app.webdav.manage(self.config)
        self.assertEqual(self.app.webdav.names(), [])
        for path in ("dav://drive/../secret", "dav://drive/%2f", "dav://drive/a\\file"):
            with self.assertRaises(ReaderError):
                self.app.webdav.split(path)


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Windows GUI entry point; service, diagnostics and password recovery need no Tk."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import webbrowser

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# The frozen server also runs isolated image jobs. Dispatch before loading the
# launcher/runtime so a worker cannot start Tk or acquire the application lock.
if __name__ == "__main__" and sys.argv[1:2] == ["--pdf-worker"]:
    from pdf_reader import worker_main
    raise SystemExit(worker_main(sys.argv[2:]))
if __name__ == "__main__" and sys.argv[1:2] == ["--transcode-worker"]:
    from transcoding import worker_main
    raise SystemExit(worker_main(sys.argv[2:]))
if __name__ == "__main__" and sys.argv[1:2] == ["--image-search-worker"]:
    from image_search import worker_main
    raise SystemExit(worker_main(sys.argv[2:]))

from desktop.core import (LauncherConfig, LauncherError, SingleInstanceLock, check_update,
                          download_update, load_config, load_release_config, network_diagnostics,
                          save_config, security_entry_recovery_warnings, user_directory, verify_installer)
from desktop.runtime import ServerController, reset_security_entry_cli, resource_root, serve

APP_MUTEX = r"Local\GravelleLauncher-6589345A87B047CE942471F892240DF7"
PAGE = "#ffffff"
TEXT = "#242424"
MUTED = "#626262"
LINE = "#e7e7e7"
SUBTLE = "#f5f5f5"
ACCENT = "#cf407b"


def launcher_version() -> str:
    # The Windows build derives this resource from server.VERSION.
    if getattr(sys, "frozen", False):
        return (resource_root() / "desktop" / "version.txt").read_text(encoding="ascii").strip()
    from server import VERSION
    return VERSION


def rounded_control_surface(scale: float, fill: str, border: str, focus: str | None = None):
    """Draw a small antialiased surface for ttk's stretchable image element."""
    from PIL import Image, ImageDraw
    px = lambda value: max(1, round(value * scale))
    radius, edge = px(10), px(1)
    # Keep the rounded ends in the nine-slice border; only straight edges and
    # the center stretch when a translated label or window changes its width.
    slice_width = px(12)
    side, sample = slice_width * 2 + px(2), 4
    image = Image.new("RGBA", (side * sample, side * sample))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((0, 0, side * sample - 1, side * sample - 1),
                           radius=radius * sample, fill=fill, outline=border, width=edge * sample)
    if focus:
        inset = px(3) * sample
        draw.rounded_rectangle((inset, inset, side * sample - 1 - inset, side * sample - 1 - inset),
                               radius=max(sample, radius * sample - inset), outline=focus,
                               width=px(2) * sample)
    return image.resize((side, side), Image.Resampling.LANCZOS)


def launcher_window_metrics(screen_width: int, screen_height: int, scale: float) -> dict:
    """Keep a usable window inside the desktop, including high-DPI laptops."""
    scale = min(3.0, max(0.9, float(scale)))
    available_width = max(1, screen_width - round(min(48 * scale, screen_width * 0.08)))
    available_height = max(1, screen_height - round(min(88 * scale, screen_height * 0.12)))
    width = min(round(700 * scale), available_width)
    height = min(round(720 * scale), available_height)
    return {"width": width, "height": height, "min_width": min(round(520 * scale), width),
            "min_height": min(round(480 * scale), height), "scale": scale}


def enable_high_dpi() -> str:
    """Set DPI awareness before Tk exists; an installer manifest takes priority."""
    if os.name != "nt":
        return "not_windows"
    import ctypes
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    modern = getattr(user32, "SetProcessDpiAwarenessContext", None)
    if modern is not None:
        modern.argtypes = [ctypes.c_void_p]
        modern.restype = ctypes.c_bool
        if modern(ctypes.c_void_p(-4)):  # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
            return "per_monitor_v2"
        if ctypes.get_last_error() == 5:  # The executable manifest configured it.
            return "already_configured"
    try:
        shcore = ctypes.WinDLL("shcore", use_last_error=True)
        legacy = shcore.SetProcessDpiAwareness
        legacy.argtypes = [ctypes.c_int]
        legacy.restype = ctypes.c_long
        result = legacy(2)  # PROCESS_PER_MONITOR_DPI_AWARE
        if result == 0:
            return "per_monitor"
        if result in (-2147024891, 2147942405):  # E_ACCESSDENIED
            return "already_configured"
    except (OSError, AttributeError):
        pass
    fallback = getattr(user32, "SetProcessDPIAware", None)
    if fallback is not None and fallback():
        return "system_aware"
    return "unavailable"


class InstallerLaunchError(LauncherError):
    def __init__(self, message: str, lock_recovered: bool):
        super().__init__(message)
        self.lock_recovered = lock_recovered


def launch_verified_installer(path: Path, sha256: str, instance_lock: SingleInstanceLock, *, breakaway: bool = False):
    """Release Inno's AppMutex before starting it; recover the lock on failure."""
    if not verify_installer(path, sha256):
        raise LauncherError("安装程序校验失败，请重新下载。")
    options = {"creationflags": subprocess.CREATE_BREAKAWAY_FROM_JOB} if breakaway else {}
    try:
        instance_lock.release()
        return subprocess.Popen([str(path)], shell=False, **options)
    except OSError as error:
        try:
            recovered = instance_lock.acquire()
        except (OSError, LauncherError):
            recovered = False
        raise InstallerLaunchError("无法打开安装程序：" + str(error), recovered) from error


def _restore_child_stdio():
    """PyInstaller --windowed clears Python streams even for inherited pipes."""
    if os.name != "nt":
        return
    import ctypes
    import msvcrt
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetStdHandle.argtypes = [ctypes.c_ulong]
    kernel.GetStdHandle.restype = ctypes.c_void_p
    for name, handle_id, mode, flags in (("stdin", -10, "r", os.O_RDONLY),
                                         ("stdout", -11, "w", os.O_WRONLY),
                                         ("stderr", -12, "w", os.O_WRONLY)):
        if getattr(sys, name) is None:
            handle = kernel.GetStdHandle(handle_id & 0xffffffff)
            if not handle or handle == ctypes.c_void_p(-1).value:
                raise LauncherError("启动器未收到服务控制管道。")
            fd = msvcrt.open_osfhandle(handle, flags | os.O_BINARY)
            setattr(sys, name, os.fdopen(fd, mode, encoding="utf-8", buffering=1))


class LauncherWindow:
    def __init__(self, root, config_path: Path, storage: Path, instance_lock: SingleInstanceLock):
        import tkinter as tk
        from tkinter import ttk
        self.tk = tk
        self.ttk = ttk
        self.root = root
        self.config_path = config_path
        self.storage = storage
        self.instance_lock = instance_lock
        self.controller = ServerController(storage / "data", storage / "logs" / "server.log")
        self.events = queue.Queue()
        self.busy = False
        self.closing = False
        self.release = None
        self.downloaded = None
        self.release_config = None
        self.version = launcher_version()
        configuration_error = None
        try:
            config = load_config(config_path)
        except LauncherError as error:
            config = LauncherConfig()
            configuration_error = str(error)
        self.library_values = [tk.StringVar(value=path) for path in config.library_paths]
        self.folder_widgets = []
        self.port = tk.StringVar(value=str(config.port))
        self.share_port = tk.StringVar(value=str(config.share_port))
        self.https_port = tk.StringVar(value=str(config.https_port))
        self.lan = tk.BooleanVar(value=config.lan_enabled)
        self.status = tk.StringVar(value=configuration_error or "选择写真根文件夹，点击启动后在浏览器阅读。")
        self.addresses = tk.StringVar(value=config.local_url)
        self.update_status = tk.StringVar(value="正在检查更新…")
        root.title("Gravelle 启动器")
        try:
            display_scale = float(root.tk.call("tk", "scaling")) / (96 / 72)
        except (tk.TclError, ValueError, TypeError):
            display_scale = 1.0
        metrics = launcher_window_metrics(root.winfo_screenwidth(), root.winfo_screenheight(), display_scale)
        self.ui_scale = metrics["scale"]
        self.initial_width = metrics["width"]
        root.geometry(f"{metrics['width']}x{metrics['height']}")
        root.minsize(metrics["min_width"], metrics["min_height"])
        root.configure(background=PAGE)
        root.protocol("WM_DELETE_WINDOW", self.request_exit)
        self._build()

    def show(self):
        root = self.root
        root.deiconify()
        root.after(100, self._poll)
        root.after_idle(self._worker, "update", self._check_update)

    def _build(self):
        tk = self.tk
        ttk = self.ttk
        px = lambda value: max(1, round(value * self.ui_scale))
        style = ttk.Style(self.root)
        style.theme_use("clam")
        style.configure("TFrame", background=PAGE)
        style.configure("TLabel", background=PAGE, foreground=TEXT, font=("Microsoft YaHei UI", 10))
        style.configure("Field.TLabel", font=("Microsoft YaHei UI", 11, "bold"))
        style.configure("Muted.TLabel", foreground=MUTED, font=("Microsoft YaHei UI", 9))
        style.configure("Address.TLabel", font=("Segoe UI", 10), padding=(px(12), px(9)))
        style.configure("BrandFallback.TLabel", foreground=ACCENT, font=("Georgia", 24))
        self._configure_control_styles(style)
        style.configure("TCheckbutton", background=PAGE, foreground=TEXT, indicatorbackground=PAGE,
                        indicatorforeground=TEXT, upperbordercolor="#8a8a8a", lowerbordercolor="#8a8a8a",
                        indicatorsize=px(14), indicatormargin=(0, 0, px(6), 0),
                        focuscolor="#888888", font=("Microsoft YaHei UI", 10), padding=(0, px(3)))
        style.map("TCheckbutton", background=[("active", PAGE)], foreground=[("disabled", "#858585")],
                  indicatorbackground=[("pressed", SUBTLE), ("selected", SUBTLE)])
        style.layout("Launcher.Vertical.TScrollbar", [
            ("Vertical.Scrollbar.trough", {"sticky": "ns", "children": [
                ("Vertical.Scrollbar.thumb", {"sticky": "nsew"})]})])
        style.configure("Launcher.Vertical.TScrollbar", background="#dcdcdc", troughcolor=PAGE,
                        bordercolor=PAGE, lightcolor="#dcdcdc", darkcolor="#dcdcdc",
                        arrowsize=px(8), gripcount=0)

        self.root.columnconfigure(0, weight=1)
        self.root.rowconfigure(1, weight=1)
        header = self.header = ttk.Frame(self.root, padding=(px(28), px(14), px(28), 0))
        header.grid(row=0, column=0, sticky="ew")
        header.columnconfigure(0, weight=1)
        try:
            from PIL import Image, ImageTk
            with Image.open(resource_root() / "desktop" / "assets" / "gravelle-wordmark.png") as image:
                logo_width = px(144)
                logo_height = round(image.height * logo_width / image.width)
                self.wordmark_image = ImageTk.PhotoImage(image.resize((logo_width, logo_height), Image.Resampling.LANCZOS))
            ttk.Label(header, image=self.wordmark_image).grid(row=0, column=0, sticky="w")
        except (ImportError, OSError):
            ttk.Label(header, text="Gravelle", style="BrandFallback.TLabel").grid(row=0, column=0, sticky="w")
        version_actions = ttk.Frame(header)
        version_actions.grid(row=0, column=1, sticky="e", padx=(px(18), 0))
        self.version_label = ttk.Label(version_actions, text=f"v{self.version}", style="Muted.TLabel")
        self.version_label.grid(row=0, column=0, sticky="e")
        self.update_button = ttk.Button(version_actions, text="检查更新", style="Compact.TButton", command=self.update_action)
        self.update_button.grid(row=0, column=1, sticky="e", padx=(px(12), 0))
        self.update_label = ttk.Label(header, textvariable=self.update_status, style="Muted.TLabel",
                                      wraplength=px(600), justify="left")
        self.update_label.grid(row=1, column=0, columnspan=2, sticky="ew", pady=(0, px(12)))
        tk.Frame(header, background=LINE, height=px(1)).grid(row=2, column=0, columnspan=2, sticky="ew")
        header.bind("<Configure>", lambda event: self._wrap_labels((self.update_label, max(px(100), event.width - px(56)))))

        body = ttk.Frame(self.root, padding=(px(28), 0, px(16), 0))
        body.grid(row=1, column=0, sticky="nsew")
        body.rowconfigure(0, weight=1)
        body.columnconfigure(0, weight=1)
        self.body_canvas = tk.Canvas(body, background=PAGE, highlightthickness=0, borderwidth=0,
                                     height=px(300), yscrollincrement=1)
        self.body_canvas.grid(row=0, column=0, sticky="nsew")
        self._attach_scrollbar(body, self.body_canvas)
        self.body_content = ttk.Frame(self.body_canvas, padding=(0, px(14), 0, px(16)))
        initial_body_width = max(px(100), self.initial_width - px(28) - px(16) - px(14))
        body_window = self.body_canvas.create_window(
            0, 0, anchor="nw", window=self.body_content, width=initial_body_width)
        self.body_content.columnconfigure(0, weight=1)
        self._track_scroll_region(self.body_canvas, self.body_content)

        folders = ttk.Frame(self.body_content)
        folders.grid(row=0, column=0, sticky="ew")
        folders.columnconfigure(0, weight=1)
        ttk.Label(folders, text="写真根文件夹", style="Field.TLabel").grid(row=0, column=0, sticky="w")
        self.add_folder_button = ttk.Button(folders, text="＋ 添加文件夹", style="Compact.TButton", command=self.add_folder)
        self.add_folder_button.grid(row=0, column=1, sticky="e", padx=(px(12), 0))
        self.folder_list = ttk.Frame(folders)
        self.folder_list.grid(row=1, column=0, columnspan=2, sticky="ew", pady=(px(8), 0))
        self.folder_list.columnconfigure(0, weight=1)
        self._render_folders()
        tk.Frame(self.body_content, background=LINE, height=px(1)).grid(row=1, column=0, sticky="ew", pady=px(14))
        network = ttk.Frame(self.body_content)
        network.grid(row=2, column=0, sticky="ew")
        network.columnconfigure(0, weight=1)
        ttk.Label(network, text="访问设置", style="Field.TLabel").grid(row=0, column=0, sticky="w")
        self.diagnose_button = ttk.Button(network, text="检查目录与网络", style="Compact.TButton", command=self.diagnose)
        self.diagnose_button.grid(row=0, column=1, sticky="e")
        ports = ttk.Frame(network)
        ports.grid(row=1, column=0, columnspan=2, sticky="ew", pady=(px(8), 0))

        def port_field(column, label, value):
            ports.columnconfigure(column, weight=1, uniform="ports")
            field = ttk.Frame(ports)
            field.grid(row=0, column=column, sticky="ew", padx=(0, px(12) if column < 2 else 0))
            field.columnconfigure(0, weight=1)
            ttk.Label(field, text=label).grid(row=0, column=0, sticky="w", pady=(0, px(5)))
            entry = ttk.Entry(field, textvariable=value, width=8, font=("Segoe UI", 10))
            entry.grid(row=1, column=0, sticky="ew")
            return entry

        self.port_entry = port_field(0, "服务端口", self.port)
        self.share_port_entry = port_field(1, "分享端口", self.share_port)
        self.https_port_entry = port_field(2, "HTTPS 端口", self.https_port)
        self.lan_check = ttk.Checkbutton(network, text="允许局域网访问", variable=self.lan)
        self.lan_check.grid(row=2, column=0, columnspan=2, sticky="w", pady=(px(8), 0))
        self.network_hint = ttk.Label(network, text="在网页网络设置中开启 HTTPS 或独立分享端口。",
                                      style="Muted.TLabel", justify="left")
        self.network_hint.grid(row=3, column=0, columnspan=2, sticky="ew", pady=(px(3), 0))

        tk.Frame(self.body_content, background=LINE, height=px(1)).grid(row=3, column=0, sticky="ew", pady=px(14))
        status_card = ttk.Frame(self.body_content)
        status_card.grid(row=4, column=0, sticky="ew")
        status_card.columnconfigure(0, weight=1)
        ttk.Label(status_card, text="服务与数据", style="Field.TLabel").grid(
            row=0, column=0, sticky="w", pady=(0, px(8)))
        ttk.Label(status_card, text="访问地址").grid(row=1, column=0, sticky="w", pady=(0, px(5)))
        self.address_label = ttk.Label(status_card, textvariable=self.addresses, style="Address.TLabel", wraplength=px(500), justify="left")
        self.address_label.grid(row=2, column=0, sticky="ew", pady=(0, px(8)))
        self.storage_label = ttk.Label(status_card, text="账户、封面与阅读记录保存在当前用户的资料目录。",
                                       style="Muted.TLabel", wraplength=px(500), justify="left")
        self.storage_label.grid(row=3, column=0, sticky="ew")
        recovery = ttk.Frame(status_card)
        recovery.grid(row=4, column=0, sticky="w", pady=(px(10), 0))
        self.reset_password_button = ttk.Button(recovery, text="重置管理员密码", style="Compact.TButton", command=self.reset_password)
        self.reset_password_button.grid(row=0, column=0, padx=(0, px(8)))
        self.reset_entry_button = ttk.Button(recovery, text="关闭安全入口", style="Compact.TButton", command=self.reset_security_entry)
        self.reset_entry_button.grid(row=0, column=1)

        def wrap_body(width):
            wrap = max(px(100), width)
            self._wrap_labels((self.address_label, wrap - px(24)),
                              (self.storage_label, wrap), (self.network_hint, wrap))

        def resize_body(event):
            if event.width != int(float(self.body_canvas.itemcget(body_window, "width"))):
                self.body_canvas.itemconfigure(body_window, width=event.width)
                wrap_body(event.width)

        wrap_body(initial_body_width)
        self.body_canvas.bind("<Configure>", resize_body)
        self.root.bind("<MouseWheel>", self._scroll_body, add="+")
        self.root.bind("<FocusIn>", self._reveal_body_focus, add="+")

        footer = ttk.Frame(self.root, padding=(px(28), 0, px(28), px(14)))
        footer.grid(row=2, column=0, sticky="ew")
        footer.columnconfigure(0, weight=1)
        tk.Frame(footer, background=LINE, height=px(1)).grid(row=0, column=0, sticky="ew")
        self.status_label = ttk.Label(footer, textvariable=self.status, style="Muted.TLabel",
                                      wraplength=px(500), justify="left")
        self.status_label.grid(row=1, column=0, sticky="ew", pady=(px(8), px(10)))
        footer.bind("<Configure>", lambda event: self._wrap_labels((self.status_label, max(px(100), event.width - px(56)))))
        actions = ttk.Frame(footer)
        actions.grid(row=2, column=0, sticky="ew")
        actions.columnconfigure(0, weight=1)
        self.start_button = ttk.Button(actions, text="启动阅读器", style="Accent.TButton", command=self.start)
        self.start_button.grid(row=0, column=0, sticky="ew")
        self.browser_button = ttk.Button(actions, text="打开网页", command=self.open_browser, state="disabled")
        self.browser_button.grid(row=0, column=1, padx=(px(10), 0))
        self.stop_button = ttk.Button(actions, text="停止", command=self.stop, state="disabled")
        self.stop_button.grid(row=0, column=2, padx=(px(10), 0))
        self._configure_button_cursors(self.root)
        try:
            from PIL import Image, ImageTk
            with Image.open(resource_root() / "static" / "gravelle-icon.png") as image:
                self.window_icon = ImageTk.PhotoImage(image.resize((64, 64), Image.Resampling.LANCZOS))
            self.root.iconphoto(True, self.window_icon)
        except (ImportError, OSError):
            pass

    @staticmethod
    def _wrap_labels(*labels):
        for label, width in labels:
            if label.winfo_pixels(label.cget("wraplength") or 0) != width:
                label.configure(wraplength=width)

    @staticmethod
    def _track_scroll_region(canvas, content):
        size = None

        def update_region(event):
            nonlocal size
            # Tk also sends Configure when scrolling moves the embedded frame.
            extent = (event.width, event.height)
            if extent != size:
                size = extent
                canvas.configure(scrollregion=(0, 0, *extent))
        content.bind("<Configure>", update_region)

    def _attach_scrollbar(self, parent, canvas, row=0):
        px = lambda value: max(1, round(value * self.ui_scale))
        parent.columnconfigure(1, minsize=px(14))
        scrollbar = self.ttk.Scrollbar(parent, orient="vertical", style="Launcher.Vertical.TScrollbar",
                                       command=canvas.yview)
        scrollbar.grid(row=row, column=1, sticky="ns", padx=(px(6), 0))

        def update_scrollbar(start, end):
            visible = float(start) > 0 or float(end) < 1
            if visible:
                scrollbar.set(start, end)
            if visible != bool(scrollbar.winfo_manager()):
                if visible:
                    scrollbar.grid()
                else:
                    scrollbar.grid_remove()
        canvas.configure(yscrollcommand=update_scrollbar)

    def _scroll_body(self, event):
        canvas = self.body_canvas
        viewport = canvas.master
        if (canvas.winfo_rootx() <= event.x_root < viewport.winfo_rootx() + viewport.winfo_width()
                and canvas.winfo_rooty() <= event.y_root < canvas.winfo_rooty() + canvas.winfo_height()):
            return self._scroll_canvas(canvas, event.delta)
        return None

    def _scroll_canvas(self, canvas, delta):
        if delta and canvas.yview() != (0.0, 1.0):
            distance = max(1, round(abs(delta) * 54 * self.ui_scale / 120))
            canvas.yview_scroll(-distance if delta > 0 else distance, "units")
            return "break"
        return None

    def _reveal_body_focus(self, event):
        canvas = self.body_canvas
        widget = event.widget
        if not isinstance(widget, (self.ttk.Entry, self.ttk.Button, self.ttk.Checkbutton)):
            return
        if not str(widget).startswith(str(self.body_content) + "."):
            return
        margin = round(6 * self.ui_scale)
        top = widget.winfo_rooty() - canvas.winfo_rooty()
        bottom = top + widget.winfo_height()
        if top < margin:
            canvas.yview_scroll(top - margin, "units")
        elif bottom > canvas.winfo_height() - margin:
            canvas.yview_scroll(bottom - canvas.winfo_height() + margin, "units")

    def _configure_control_styles(self, style):
        """Use rounded artwork with standard Tk button and text editing behavior."""
        from PIL import ImageTk
        px = lambda value: max(1, round(value * self.ui_scale))
        style.configure("TButton", padding=(px(16), px(9)), font=("Microsoft YaHei UI", 10),
                        background=PAGE, foreground=TEXT, relief="flat", borderwidth=0)
        style.map("TButton", background=[], lightcolor=[], darkcolor=[], bordercolor=[],
                  foreground=[("disabled", "#828282")])
        style.configure("Compact.TButton", padding=(px(12), px(6)), font=("Microsoft YaHei UI", 9))
        style.configure("Folder.TButton", padding=(px(12), px(9)))
        style.configure("Remove.TButton", padding=(px(12), px(9)), foreground="#993657")
        style.configure("Accent.TButton", foreground=PAGE, font=("Microsoft YaHei UI", 10, "bold"))
        secondary = ((PAGE, "#d5d5d5"), ("#f3f3f3", "#bcbcbc"), ("#eaeaea", "#bcbcbc"))
        palettes = {
            "TButton": secondary,
            "Remove.TButton": ((PAGE, "#d5d5d5"), ("#fff3f7", "#e3bdcd"), ("#f9e5ed", "#d8b2c2")),
            "Accent.TButton": (("#ba3069", "#ba3069"), ("#a9285d", "#a9285d"), ("#94224f", "#94224f")),
        }
        self.control_images = []

        def surface(fill, border, focus=None):
            image = ImageTk.PhotoImage(rounded_control_surface(self.ui_scale, fill, border, focus), master=self.root)
            self.control_images.append(image)
            return image

        for name, colors in palettes.items():
            focus = PAGE if name == "Accent.TButton" else ACCENT
            element = f"Gravelle{id(self)}.{name}.surface"
            style.element_create(element, "image", surface(*colors[0]),
                                 ("disabled", surface(SUBTLE, LINE)),
                                 ("pressed", "focus", surface(*colors[2], focus)),
                                 ("active", "focus", surface(*colors[1], focus)),
                                 ("focus", surface(*colors[0], focus)),
                                 ("pressed", surface(*colors[2])), ("active", surface(*colors[1])),
                                 border=px(12), padding=0, sticky="nsew")
            style.layout(name, [(element, {"sticky": "nsew", "children": [
                ("Button.padding", {"sticky": "nsew", "children": [("Button.label", {"sticky": "nsew"})]})]})])

        entry = f"Gravelle{id(self)}.entry.surface"
        style.element_create(entry, "image", surface("#fafafa", "#d5d5d5"),
                             ("disabled", surface(SUBTLE, LINE)), ("focus", surface(PAGE, ACCENT)),
                             border=px(12), padding=0, sticky="nsew")
        style.layout("TEntry", [(entry, {"sticky": "nsew", "children": [
            ("Entry.padding", {"sticky": "nsew", "children": [("Entry.textarea", {"sticky": "nsew"})]})]})])
        style.configure("TEntry", background=PAGE, foreground=TEXT, padding=(px(12), px(9)),
                        insertcolor=TEXT, selectbackground="#f5d8e6", selectforeground=TEXT,
                        font=("Microsoft YaHei UI", 10))
        style.map("TEntry", foreground=[("disabled", "#737373")])

        address = f"Gravelle{id(self)}.address.surface"
        style.element_create(address, "image", surface(SUBTLE, LINE),
                             border=px(12), padding=0, sticky="nsew")
        style.layout("Address.TLabel", [(address, {"sticky": "nsew", "children": [
            ("Label.padding", {"sticky": "nsew", "children": [("Label.label", {"sticky": "nsew"})]})]})])

    def _worker(self, kind, action):
        def run():
            try:
                self.events.put((kind, True, action()))
            except Exception as error:
                self.events.put((kind, False, str(error)))
        threading.Thread(target=run, name="launcher-" + kind, daemon=True).start()

    def _configuration(self):
        try:
            port = int(self.port.get().strip())
            share_port = int(self.share_port.get().strip())
            https_value = self.https_port.get().strip()
            if not https_value.isascii() or not https_value.isdecimal():
                raise ValueError("Invalid HTTPS port")
            https_port = int(https_value)
        except ValueError as error:
            raise LauncherError("端口需要是 1 至 65535 之间的整数。") from error
        return LauncherConfig(port=port, share_port=share_port, https_port=https_port, lan_enabled=bool(self.lan.get()),
                              library_paths=tuple(value.get() for value in self.library_values)).validate()

    def _render_folders(self):
        px = lambda value: max(1, round(value * self.ui_scale))
        for widget in self.folder_list.winfo_children():
            widget.destroy()
        self.folder_widgets = []
        for index, value in enumerate(self.library_values):
            row = self.ttk.Frame(self.folder_list)
            row.grid(row=index, column=0, sticky="ew", pady=(0 if index == 0 else px(10), 0))
            row.columnconfigure(0, weight=1)
            entry = self.ttk.Entry(row, textvariable=value)
            entry.grid(row=0, column=0, sticky="ew")
            browse = self.ttk.Button(row, text="浏览", style="Folder.TButton", command=lambda current=index: self.choose_folder(current))
            browse.grid(row=0, column=1, padx=(px(8), 0))
            remove = self.ttk.Button(row, text="移除", style="Remove.TButton", command=lambda current=index: self.remove_folder(current))
            remove.grid(row=0, column=2, padx=(px(8), 0))
            if len(self.library_values) == 1:
                remove.configure(state="disabled")
            self.folder_widgets.extend((entry, browse, remove))
        self._configure_button_cursors(self.folder_list)

    def _configure_button_cursors(self, parent):
        """Make the enabled/disabled affordance agree with native ttk state."""
        for widget in parent.winfo_children():
            if isinstance(widget, self.ttk.Button):
                widget.configure(cursor="arrow" if widget.instate(["disabled"]) else "hand2")
                widget.bind("<Enter>", lambda event: event.widget.configure(
                    cursor="arrow" if event.widget.instate(["disabled"]) else "hand2"))
                # Windows ttk provides Space activation; make Enter agree with
                # it without adding a second mouse or Space handler.
                widget.bind("<Return>", self._invoke_focused_button)
            self._configure_button_cursors(widget)

    @staticmethod
    def _invoke_focused_button(event):
        if not event.widget.instate(["disabled"]):
            event.widget.invoke()
        return "break"

    def choose_folder(self, index=0):
        if self.busy or self.controller.running:
            return
        from tkinter import filedialog
        selected = filedialog.askdirectory(parent=self.root, title="选择写真根文件夹",
                                           initialdir=self.library_values[index].get(), mustexist=True)
        if selected:
            self.library_values[index].set(selected)

    def add_folder(self):
        if self.busy or self.controller.running:
            return
        if len(self.library_values) >= 20:
            self.status.set("写真根文件夹最多可以添加 20 个。")
            return
        from tkinter import filedialog
        selected = filedialog.askdirectory(parent=self.root, title="添加写真根文件夹",
                                           initialdir=self.library_values[-1].get(), mustexist=True)
        if selected:
            existing = set()
            for value in self.library_values:
                try:
                    if value.get().strip():
                        existing.add(os.path.normcase(str(Path(value.get()).expanduser().resolve())))
                except (OSError, ValueError):
                    # An unfinished typed path must not block the folder
                    # picker; full validation still runs before saving.
                    continue
            if os.path.normcase(str(Path(selected).resolve())) in existing:
                self.status.set("这个写真根文件夹已经在列表中。")
                return
            self.library_values.append(self.tk.StringVar(value=selected))
            self._render_folders()

    def remove_folder(self, index):
        if self.busy or self.controller.running or len(self.library_values) <= 1:
            return
        self.library_values.pop(index)
        self._render_folders()

    def _set_busy(self, value):
        self.busy = value
        running = self.controller.running
        for widget in (*self.folder_widgets, self.port_entry, self.share_port_entry, self.https_port_entry, self.lan_check, self.add_folder_button):
            widget.configure(state="disabled" if value or running else "normal")
        if len(self.library_values) == 1:
            self.folder_widgets[-1].configure(state="disabled")
        self.start_button.configure(state="disabled" if value or running else "normal")
        self.stop_button.configure(state="normal" if running and not value else "disabled")
        self.browser_button.configure(state="normal" if running and not value else "disabled")
        self.diagnose_button.configure(state="disabled" if value else "normal")
        self.reset_password_button.configure(state="disabled" if value else "normal")
        self.reset_entry_button.configure(state="disabled" if value else "normal")
        self._configure_button_cursors(self.root)

    def diagnose(self):
        if self.busy:
            return
        try:
            config = self.controller.config if self.controller.running else self._configuration()
        except LauncherError as error:
            self.status.set(str(error))
            return
        self.status.set("正在检查目录、端口与内网地址…")
        self._set_busy(True)
        self._worker("diagnose", lambda: network_diagnostics(config, self.controller.running, self.controller.data_path))

    def start(self):
        if self.busy or self.controller.running:
            return
        try:
            config = self._configuration()
            save_config(self.config_path, config)
        except (LauncherError, OSError) as error:
            self.status.set(str(error))
            return
        self.status.set("正在启动阅读器…")
        self._set_busy(True)
        self._worker("start", lambda: self.controller.start(config))

    def stop(self):
        if self.busy:
            return
        self.status.set("正在停止阅读器…")
        self._set_busy(True)
        self._worker("stop", self.controller.stop)

    def open_browser(self):
        if self.controller.running:
            try:
                webbrowser.open(self.controller.reader_url)
            except (LauncherError, OSError, RuntimeError) as error:
                self.status.set(str(error))

    def reset_security_entry(self):
        if self.busy or self.closing:
            return
        from tkinter import messagebox
        if not messagebox.askokcancel("关闭安全入口", "忘记安全入口时可在本机关闭。此操作会停止当前启动器管理的阅读器，备份配置并关闭安全入口，随后可重新启动。\n\n如果服务由其他程序启动，请先自行停止它。是否继续？", parent=self.root):
            return
        self.status.set("正在停止阅读器并关闭安全入口…")
        self._set_busy(True)
        self._worker("reset-entry", self.controller.reset_security_entry)

    def reset_password(self):
        if self.busy or self.closing:
            return
        from password_reset import PasswordResetError, validate_confirmation
        tk, ttk = self.tk, self.ttk
        px = lambda value: max(1, round(value * self.ui_scale))
        dialog = tk.Toplevel(self.root)
        dialog.title("重置管理员密码")
        dialog.transient(self.root)
        dialog.configure(background=PAGE)
        width = min(px(480), max(280, self.root.winfo_screenwidth() - px(48)))
        height = min(px(430), max(260, self.root.winfo_screenheight() - px(80)))
        x = max(0, min(self.root.winfo_rootx() + (self.root.winfo_width() - width) // 2,
                       self.root.winfo_screenwidth() - width))
        y = max(0, min(self.root.winfo_rooty() + (self.root.winfo_height() - height) // 2,
                       self.root.winfo_screenheight() - height))
        dialog.geometry(f"{width}x{height}+{x}+{y}")
        dialog.columnconfigure(0, weight=1)
        dialog.rowconfigure(1, weight=1)
        ttk.Label(dialog, text="重置管理员密码", style="Field.TLabel", padding=(px(22), px(18))).grid(
            row=0, column=0, columnspan=2, sticky="ew")
        canvas = tk.Canvas(dialog, background=PAGE, highlightthickness=0, borderwidth=0, yscrollincrement=1)
        canvas.grid(row=1, column=0, sticky="nsew")
        self._attach_scrollbar(dialog, canvas, row=1)
        body = ttk.Frame(canvas, padding=(px(22), 0, px(22), px(12)))
        body.columnconfigure(0, weight=1)
        body_window = canvas.create_window(0, 0, anchor="nw", window=body)
        explanation = ttk.Label(body, text="重置前会停止此启动器管理的服务，保存后需要重新登录。外部启动的服务请先手动停止。",
                                style="Muted.TLabel", justify="left", wraplength=width - px(60))
        explanation.grid(row=0, column=0, sticky="ew", pady=(0, px(18)))
        first, second, error_text = tk.StringVar(), tk.StringVar(), tk.StringVar()
        ttk.Label(body, text="新密码（8 至 256 个字符）").grid(row=1, column=0, sticky="w")
        first_entry = ttk.Entry(body, textvariable=first, show="●")
        first_entry.grid(row=2, column=0, sticky="ew", pady=(px(8), px(16)))
        ttk.Label(body, text="再次输入新密码").grid(row=3, column=0, sticky="w")
        second_entry = ttk.Entry(body, textvariable=second, show="●")
        second_entry.grid(row=4, column=0, sticky="ew", pady=(px(8), px(12)))
        validation = ttk.Label(body, textvariable=error_text, justify="left", wraplength=width - px(60))
        validation.grid(row=5, column=0, sticky="ew")
        self._track_scroll_region(canvas, body)
        def resize(event):
            if event.width != int(float(canvas.itemcget(body_window, "width"))):
                canvas.itemconfigure(body_window, width=event.width)
                wrap = max(px(100), event.width - px(44))
                self._wrap_labels((explanation, wrap), (validation, wrap))
        canvas.bind("<Configure>", resize)
        dialog.bind("<MouseWheel>", lambda event: self._scroll_canvas(canvas, event.delta))
        footer = ttk.Frame(dialog, padding=(px(22), px(14)))
        footer.grid(row=2, column=0, columnspan=2, sticky="ew")
        footer.columnconfigure(0, weight=1)
        def cancel():
            first.set("")
            second.set("")
            dialog.destroy()
        def save():
            password, confirmation = first.get(), second.get()
            try:
                validate_confirmation(password, confirmation)
            except PasswordResetError as error:
                error_text.set(str(error))
                canvas.yview_moveto(1)
                return
            cancel()
            self.status.set("正在停止服务、备份资料并重置管理员密码…")
            self._set_busy(True)
            self._worker("reset-password", lambda: self.controller.reset_admin_password(password, confirmation))
        ttk.Button(footer, text="取消", command=cancel).grid(row=0, column=1, padx=(0, px(10)))
        ttk.Button(footer, text="保存新密码", style="Accent.TButton", command=save).grid(row=0, column=2)
        self._configure_button_cursors(dialog)
        dialog.protocol("WM_DELETE_WINDOW", cancel)
        dialog.bind("<Escape>", lambda event: cancel())
        second_entry.bind("<Return>", lambda event: save())
        dialog.grab_set()
        first_entry.focus_set()
        return dialog

    def _check_update(self):
        self.release_config = load_release_config(resource_root())
        return check_update(self.release_config, self.version)

    def update_action(self):
        from tkinter import messagebox
        if self.closing:
            return
        if self.downloaded:
            if self.busy:
                self.update_status.set("请等待当前操作结束后安装更新。")
                return
            if not messagebox.askyesno("安装更新", "安装前将停止当前阅读器并退出启动器，账户和阅读记录会保留。继续安装吗？", parent=self.root):
                return
            if not verify_installer(Path(self.downloaded["path"]), self.downloaded["sha256"]):
                self.update_status.set("安装程序校验失败，请重新下载。")
                self.downloaded = None
                self.update_button.configure(text="下载更新")
                return
            self.closing = True
            self._set_busy(True)
            self.status.set("正在停止服务并启动安装程序…")
            self._worker("install", self.controller.stop)
        elif self.release and self.release.get("available"):
            self.update_button.configure(state="disabled", cursor="arrow")
            self.update_status.set("正在下载并校验安装程序…")
            self._worker("download", lambda: download_update(self.release_config, self.release, self.storage / "updates"))
        else:
            self.update_button.configure(state="disabled", cursor="arrow")
            self.update_status.set("正在检查更新…")
            self._worker("update", self._check_update)

    def request_exit(self):
        from tkinter import messagebox
        if self.closing:
            return
        if self.busy:
            self.status.set("操作进行中，请稍候再关闭窗口。")
            return
        if self.controller.running and not messagebox.askyesno("退出 Gravelle", "退出启动器会停止阅读器。是否退出？", parent=self.root):
            return
        self.closing = True
        self._set_busy(True)
        self._worker("exit", self.controller.stop)

    def _poll(self):
        try:
            while True:
                kind, success, value = self.events.get_nowait()
                if kind == "update":
                    self.release = value if success else None
                    self.update_status.set(value["message"] if success else str(value))
                    self.update_button.configure(text="下载更新" if success and value.get("available") else "检查更新", state="normal", cursor="hand2")
                elif kind == "download":
                    self.downloaded = value if success else None
                    self.update_status.set(f"版本 {value['version']} 已下载并通过 SHA-256 校验。" if success else str(value))
                    self.update_button.configure(text="安装更新" if success else "重试下载", state="normal", cursor="hand2")
                elif kind in ("exit", "install"):
                    if kind == "install" and not success:
                        self.closing = False
                        self._set_busy(False)
                        self.update_status.set("停止阅读器失败，尚未执行安装程序：" + str(value))
                        continue
                    if kind == "install" and success:
                        try:
                            launch_verified_installer(Path(self.downloaded["path"]), self.downloaded["sha256"], self.instance_lock)
                        except InstallerLaunchError as error:
                            if not error.lock_recovered:
                                from tkinter import messagebox
                                messagebox.showerror("安装更新", str(error) + "\n无法重新获取启动器实例锁，当前窗口将退出。请重新打开启动器。", parent=self.root)
                                self.root.destroy()
                                return
                            self.closing = False
                            self._set_busy(False)
                            self.update_status.set(str(error))
                            continue
                        except (OSError, LauncherError) as error:
                            self.closing = False
                            self._set_busy(False)
                            self.update_status.set("无法打开安装程序：" + str(error))
                            continue
                    self.instance_lock.release()
                    self.root.destroy()
                    return
                else:
                    self._set_busy(False)
                    if not success:
                        self.status.set(str(value))
                    elif kind == "start":
                        self.status.set("阅读器已启动。恢复此窗口可打开网页或停止服务。")
                        self.addresses.set(value)
                        self.open_browser()
                        self.root.iconify()
                        self._worker("diagnose", lambda: network_diagnostics(self.controller.config, True, self.controller.data_path))
                    elif kind == "stop":
                        self.status.set("阅读器已停止。")
                    elif kind == "reset-password":
                        from tkinter import messagebox
                        self.status.set("管理员密码已重置。启动阅读器后，请使用新密码重新登录。")
                        messagebox.showinfo("重置管理员密码", "管理员密码已重置，旧登录已退出。请启动阅读器并使用新密码登录。", parent=self.root)
                    elif kind == "reset-entry":
                        from tkinter import messagebox
                        self.status.set("安全入口已关闭。请重新启动阅读器。")
                        if self.controller.config is not None:
                            self.addresses.set(self.controller.config.local_url)
                        notice = "安全入口已关闭，原配置已备份。请重新启动阅读器。"
                        warnings = security_entry_recovery_warnings(value)
                        if warnings:
                            notice += "\n\n" + "\n".join(warnings)
                        messagebox.showinfo("关闭安全入口", notice, parent=self.root)
                    elif kind == "diagnose":
                        self.status.set(value["message"])
                        self.addresses.set("本机：" + value["local_url"] +
                                           ("\n局域网：" + "\n".join(value["lan_urls"]) if value["lan_urls"] else ""))
        except queue.Empty:
            pass
        if not self.busy and not self.closing and self.controller.process is not None and not self.controller.running:
            self.controller.stop()
            self._set_busy(False)
            self.status.set("阅读器已停止，请查看服务日志后重新启动。")
        self.root.after(100, self._poll)


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv[:1] == ["--restore-database-backup"]:
        _restore_child_stdio()
        from database_backup import main as restore_database_main
        return restore_database_main(argv[1:])
    if argv[:1] == ["--pdf-worker"]:
        from pdf_reader import worker_main
        return worker_main(argv[1:])
    if argv[:1] == ["--transcode-worker"]:
        from transcoding import worker_main
        return worker_main(argv[1:])
    if argv[:1] == ["--image-search-worker"]:
        from image_search import worker_main
        return worker_main(argv[1:])
    parser = argparse.ArgumentParser(description="Gravelle Windows launcher")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--serve", action="store_true")
    modes.add_argument("--diagnose", action="store_true")
    modes.add_argument("--reset-admin-password", action="store_true")
    modes.add_argument("--reset-security-entry", action="store_true")
    modes.add_argument("--launcher-bridge", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--managed-launcher-job", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--config", type=Path)
    parser.add_argument("--library", action="append", metavar="PATH", help="写真根文件夹，可重复指定")
    parser.add_argument("--data", type=Path)
    parser.add_argument("--host", choices=("127.0.0.1", "0.0.0.0"), default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--share-port", type=int)
    parser.add_argument("--https-port", type=int)
    parser.add_argument("--instance", default="")
    modes.add_argument("--version", action="store_true")
    arguments = parser.parse_args(argv)
    if arguments.managed_launcher_job and not arguments.launcher_bridge:
        parser.error("--managed-launcher-job requires --launcher-bridge")
    if arguments.launcher_bridge:
        from desktop.windows_bridge import run
        return run(arguments.config, launcher_version(), installer_breakaway=arguments.managed_launcher_job)
    if arguments.reset_security_entry:
        if not arguments.data:
            parser.error("--reset-security-entry requires --data")
        _restore_child_stdio()
        return reset_security_entry_cli(arguments.data)
    if arguments.reset_admin_password:
        if not arguments.data:
            parser.error("--reset-admin-password requires --data")
        _restore_child_stdio()
        from password_reset import main as reset_main
        return reset_main(["--data", str(arguments.data)])
    if arguments.serve:
        _restore_child_stdio()
        if not arguments.library or not arguments.data:
            parser.error("--serve requires --library and --data")
        return serve(LauncherConfig(port=arguments.port, share_port=arguments.share_port, https_port=arguments.https_port, lan_enabled=arguments.host == "0.0.0.0",
                                    library_paths=arguments.library), arguments.data, arguments.instance)
    if arguments.version:
        if sys.stdout is not None:
            print(launcher_version())
        return 0
    storage = user_directory()
    config_path = arguments.config or storage / "launcher.json"
    if arguments.diagnose:
        _restore_child_stdio()
        try:
            config = load_config(config_path)
            if arguments.library:
                config = LauncherConfig(port=arguments.port, share_port=arguments.share_port, https_port=arguments.https_port, lan_enabled=arguments.host == "0.0.0.0",
                                        library_paths=arguments.library)
            config.validate()
            version = launcher_version()
            result = {"version": version, "data_directory": str(arguments.data or storage / "data"),
                      "configuration": str(config_path), **network_diagnostics(config),
                      "update": check_update(load_release_config(resource_root()), version)}
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0 if result["available"] else 1
        except (LauncherError, OSError) as error:
            print(json.dumps({"error": str(error)}, ensure_ascii=False))
            return 1
    enable_high_dpi()
    import tkinter as tk
    from tkinter import messagebox
    root = tk.Tk()
    root.withdraw()
    instance_lock = SingleInstanceLock(storage / "launcher.lock", APP_MUTEX)
    if not instance_lock.acquire():
        messagebox.showinfo("Gravelle", "Gravelle 启动器已经打开，请从任务栏恢复窗口。", parent=root)
        root.destroy()
        return 0
    try:
        window = LauncherWindow(root, config_path, storage, instance_lock)
        window.show()
        root.mainloop()
    finally:
        if "window" in locals():
            window.controller.stop()
        instance_lock.release()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

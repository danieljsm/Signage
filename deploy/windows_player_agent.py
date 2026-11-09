import ctypes
import json
import logging
import os
import shutil
import subprocess
import threading
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


DISPLAY_URL = "http://127.0.0.1:8080/display"
PLAYER_PROCESS = None
PLAYER_LOCK = threading.Lock()
LOG = logging.getLogger("signage-windows-player-agent")
MONITORINFOF_PRIMARY = 1


class RECT(ctypes.Structure):
    _fields_ = [
        ("left", wintypes.LONG),
        ("top", wintypes.LONG),
        ("right", wintypes.LONG),
        ("bottom", wintypes.LONG),
    ]


class MONITORINFOEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", RECT),
        ("rcWork", RECT),
        ("dwFlags", wintypes.DWORD),
        ("szDevice", wintypes.WCHAR * 32),
    ]


def select_display_two(monitors):
    target = next(
        (monitor for monitor in monitors if monitor["name"].upper().endswith("DISPLAY2")),
        None,
    )
    if target is None:
        raise RuntimeError("Windows display 2 is not connected or enabled.")
    return target


def enumerate_monitors():
    if os.name != "nt":
        raise RuntimeError("The Windows player controller can only run on Windows.")

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    callback_type = getattr(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE)
    monitor_callback = callback_type(
        wintypes.BOOL,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.POINTER(RECT),
        ctypes.c_ssize_t,
    )
    monitors = []

    @monitor_callback
    def collect_monitor(handle, _dc, _rect, _data):
        info = MONITORINFOEXW()
        info.cbSize = ctypes.sizeof(info)
        if not user32.GetMonitorInfoW(handle, ctypes.byref(info)):
            return True
        monitors.append(
            {
                "name": info.szDevice,
                "primary": bool(info.dwFlags & MONITORINFOF_PRIMARY),
                "left": info.rcMonitor.left,
                "top": info.rcMonitor.top,
                "width": info.rcMonitor.right - info.rcMonitor.left,
                "height": info.rcMonitor.bottom - info.rcMonitor.top,
            }
        )
        return True

    user32.EnumDisplayMonitors(None, None, collect_monitor, 0)
    return monitors


def locate_browser():
    for candidate in ("msedge", "msedge.exe", "chrome", "chrome.exe", "chromium", "chromium.exe"):
        browser = shutil.which(candidate)
        if browser:
            return browser
    for environment_name, relative_path in (
        ("PROGRAMFILES(X86)", r"Microsoft\Edge\Application\msedge.exe"),
        ("PROGRAMFILES", r"Microsoft\Edge\Application\msedge.exe"),
        ("LOCALAPPDATA", r"Microsoft\Edge\Application\msedge.exe"),
        ("PROGRAMFILES(X86)", r"Google\Chrome\Application\chrome.exe"),
        ("PROGRAMFILES", r"Google\Chrome\Application\chrome.exe"),
        ("LOCALAPPDATA", r"Google\Chrome\Application\chrome.exe"),
    ):
        root = os.environ.get(environment_name)
        candidate = Path(root, relative_path) if root else None
        if candidate and candidate.is_file():
            return str(candidate)
    raise RuntimeError("Microsoft Edge or Google Chrome is required to start the signage player.")


def start_player():
    global PLAYER_PROCESS
    with PLAYER_LOCK:
        if PLAYER_PROCESS is not None and PLAYER_PROCESS.poll() is None:
            return {"ok": True, "message": "The signage player is already running on display 2."}
        monitor = select_display_two(enumerate_monitors())
        browser = locate_browser()
        local_app_data = os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local"))
        profile = Path(local_app_data) / "Signage" / "ChromiumDisplay2"
        profile.mkdir(parents=True, exist_ok=True)
        PLAYER_PROCESS = subprocess.Popen(
            [
                browser,
                "--kiosk",
                "--no-first-run",
                "--disable-session-crashed-bubble",
                "--new-window",
                f"--user-data-dir={profile}",
                f"--window-position={monitor['left']},{monitor['top']}",
                f"--window-size={monitor['width']},{monitor['height']}",
                DISPLAY_URL,
            ],
            creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return {"ok": True, "message": "Signage player started on Windows display 2."}


class PlayerAgentHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/start/display-2":
            self.send_error(404)
            return
        if self.client_address[0] not in {"127.0.0.1", "::1"}:
            self.send_error(403)
            return
        try:
            response = start_player()
        except (OSError, RuntimeError, subprocess.SubprocessError) as error:
            response = {"ok": False, "message": str(error)}
            LOG.error("Unable to start the player: %s", error)
        body = json.dumps(response).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, _format, *_args):
        return


def main():
    logging.basicConfig(level=logging.INFO)
    server = ThreadingHTTPServer(("127.0.0.1", 8091), PlayerAgentHandler)
    try:
        result = start_player()
        LOG.info(result["message"])
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        LOG.error("Autostart could not start the player: %s", error)
    LOG.info("Player controller listening on 127.0.0.1:8091")
    server.serve_forever()


if __name__ == "__main__":
    main()
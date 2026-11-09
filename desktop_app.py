import json
import os
import sys
import threading
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen


BASE_DIR = Path(__file__).resolve().parent
ADMIN_URL = "http://127.0.0.1:8080/"
PLAYER_URL = "http://127.0.0.1:8080/display"


def parse_env_text(text):
    values = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        values[name.strip()] = value.strip()
    return values


def load_local_config():
    if os.name == "nt":
        config_path = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Signage" / "signage.env.json"
        try:
            return json.loads(config_path.read_text(encoding="utf-8-sig"))
        except FileNotFoundError:
            return {}
    config_path = Path("/etc/signage/signage.env")
    try:
        return parse_env_text(config_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def server_is_ready():
    try:
        with urlopen("http://127.0.0.1:8080/api/now", timeout=0.75) as response:
            state = json.loads(response.read().decode("utf-8"))
            return response.status == 200 and "checked_at" in state
    except (OSError, URLError, ValueError, json.JSONDecodeError):
        return False


def ensure_server():
    if server_is_ready():
        return

    configuration = load_local_config()
    if not os.environ.get("SIGNAGE_ADMIN_PASSWORD"):
        os.environ.update({name: str(value) for name, value in configuration.items()})
    from waitress import serve

    from app import app

    server_thread = threading.Thread(
        target=serve,
        args=(app,),
        kwargs={"host": "127.0.0.1", "port": 8080, "threads": 8},
        daemon=True,
        name="signage-web-server",
    )
    server_thread.start()
    for _ in range(40):
        if server_is_ready():
            return
        time.sleep(0.25)
    raise RuntimeError("The local signage web server did not start on port 8080.")


def show_error(message):
    try:
        import tkinter as tk
        from tkinter import messagebox

        root = tk.Tk()
        root.withdraw()
        messagebox.showerror("FRAME/WORK Signage", message, parent=root)
        root.destroy()
    except Exception:
        print(message, file=sys.stderr)


def main():
    try:
        ensure_server()
        import webview

        webview.create_window(
            "FRAME/WORK Signage",
            ADMIN_URL,
            width=1360,
            height=900,
            min_size=(960, 680),
            text_select=True,
        )
        webview.start(debug=False)
    except Exception as error:
        show_error(str(error))
        raise SystemExit(1) from error


if __name__ == "__main__":
    main()
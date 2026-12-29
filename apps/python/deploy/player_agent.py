import json
import logging
import os
import re
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DISPLAY_URL = os.environ.get("SIGNAGE_DISPLAY_URL", "http://127.0.0.1:8080/display")
# The xrandr output that receives the kiosk window. Defaults to the second
# HDMI port; set SIGNAGE_PLAYER_OUTPUT to match your system (e.g. "HDMI-1"
# or "HDMI-A-1" on a Raspberry Pi, or a DisplayPort/VDPAgent name).
OUTPUT_NAME = os.environ.get("SIGNAGE_PLAYER_OUTPUT", "").strip()
OUTPUT_CANDIDATES = {OUTPUT_NAME} if OUTPUT_NAME else {"HDMI-2", "HDMI-A-2"}
OUTPUT_LABEL = OUTPUT_NAME or "HDMI port 2"
PLAYER_PROCESS = None
PLAYER_LOCK = threading.Lock()
LOG = logging.getLogger("signage-player-agent")
GEOMETRY_PATTERN = re.compile(r"^(\d+)x(\d+)([+-]\d+)([+-]\d+)$")
OUTPUT_LINE_PATTERN = re.compile(r"^(\S+)\s+connected(?P<primary>\s+primary)?(?:\s+(?P<geometry>\d+x\d+[+-]\d+[+-]\d+))?")


def parse_connected_outputs(xrandr_output):
    outputs = []
    for line in xrandr_output.splitlines():
        match = OUTPUT_LINE_PATTERN.match(line)
        if not match:
            continue
        output = {"name": match.group(1), "primary": bool(match.group("primary")), "geometry": None}
        geometry = match.group("geometry")
        if geometry:
            dimensions = GEOMETRY_PATTERN.match(geometry)
            if dimensions:
                output["geometry"] = {
                    "width": int(dimensions.group(1)),
                    "height": int(dimensions.group(2)),
                    "x": int(dimensions.group(3)),
                    "y": int(dimensions.group(4)),
                }
        outputs.append(output)
    return outputs


def get_target_output_geometry():
    xrandr = shutil.which("xrandr")
    if not xrandr:
        raise RuntimeError("xrandr is required. Install x11-xserver-utils and use an X11 desktop session.")
    output = subprocess.run([xrandr, "--query"], check=True, capture_output=True, text=True).stdout
    connected_outputs = parse_connected_outputs(output)
    target = next((item for item in connected_outputs if item["name"] in OUTPUT_CANDIDATES), None)
    if target is None:
        raise RuntimeError(
            f"{OUTPUT_LABEL} is not connected. Connect the display (check "
            f"'xrandr --query' for the exact output name) and enable it."
        )

    if target["geometry"] is None:
        primary = next((item for item in connected_outputs if item["primary"]), None)
        if primary is None:
            primary = next((item for item in connected_outputs if item["geometry"]), None)
        if primary is None:
            raise RuntimeError(f"No active display is available to position {OUTPUT_LABEL}.")
        subprocess.run(
            [xrandr, "--output", target["name"], "--auto", "--right-of", primary["name"]],
            check=True,
            capture_output=True,
            text=True,
        )
        output = subprocess.run([xrandr, "--query"], check=True, capture_output=True, text=True).stdout
        target = next(
            (item for item in parse_connected_outputs(output) if item["name"] == target["name"]),
            None,
        )
    if target is None or target["geometry"] is None:
        raise RuntimeError(f"{OUTPUT_LABEL} is connected but has no active display mode.")
    return target["name"], target["geometry"]


def start_player():
    global PLAYER_PROCESS
    with PLAYER_LOCK:
        if PLAYER_PROCESS is not None and PLAYER_PROCESS.poll() is None:
            return {"ok": True, "message": f"The signage player is already running on {OUTPUT_LABEL}."}
        browser = shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome")
        if not browser:
            raise RuntimeError("Chromium is not installed. Install chromium-browser to start the signage player.")
        output_name, geometry = get_target_output_geometry()
        profile = Path.home() / ".config" / "signage" / "chromium-hdmi-2"
        profile.mkdir(parents=True, exist_ok=True)
        PLAYER_PROCESS = subprocess.Popen(
            [
                browser,
                "--kiosk",
                "--no-first-run",
                "--disable-session-crashed-bubble",
                "--new-window",
                f"--user-data-dir={profile}",
                f"--window-position={geometry['x']},{geometry['y']}",
                f"--window-size={geometry['width']},{geometry['height']}",
                DISPLAY_URL,
            ],
            start_new_session=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return {"ok": True, "message": f"Signage player started on {output_name}."}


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
            status = 200
        except (OSError, RuntimeError, subprocess.SubprocessError) as error:
            response = {"ok": False, "message": str(error)}
            status = 200
            LOG.error("Unable to start the player: %s", error)
        body = json.dumps(response).encode("utf-8")
        self.send_response(status)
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
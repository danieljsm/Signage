import hmac
import json
import os
import re
import secrets
import sys
import threading
import uuid
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

from flask import (
    Flask,
    abort,
    jsonify,
    redirect,
    render_template,
    request,
    send_from_directory,
    session,
    url_for,
)
from PIL import Image, ImageOps, UnidentifiedImageError
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("SIGNAGE_DATA_DIR", BASE_DIR / "instance"))
MEDIA_DIR = DATA_DIR / "media"
STATE_FILE = DATA_DIR / "state.json"
USERS_FILE = DATA_DIR / "users.json"
DEFAULT_ADMIN_USER = os.environ.get("SIGNAGE_ADMIN_USER", "admin")
# When unset, a random initial password is generated and printed once on
# first use (see _initial_admin_password); no shared default is kept.
DEFAULT_ADMIN_PASSWORD = os.environ.get("SIGNAGE_ADMIN_PASSWORD") or None
DATA_DIR.mkdir(parents=True, exist_ok=True)
MEDIA_DIR.mkdir(parents=True, exist_ok=True)


def _load_or_create_secret_key():
    """Return SIGNAGE_SECRET_KEY, or a key persisted under DATA_DIR.

    A random per-process key invalidates every session on restart, so when
    the environment does not provide one, generate it once and store it
    (mode 0600) next to the other data files.
    """
    configured = os.environ.get("SIGNAGE_SECRET_KEY")
    if configured:
        return configured
    secret_file = DATA_DIR / "secret.key"
    try:
        stored = secret_file.read_text(encoding="utf-8").strip()
    except OSError:
        stored = ""
    if stored:
        # Tighten permissions on a pre-existing file that may have been
        # created loosely; never fail startup over this.
        try:
            os.chmod(secret_file, 0o600)
        except OSError:
            pass
        return stored
    key = secrets.token_hex(32)
    try:
        descriptor = os.open(secret_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(key + "\n")
    except FileExistsError:
        # Another process created it first, or a pre-existing file is empty
        # or unreadable. Only reuse a non-empty stored value; otherwise fall
        # back to the freshly generated key instead of returning "".
        try:
            stored = secret_file.read_text(encoding="utf-8").strip()
        except OSError:
            stored = ""
        if stored:
            return stored
        return key
    except OSError:
        # Fall back to an ephemeral key rather than refusing to start.
        return key
    return key


SECRET_KEY = _load_or_create_secret_key()
ALLOWED_FORMATS = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]{3,32}$")
MIN_PASSWORD_LENGTH = 12
LOGIN_MAX_FAILURES = 5
LOGIN_FAILURE_WINDOW = timedelta(minutes=5)


def _initial_admin_password():
    if DEFAULT_ADMIN_PASSWORD:
        return DEFAULT_ADMIN_PASSWORD
    password = secrets.token_urlsafe(24)
    print(
        f"Generated initial admin password for {DEFAULT_ADMIN_USER}: {password} "
        "(change it on first login; set SIGNAGE_ADMIN_PASSWORD to choose one)",
        file=sys.stderr,
    )
    return password


# Serializes state/users file access within this process (the deployment
# runs a single Waitress process); atomic .tmp + os.replace writes prevent
# torn files if the process is killed mid-write.
_DATA_LOCK = threading.RLock()
_LOGIN_FAILURES = {}
# RLock so login() can hold it across the whole check/verify/record sequence
# while the helpers below re-acquire it; a plain Lock would deadlock there.
_LOGIN_FAILURES_LOCK = threading.RLock()


def _locked(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        with _DATA_LOCK:
            return handler(*args, **kwargs)

    return wrapped


def _serialized(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        with _DATA_LOCK:
            return handler(*args, **kwargs)

    return wrapped


def _prune_login_failures(key, now):
    attempts = [stamp for stamp in _LOGIN_FAILURES.get(key, []) if now - stamp < LOGIN_FAILURE_WINDOW]
    if attempts:
        _LOGIN_FAILURES[key] = attempts
    else:
        _LOGIN_FAILURES.pop(key, None)
    return attempts


def _login_is_throttled(username):
    key = (request.remote_addr or "", username.casefold())
    with _LOGIN_FAILURES_LOCK:
        return len(_prune_login_failures(key, datetime.now(timezone.utc))) >= LOGIN_MAX_FAILURES


def _record_login_failure(username):
    key = (request.remote_addr or "", username.casefold())
    with _LOGIN_FAILURES_LOCK:
        now = datetime.now(timezone.utc)
        attempts = _prune_login_failures(key, now)
        attempts.append(now)
        _LOGIN_FAILURES[key] = attempts
        # _prune_login_failures only prunes the accessed key; under username/IP
        # spraying the dict would grow without bound, so prune everything
        # once it gets large.
        if len(_LOGIN_FAILURES) > 1024:
            for other_key in list(_LOGIN_FAILURES):
                _prune_login_failures(other_key, now)


def _clear_login_failures(username):
    key = (request.remote_addr or "", username.casefold())
    with _LOGIN_FAILURES_LOCK:
        _LOGIN_FAILURES.pop(key, None)

app = Flask(__name__)
app.secret_key = SECRET_KEY
app.config.update(
    MAX_CONTENT_LENGTH=25 * 1024 * 1024,
    PERMANENT_SESSION_LIFETIME=timedelta(hours=12),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
)


@_locked
def load_state():
    if not STATE_FILE.exists():
        return {"media": [], "schedules": []}
    try:
        state = json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError(f"Unable to read signage data at {STATE_FILE}") from error
    if not isinstance(state.get("media"), list) or not isinstance(state.get("schedules"), list):
        raise RuntimeError(f"Invalid signage data at {STATE_FILE}")
    return state


@_locked
def save_state(state):
    temporary_file = STATE_FILE.with_suffix(".tmp")
    temporary_file.write_text(json.dumps(state, indent=2), encoding="utf-8")
    os.replace(temporary_file, STATE_FILE)


@_locked
def save_users(users):
    temporary_file = USERS_FILE.with_suffix(".tmp")
    temporary_file.write_text(json.dumps(users, indent=2), encoding="utf-8")
    os.replace(temporary_file, USERS_FILE)


@_locked
def load_users():
    if not USERS_FILE.exists():
        users = [{
            "id": str(uuid.uuid4()),
            "username": DEFAULT_ADMIN_USER,
            "password_hash": generate_password_hash(_initial_admin_password()),
            "role": "admin",
            "must_change_password": True,
            "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }]
        save_users(users)
        return users
    try:
        users = json.loads(USERS_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError(f"Unable to read signage users at {USERS_FILE}") from error
    if not isinstance(users, list) or not all(isinstance(user, dict) for user in users):
        raise RuntimeError(f"Invalid signage users at {USERS_FILE}")
    return users


def get_session_user():
    user_id = session.get("user_id")
    return next((user for user in load_users() if user.get("id") == user_id and user.get("active", True)), None)


def public_user(user):
    return {
        "id": user["id"],
        "username": user["username"],
        "role": user["role"],
        "created_at": user["created_at"],
        "must_change_password": user.get("must_change_password", False),
    }


def validate_password(password):
    if not isinstance(password, str) or len(password) < MIN_PASSWORD_LENGTH:
        return f"Passwords must be at least {MIN_PASSWORD_LENGTH} characters."
    return None


def admin_required(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        user = get_session_user() if session.get("user_id") else None
        if user is None:
            if request.path.startswith("/api/"):
                return jsonify(error="Sign in to manage this display."), 401
            session.clear()
            return redirect(url_for("login"))
        if user.get("must_change_password") and request.endpoint not in {"change_password", "logout"}:
            if request.path.startswith("/api/"):
                return jsonify(error="Change the default password before using the signage manager."), 403
            return redirect(url_for("change_password"))
        return handler(*args, **kwargs)

    return wrapped


def admin_role_required(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        user = get_session_user()
        if user is None or user.get("role") != "admin":
            return jsonify(error="Only administrators can manage users."), 403
        return handler(*args, **kwargs)

    return wrapped


def csrf_required(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        expected = session.get("csrf_token", "")
        supplied = request.headers.get("X-CSRF-Token") or request.form.get("csrf_token", "")
        if not expected or not hmac.compare_digest(expected, supplied):
            return jsonify(error="Your session expired. Refresh the page and try again."), 403
        return handler(*args, **kwargs)

    return wrapped


def new_csrf_token():
    token = secrets.token_urlsafe(32)
    session["csrf_token"] = token
    return token


def parse_time(value):
    if not isinstance(value, str):
        raise ValueError("A start and end time are required.")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError as error:
        raise ValueError("Use valid local date and time values.") from error
    if parsed.tzinfo is None:
        parsed = parsed.astimezone()
    return parsed.astimezone(timezone.utc)


def schedule_times(schedule):
    return parse_time(schedule["start_at"]), parse_time(schedule["end_at"])


@app.get("/")
@admin_required
def admin_page():
    user = get_session_user()
    csrf_token = session.get("csrf_token") or new_csrf_token()
    return render_template("admin.html", csrf_token=csrf_token, current_user=public_user(user))


@app.route("/login", methods=["GET", "POST"])
def login():
    user = get_session_user() if session.get("user_id") else None
    if user:
        return redirect(url_for("change_password" if user.get("must_change_password") else "admin_page"))
    if request.method == "POST":
        expected = session.get("csrf_token", "")
        supplied = request.form.get("csrf_token", "")
        if not expected or not hmac.compare_digest(expected, supplied):
            return render_template("login.html", csrf_token=new_csrf_token(), error="Your sign-in page expired. Please try again."), 400
        username = request.form.get("username", "")
        password = request.form.get("password", "")
        # Hold the lock across check/verify/record so parallel attempts from
        # the same address+username cannot all pass the throttle check before
        # any failure is recorded (Waitress runs 8 threads).
        with _LOGIN_FAILURES_LOCK:
            if _login_is_throttled(username):
                return render_template(
                    "login.html",
                    csrf_token=new_csrf_token(),
                    error="Too many failed sign-in attempts. Try again in a few minutes.",
                ), 429
            user = next((item for item in load_users() if item["username"].casefold() == username.casefold()), None)
            if user and user.get("active", True) and check_password_hash(user["password_hash"], password):
                _clear_login_failures(username)
                session.clear()
                session.permanent = True
                new_csrf_token()
                session["user_id"] = user["id"]
                return redirect(url_for("change_password" if user.get("must_change_password") else "admin_page"))
            _record_login_failure(username)
        return render_template("login.html", csrf_token=new_csrf_token(), error="That username or password didn't match."), 401
    return render_template("login.html", csrf_token=new_csrf_token(), error=None)


@app.route("/change-password", methods=["GET", "POST"])
@admin_required
@_serialized
def change_password():
    user = get_session_user()
    if request.method == "POST":
        expected = session.get("csrf_token", "")
        supplied = request.form.get("csrf_token", "")
        if not expected or not hmac.compare_digest(expected, supplied):
            return render_template("change_password.html", csrf_token=new_csrf_token(), error="Your page expired. Please try again.", forced=user.get("must_change_password", False)), 400
        current_password = request.form.get("current_password", "")
        new_password = request.form.get("new_password", "")
        confirmation = request.form.get("confirmation", "")
        if not check_password_hash(user["password_hash"], current_password):
            error = "The current password is incorrect."
        elif (error := validate_password(new_password)):
            pass
        elif new_password != confirmation:
            error = "The new passwords do not match."
        elif check_password_hash(user["password_hash"], new_password):
            error = "Choose a password different from your current one."
        else:
            users = load_users()
            user_index = next((index for index, item in enumerate(users) if item["id"] == user["id"]), None)
            if user_index is None:
                return render_template("change_password.html", csrf_token=new_csrf_token(), error="Your account no longer exists.", forced=user.get("must_change_password", False)), 409
            users[user_index]["password_hash"] = generate_password_hash(new_password)
            users[user_index]["must_change_password"] = False
            save_users(users)
            session.clear()
            session.permanent = True
            new_csrf_token()
            session["user_id"] = user["id"]
            return redirect(url_for("admin_page"))
        return render_template("change_password.html", csrf_token=new_csrf_token(), error=error, forced=user.get("must_change_password", False)), 400
    return render_template(
        "change_password.html",
        csrf_token=session.get("csrf_token") or new_csrf_token(),
        error=None,
        forced=user.get("must_change_password", False),
    )


@app.post("/logout")
@admin_required
@csrf_required
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.get("/display")
def display_page():
    return render_template("display.html")


@app.get("/api/state")
@admin_required
def api_state():
    state = load_state()
    state["csrf_token"] = session.get("csrf_token") or new_csrf_token()
    user = get_session_user()
    state["current_user"] = public_user(user)
    if user["role"] == "admin":
        state["users"] = [public_user(item) for item in load_users()]
    return jsonify(state)


@app.post("/api/users")
@admin_required
@admin_role_required
@csrf_required
@_serialized
def create_user():
    payload = request.get_json(silent=True) or {}
    username = payload.get("username", "")
    password = payload.get("password", "")
    role = payload.get("role", "manager")
    if not isinstance(username, str) or not USERNAME_PATTERN.fullmatch(username.strip()):
        return jsonify(error="Use 3 to 32 letters, numbers, dots, underscores, or hyphens for usernames."), 400
    username = username.strip()
    if not isinstance(role, str) or role not in {"admin", "manager"}:
        return jsonify(error="Choose the admin or manager role."), 400
    if (error := validate_password(password)):
        return jsonify(error=error), 400
    users = load_users()
    if any(item["username"].casefold() == username.casefold() for item in users):
        return jsonify(error="That username is already in use."), 409
    user = {
        "id": str(uuid.uuid4()),
        "username": username,
        "password_hash": generate_password_hash(password),
        "role": role,
        "must_change_password": True,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    users.append(user)
    save_users(users)
    return jsonify(public_user(user)), 201


@app.delete("/api/users/<user_id>")
@admin_required
@admin_role_required
@csrf_required
@_serialized
def delete_user(user_id):
    current_user = get_session_user()
    if user_id == current_user["id"]:
        return jsonify(error="You cannot delete the account you are signed in with."), 409
    users = load_users()
    user = next((item for item in users if item["id"] == user_id), None)
    if user is None:
        return jsonify(error="User not found."), 404
    if user["role"] == "admin" and sum(item["role"] == "admin" for item in users) <= 1:
        return jsonify(error="You cannot delete the last administrator."), 409
    users.remove(user)
    save_users(users)
    return "", 204


@app.post("/api/account/password")
@admin_required
@csrf_required
@_serialized
def update_account_password():
    payload = request.get_json(silent=True) or {}
    user = get_session_user()
    current_password = payload.get("current_password", "")
    new_password = payload.get("new_password", "")
    if not check_password_hash(user["password_hash"], current_password):
        return jsonify(error="The current password is incorrect."), 400
    if (error := validate_password(new_password)):
        return jsonify(error=error), 400
    if check_password_hash(user["password_hash"], new_password):
        return jsonify(error="Choose a password different from your current one."), 400
    users = load_users()
    user_index = next((index for index, item in enumerate(users) if item["id"] == user["id"]), None)
    if user_index is None:
        return jsonify(error="Your account no longer exists."), 409
    users[user_index]["password_hash"] = generate_password_hash(new_password)
    # Clearing the flag here is defensive: the request guard normally blocks
    # every endpoint while must_change_password is set.
    users[user_index]["must_change_password"] = False
    save_users(users)
    session.clear()
    session.permanent = True
    new_csrf_token()
    session["user_id"] = user["id"]
    return jsonify(message="Password updated.")


@app.post("/api/player/display-2")
@admin_required
@csrf_required
def start_player_hdmi_2():
    agent_request = Request("http://127.0.0.1:8091/start/display-2", data=b"", method="POST")
    try:
        with urlopen(agent_request, timeout=3) as response:
            result = json.loads(response.read().decode("utf-8"))
    except (URLError, TimeoutError, OSError):
        return jsonify(error="The desktop player controller is not running. Sign in to the signage computer first."), 503
    if not result.get("ok"):
        return jsonify(error=result.get("message", "Could not start the player on display 2.")), 503
    return jsonify(message=result["message"])


@app.get("/api/now")
def api_now():
    state = load_state()
    now = datetime.now(timezone.utc)
    active = []
    for schedule in state["schedules"]:
        try:
            start_at, end_at = schedule_times(schedule)
        except (KeyError, ValueError, TypeError):
            continue
        if start_at <= now < end_at:
            active.append(schedule)
    active.sort(key=lambda schedule: schedule["start_at"], reverse=True)
    selected = active[0] if active else None
    media_by_id = {item["id"]: item for item in state["media"]}
    item = media_by_id.get(selected["media_id"]) if selected else None
    return jsonify({"media": item, "checked_at": now.isoformat(timespec="seconds")})


@app.get("/media/<path:filename>")
def media_file(filename):
    if not re.fullmatch(r"[a-f0-9-]+\.(jpg|png|webp)", filename):
        abort(404)
    return send_from_directory(MEDIA_DIR, filename, conditional=True, max_age=3600)


@app.post("/api/media")
@admin_required
@csrf_required
@_serialized
def upload_media():
    uploaded_file = request.files.get("image")
    if uploaded_file is None or not uploaded_file.filename:
        return jsonify(error="Choose an image to upload."), 400
    try:
        image = Image.open(uploaded_file.stream)
        image_format = image.format
        image = ImageOps.exif_transpose(image)
        if image.size != (1920, 1080):
            return jsonify(error="Images must be exactly 1920 x 1080 pixels."), 400
        if image_format not in ALLOWED_FORMATS:
            return jsonify(error="Use a JPEG, PNG, or WebP image."), 400
        image.load()
        if image_format == "JPEG" and image.mode not in ("RGB", "L"):
            image = image.convert("RGB")
        filename = f"{uuid.uuid4()}{ALLOWED_FORMATS[image_format]}"
        image.save(MEDIA_DIR / filename, format=image_format)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        return jsonify(error="That file could not be read as a valid image."), 400

    item = {
        "id": str(uuid.uuid4()),
        "filename": filename,
        "name": Path(uploaded_file.filename).name[:120],
        "uploaded_at": datetime.now().isoformat(timespec="seconds"),
    }
    try:
        state = load_state()
        state["media"].append(item)
        save_state(state)
    except (OSError, RuntimeError):
        # The image file was already written; remove it so a failed state
        # update does not leave an orphaned file on disk.
        (MEDIA_DIR / filename).unlink(missing_ok=True)
        return jsonify(error="The image could not be saved. Please try again."), 500
    return jsonify(item), 201


@app.post("/api/schedules")
@admin_required
@csrf_required
@_serialized
def create_schedule():
    payload = request.get_json(silent=True) or {}
    state = load_state()
    media_id = payload.get("media_id")
    if not any(item["id"] == media_id for item in state["media"]):
        return jsonify(error="Choose an uploaded image."), 400
    try:
        start_at = parse_time(payload.get("start_at"))
        end_at = parse_time(payload.get("end_at"))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    if end_at <= start_at:
        return jsonify(error="The end time must be after the start time."), 400
    for existing in state["schedules"]:
        try:
            existing_start, existing_end = schedule_times(existing)
        except (KeyError, ValueError, TypeError):
            continue
        if start_at < existing_end and existing_start < end_at:
            return jsonify(error="That time overlaps another scheduled image."), 409

    schedule = {
        "id": str(uuid.uuid4()),
        "media_id": media_id,
        "start_at": start_at.isoformat(timespec="minutes"),
        "end_at": end_at.isoformat(timespec="minutes"),
    }
    state["schedules"].append(schedule)
    save_state(state)
    return jsonify(schedule), 201


@app.delete("/api/schedules/<schedule_id>")
@admin_required
@csrf_required
@_serialized
def delete_schedule(schedule_id):
    state = load_state()
    updated = [item for item in state["schedules"] if item["id"] != schedule_id]
    if len(updated) == len(state["schedules"]):
        return jsonify(error="Schedule not found."), 404
    state["schedules"] = updated
    save_state(state)
    return "", 204


@app.delete("/api/media/<media_id>")
@admin_required
@csrf_required
@_serialized
def delete_media(media_id):
    state = load_state()
    if any(item["media_id"] == media_id for item in state["schedules"]):
        return jsonify(error="Remove this image's schedules before deleting it."), 409
    item = next((item for item in state["media"] if item["id"] == media_id), None)
    if item is None:
        return jsonify(error="Image not found."), 404
    state["media"].remove(item)
    save_state(state)
    try:
        (MEDIA_DIR / item["filename"]).unlink(missing_ok=True)
    except OSError:
        # State is already updated; a leftover file is preferable to
        # reporting the deletion as failed.
        pass
    return "", 204


@app.errorhandler(413)
def upload_too_large(_error):
    return jsonify(error="Images must be smaller than 25 MB."), 413


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "8080")))
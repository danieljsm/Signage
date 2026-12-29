import concurrent.futures
import contextlib
import io
import os
import re
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

from PIL import Image

import app as signage


class SignageAppTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        data_dir = Path(self.temporary_directory.name)
        self.patches = [
            patch.object(signage, "DATA_DIR", data_dir),
            patch.object(signage, "MEDIA_DIR", data_dir / "media"),
            patch.object(signage, "STATE_FILE", data_dir / "state.json"),
            patch.object(signage, "USERS_FILE", data_dir / "users.json"),
            patch.object(signage, "DEFAULT_ADMIN_USER", "admin"),
            patch.object(signage, "DEFAULT_ADMIN_PASSWORD", "signage_admin"),
        ]
        for item in self.patches:
            item.start()
        signage._LOGIN_FAILURES.clear()
        signage.MEDIA_DIR.mkdir(parents=True)
        self.default_admin = signage.load_users()[0].copy()
        signage.app.config.update(TESTING=True)
        self.client = signage.app.test_client()
        self.login()

    def login(self):
        response = self.client.get("/login")
        token = re.search(rb'name="csrf_token" value="([^"]+)"', response.data).group(1).decode()
        response = self.client.post(
            "/login", data={"csrf_token": token, "username": "admin", "password": "signage_admin"}
        )
        self.assertEqual(response.status_code, 302)
        self.assertIn("/change-password", response.location)
        response = self.client.get("/change-password")
        token = re.search(rb'name="csrf_token" value="([^"]+)"', response.data).group(1).decode()
        response = self.client.post(
            "/change-password",
            data={
                "csrf_token": token,
                "current_password": "signage_admin",
                "new_password": "test-password-123",
                "confirmation": "test-password-123",
            },
        )
        self.assertEqual(response.status_code, 302)
        self.csrf_token = self.client.get("/api/state").get_json()["csrf_token"]

    @property
    def auth(self):
        return {"X-CSRF-Token": self.csrf_token}

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temporary_directory.cleanup()

    @staticmethod
    def image_upload(size):
        content = io.BytesIO()
        Image.new("RGB", size, color="green").save(content, format="PNG")
        content.seek(0)
        return {"image": (content, "sample.png")}

    def upload_valid_image(self):
        response = self.client.post(
            "/api/media", data=self.image_upload((1920, 1080)), headers=self.auth
        )
        self.assertEqual(response.status_code, 201)
        return response.get_json()["id"]

    def test_admin_routes_require_credentials(self):
        self.client.post("/logout", data={"csrf_token": self.csrf_token})
        self.assertEqual(self.client.get("/").status_code, 302)
        self.assertEqual(self.client.get("/login").status_code, 200)
        self.assertEqual(self.client.get("/api/state").status_code, 401)

    def test_default_admin_password_is_hashed_and_forced_to_change(self):
        self.assertEqual(self.default_admin["username"], "admin")
        self.assertNotEqual(self.default_admin["password_hash"], "signage_admin")
        self.assertTrue(self.default_admin["must_change_password"])

    def test_admin_can_create_manager_with_temporary_password(self):
        response = self.client.post(
            "/api/users",
            json={"username": "floor-manager", "password": "temporary-pass-123", "role": "manager"},
            headers=self.auth,
        )
        self.assertEqual(response.status_code, 201)
        self.assertTrue(response.get_json()["must_change_password"])
        self.assertNotIn("password_hash", response.get_json())

    def test_admin_can_delete_another_user_but_not_self(self):
        created = self.client.post(
            "/api/users",
            json={"username": "floor-manager", "password": "temporary-pass-123", "role": "manager"},
            headers=self.auth,
        ).get_json()
        delete_other = self.client.delete(f"/api/users/{created['id']}", headers=self.auth)
        admin_id = self.client.get("/api/state").get_json()["current_user"]["id"]
        delete_self = self.client.delete(f"/api/users/{admin_id}", headers=self.auth)

        self.assertEqual(delete_other.status_code, 204)
        self.assertEqual(delete_self.status_code, 409)

    def test_signed_in_user_can_change_password(self):
        response = self.client.post(
            "/api/account/password",
            json={"current_password": "test-password-123", "new_password": "updated-password-456"},
            headers=self.auth,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/state").status_code, 200)

        self.client.post("/logout", data={"csrf_token": self.client.get("/api/state").get_json()["csrf_token"]})
        login_page = self.client.get("/login")
        token = re.search(rb'name="csrf_token" value="([^"]+)"', login_page.data).group(1).decode()
        response = self.client.post(
            "/login", data={"csrf_token": token, "username": "admin", "password": "updated-password-456"}
        )
        self.assertEqual(response.status_code, 302)
        self.assertIn("/", response.location)

    def test_manager_cannot_manage_users(self):
        self.client.post(
            "/api/users",
            json={"username": "floor-manager", "password": "temporary-pass-123", "role": "manager"},
            headers=self.auth,
        )
        self.client.post("/logout", data={"csrf_token": self.csrf_token})
        response = self.client.get("/login")
        token = re.search(rb'name="csrf_token" value="([^"]+)"', response.data).group(1).decode()
        self.client.post(
            "/login",
            data={"csrf_token": token, "username": "floor-manager", "password": "temporary-pass-123"},
        )
        response = self.client.get("/change-password")
        token = re.search(rb'name="csrf_token" value="([^"]+)"', response.data).group(1).decode()
        self.client.post(
            "/change-password",
            data={
                "csrf_token": token,
                "current_password": "temporary-pass-123",
                "new_password": "manager-pass-123",
                "confirmation": "manager-pass-123",
            },
        )
        response = self.client.post(
            "/api/users",
            json={"username": "second-manager", "password": "temporary-pass-456", "role": "manager"},
            headers={"X-CSRF-Token": self.client.get("/api/state").get_json()["csrf_token"]},
        )
        self.assertEqual(response.status_code, 403)

    def test_write_requests_require_csrf_token(self):
        media_id = self.upload_valid_image()
        response = self.client.post(
            "/api/schedules",
            json={"media_id": media_id, "start_at": "2030-01-01T10:00:00+00:00", "end_at": "2030-01-01T11:00:00+00:00"},
        )
        self.assertEqual(response.status_code, 403)

    def test_hdmi_launch_forwards_to_local_controller(self):
        response_context = unittest.mock.MagicMock()
        response_context.__enter__.return_value.read.return_value = (
            b'{"ok": true, "message": "Signage player started on display 2."}'
        )
        with patch.object(signage, "urlopen", return_value=response_context) as agent_request:
            response = self.client.post("/api/player/display-2", headers=self.auth)

        self.assertEqual(response.status_code, 200)
        self.assertIn("display 2", response.get_json()["message"])
        self.assertEqual(agent_request.call_args.args[0].full_url, "http://127.0.0.1:8091/start/display-2")

    def test_hdmi_launch_reports_missing_local_controller(self):
        with patch.object(signage, "urlopen", side_effect=URLError("connection refused")):
            response = self.client.post("/api/player/display-2", headers=self.auth)

        self.assertEqual(response.status_code, 503)
        self.assertIn("desktop player controller is not running", response.get_json()["error"])

    def test_upload_rejects_non_full_hd_image(self):
        response = self.client.post(
            "/api/media", data=self.image_upload((1280, 720)), headers=self.auth
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("1920 x 1080", response.get_json()["error"])

    def test_secret_key_is_persisted_without_environment(self):
        with patch.object(signage, "DATA_DIR", Path(self.temporary_directory.name)):
            with patch.dict("os.environ", {"SIGNAGE_SECRET_KEY": "configured-key"}):
                self.assertEqual(signage._load_or_create_secret_key(), "configured-key")
            with patch.dict("os.environ", {}, clear=True):
                first = signage._load_or_create_secret_key()
                self.assertTrue((Path(self.temporary_directory.name) / "secret.key").exists())
                second = signage._load_or_create_secret_key()
        self.assertEqual(first, second)
        self.assertEqual(len(first), 64)

    def test_empty_secret_key_file_yields_a_generated_key(self):
        # A pre-created (e.g. touched) empty file must not produce
        # SECRET_KEY == ''; the re-read after FileExistsError has to fall
        # back to a freshly generated key.
        secret_file = Path(self.temporary_directory.name) / "secret.key"
        secret_file.write_text("", encoding="utf-8")
        with patch.object(signage, "DATA_DIR", Path(self.temporary_directory.name)), patch.dict("os.environ", {}, clear=True):
            key = signage._load_or_create_secret_key()
        self.assertEqual(len(key), 64)

    def test_existing_secret_key_permissions_are_tightened(self):
        secret_file = Path(self.temporary_directory.name) / "secret.key"
        secret_file.write_text("b" * 64 + "\n", encoding="utf-8")
        os.chmod(secret_file, 0o644)
        with patch.object(signage, "DATA_DIR", Path(self.temporary_directory.name)), patch.dict("os.environ", {}, clear=True):
            key = signage._load_or_create_secret_key()
        self.assertEqual(key, "b" * 64)
        self.assertEqual(oct(os.stat(secret_file).st_mode & 0o777), "0o600")

    def test_failed_state_save_removes_uploaded_file(self):
        with patch.object(signage, "save_state", side_effect=OSError("disk full")):
            response = self.client.post(
                "/api/media", data=self.image_upload((1920, 1080)), headers=self.auth
            )
        self.assertEqual(response.status_code, 500)
        self.assertEqual(list(signage.MEDIA_DIR.iterdir()), [])

    def test_generated_initial_admin_password_is_printed_once_and_persisted(self):
        from werkzeug.security import check_password_hash

        with tempfile.TemporaryDirectory() as directory:
            users_file = Path(directory) / "users.json"
            with patch.object(signage, "USERS_FILE", users_file), patch.object(
                signage, "DEFAULT_ADMIN_PASSWORD", None
            ):
                stderr = io.StringIO()
                with contextlib.redirect_stderr(stderr):
                    first = signage.load_users()[0]
                printed = re.search(r"Generated initial admin password for admin: (\S+)", stderr.getvalue())
                self.assertIsNotNone(printed)
                self.assertTrue(check_password_hash(first["password_hash"], printed.group(1)))
                self.assertTrue(first["must_change_password"])
                stderr = io.StringIO()
                with contextlib.redirect_stderr(stderr):
                    second = signage.load_users()[0]
                self.assertEqual(stderr.getvalue(), "")
                self.assertEqual(first["password_hash"], second["password_hash"])

    def test_login_is_throttled_after_repeated_failures(self):
        self.client.post("/logout", data={"csrf_token": self.csrf_token})
        for _ in range(5):
            page = self.client.get("/login")
            token = re.search(rb'name="csrf_token" value="([^"]+)"', page.data).group(1).decode()
            response = self.client.post(
                "/login", data={"csrf_token": token, "username": "admin", "password": "wrong-password"}
            )
            self.assertEqual(response.status_code, 401)
        page = self.client.get("/login")
        token = re.search(rb'name="csrf_token" value="([^"]+)"', page.data).group(1).decode()
        response = self.client.post(
            "/login", data={"csrf_token": token, "username": "admin", "password": "test-password-123"}
        )
        self.assertEqual(response.status_code, 429)

    def test_login_throttle_blocks_parallel_failure_burst(self):
        # Waitress runs 8 threads: without the check/verify/record sequence
        # being atomic under one lock, a burst from the same address+username
        # could all pass the throttle check before any failure is recorded.
        self.client.post("/logout", data={"csrf_token": self.csrf_token})

        def attempt():
            client = signage.app.test_client()
            page = client.get("/login")
            token = re.search(rb'name="csrf_token" value="([^"]+)"', page.data).group(1).decode()
            return client.post(
                "/login", data={"csrf_token": token, "username": "admin", "password": "wrong-password"}
            ).status_code

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
            codes = list(executor.map(lambda _: attempt(), range(8)))
        self.assertEqual(codes.count(401), 5)
        self.assertEqual(codes.count(429), 3)

    def test_schedule_rejects_overlapping_slots(self):
        media_id = self.upload_valid_image()
        start = datetime.now(timezone.utc).replace(second=0, microsecond=0) + timedelta(days=1)
        first_end = start + timedelta(hours=1)
        first = self.client.post(
            "/api/schedules",
            json={"media_id": media_id, "start_at": start.isoformat(), "end_at": first_end.isoformat()},
            headers=self.auth,
        )
        overlap = self.client.post(
            "/api/schedules",
            json={
                "media_id": media_id,
                "start_at": (start + timedelta(minutes=30)).isoformat(),
                "end_at": (first_end + timedelta(hours=1)).isoformat(),
            },
            headers=self.auth,
        )
        self.assertEqual(first.status_code, 201)
        self.assertEqual(overlap.status_code, 409)


if __name__ == "__main__":
    unittest.main()
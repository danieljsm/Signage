import unittest

from desktop_app import parse_env_text


class DesktopAppTests(unittest.TestCase):
    def test_environment_parser_preserves_equals_in_password(self):
        values = parse_env_text(
            "# signage settings\nSIGNAGE_ADMIN_USER=manager\nSIGNAGE_ADMIN_PASSWORD=a=b=c\n"
        )

        self.assertEqual(values["SIGNAGE_ADMIN_USER"], "manager")
        self.assertEqual(values["SIGNAGE_ADMIN_PASSWORD"], "a=b=c")


if __name__ == "__main__":
    unittest.main()
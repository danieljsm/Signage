import unittest

from deploy.windows_player_agent import select_display_two


class WindowsPlayerAgentTests(unittest.TestCase):
    def test_selects_windows_display_two_by_device_name(self):
        monitors = [
            {"name": r"\\.\DISPLAY1", "primary": True, "left": 0, "top": 0, "width": 1920, "height": 1080},
            {"name": r"\\.\DISPLAY2", "primary": False, "left": 1920, "top": 0, "width": 1280, "height": 720},
        ]

        self.assertEqual(select_display_two(monitors), monitors[1])

    def test_reports_when_display_two_is_not_available(self):
        with self.assertRaisesRegex(RuntimeError, "display 2 is not connected or enabled"):
            select_display_two([{"name": r"\\.\DISPLAY1", "primary": True}])


if __name__ == "__main__":
    unittest.main()
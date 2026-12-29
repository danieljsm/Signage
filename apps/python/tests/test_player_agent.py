import unittest

from deploy.player_agent import parse_connected_outputs


class PlayerAgentTests(unittest.TestCase):
    def test_parses_active_hdmi_2_geometry(self):
        outputs = parse_connected_outputs(
            "HDMI-1 connected primary 1920x1080+0+0 (normal)\n"
            "HDMI-2 connected 1280x720+1920+0 (normal)"
        )

        self.assertEqual(
            outputs[1],
            {
                "name": "HDMI-2",
                "primary": False,
                "geometry": {"width": 1280, "height": 720, "x": 1920, "y": 0},
            },
        )

    def test_parses_negative_monitor_coordinates(self):
        outputs = parse_connected_outputs("HDMI-A-2 connected 1920x1080-1920+0 (normal)")

        self.assertEqual(outputs[0]["geometry"]["x"], -1920)

    def test_ignores_disconnected_hdmi_port(self):
        outputs = parse_connected_outputs("HDMI-2 disconnected (normal left inverted right x axis y axis)")

        self.assertEqual(outputs, [])


if __name__ == "__main__":
    unittest.main()
import io
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend.simulation import console


class SimulationConsoleTest(unittest.TestCase):
    def test_demo_progress_export_and_saved_report(self):
        with TemporaryDirectory() as tmp, patch.object(console, "RUNS", Path(tmp)):
            output = io.StringIO()
            with redirect_stdout(output), patch("builtins.input", side_effect=["1", "0", "4", "1", "2", "3", "0", "0"]):
                console.main()
            folder, = Path(tmp).iterdir()
            self.assertEqual(len((folder / "telemetry.ndjson").read_text().splitlines()), 563)
            self.assertIn("Рейсы 4/4", output.getvalue())
            self.assertEqual(output.getvalue().count("Доставки 563   Повторы 1"), 2)
            self.assertIn("Сход с маршрута   100 с   до 436 м", output.getvalue())

    def test_cancel_before_export(self):
        with TemporaryDirectory() as tmp, patch.object(console, "RUNS", Path(tmp)):
            with patch.object(console, "keyboard") as keyboard, redirect_stdout(io.StringIO()):
                keyboard.return_value.__enter__.return_value.side_effect = [" ", "q"]
                with self.assertRaises(KeyboardInterrupt):
                    console.calculate(console.configure("1"))
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_custom_fleet_reprompts_on_invalid_values(self):
        with patch("builtins.input", side_effect=["abc", "2", "1", "4", "60", "5", "0"]), redirect_stdout(io.StringIO()):
            request = console.configure("3")
        self.assertEqual(len(request["plans"]), 4)
        self.assertEqual(request["config"]["vehicle_count"], 2)
        self.assertEqual(request["config"]["sample_interval_s"], 5)
        self.assertEqual(request["config"]["seed"], 0)

    def test_replay_respects_delivery_order_and_pause(self):
        start = datetime.fromisoformat("2026-11-28T08:00:00+05:00")
        packets = [
            {"received_at": f"2026-11-28T03:{minute}:00Z", "observation": {
                "measured_at": "2026-11-28T03:00:00Z", "vehicle_id": "bus-01",
                "speed_kmh": 20, "position": [73.5, 61.2],
            }} for minute in ("01", "05", "05", "08")
        ]
        output = io.StringIO()
        with patch.object(console, "keyboard") as keyboard, redirect_stdout(output), patch("time.monotonic", return_value=0):
            keyboard.return_value.__enter__.return_value.side_effect = [" ", "+", "l", "j", "q"]
            console.replay(packets, start)
        frames = output.getvalue().split("\033[H")
        self.assertIn("ПАУЗА", frames[-2])
        self.assertIn("×240", frames[-2])
        self.assertIn("Доставлено 3/4", frames[-2])
        self.assertIn("Доставлено 0/4", frames[-1])

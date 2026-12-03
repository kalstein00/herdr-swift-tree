"""Exercise Go to Line in the native SwiftTree preview."""

import argparse
import asyncio
import ctypes
from ctypes import wintypes
from pathlib import Path
import runpy
import time

from assert_herdr_panel import recognize_panel


def key(user32, code, *, ctrl=False):
    if ctrl:
        user32.keybd_event(17, 0, 0, 0)
    user32.keybd_event(code, 0, 0, 0)
    user32.keybd_event(code, 0, 2, 0)
    if ctrl:
        user32.keybd_event(17, 0, 2, 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--window", type=int, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--row", type=int, nargs=2, required=True)
    parser.add_argument("--delay-control", type=Path)
    parser.add_argument("--trace", type=Path)
    args = parser.parse_args()
    if args.delay_control and not args.trace:
        parser.error("--delay-control requires --trace")
    args.evidence.mkdir(parents=True, exist_ok=True)
    window_type = runpy.run_path(str(Path(__file__).with_name("windows-preview-resize.py")))["HerdrWindow"]
    capture = runpy.run_path(str(Path(__file__).with_name("windows-preview-double-click.py")))["capture_viewer"]
    window = window_type(args.app, args.window, args.evidence)
    user32 = window.user32
    user32.GetWindow.argtypes = (wintypes.HWND, wintypes.UINT)
    user32.GetWindow.restype = wintypes.HWND
    window.click(*args.row)
    time.sleep(0.7)
    trace_start = args.trace.stat().st_size if args.trace else 0
    window.click(1498, 570)
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        viewer = user32.GetForegroundWindow()
        if user32.GetWindow(viewer, 4) == args.window:
            break
        time.sleep(0.025)
    else:
        raise AssertionError("Fixture error: Expand did not open a preview")
    title = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(viewer, title, len(title))
    assert title.value.endswith("Lines.txt"), title.value

    def press(code, *, ctrl=False):
        assert user32.GetForegroundWindow() == viewer, "Expanded preview lost focus"
        key(user32, code, ctrl=ctrl)

    def type_text(value):
        for char in value.upper():
            press(ord(char))

    def visible(name, crop, *expected):
        image = args.evidence / f"{name}.png"
        deadline = time.monotonic() + 8
        while True:
            capture(viewer, image)
            text = asyncio.run(recognize_panel(image, crop, 2))
            reading = " ".join(text.split()).casefold()
            if all(label.casefold() in reading for label in expected):
                return
            assert time.monotonic() < deadline, f"{name}: expected {expected!r}, read {text!r}"
            time.sleep(0.15)

    def go(value):
        press(ord("G"), ctrl=True)
        type_text(value)
        press(13)

    header = [0, 32, 750, 90]
    middle_band = [0, 388, 300, 105]
    last_band = [0, 766, 300, 35]
    try:
        if args.delay_control:
            control = args.delay_control
            for marker in ("hold", "held", "forwarded"):
                (control / marker).unlink(missing_ok=True)
            deadline = time.monotonic() + 5
            while True:
                with args.trace.open("rb") as trace:
                    trace.seek(trace_start)
                    events = trace.read()
                assert b"document/complete" not in events, "Reading completed before the delay could be applied"
                if b"document/begun" in events:
                    break
                assert time.monotonic() < deadline, "Prefix did not become visible"
                time.sleep(0.01)
            (control / "hold").touch()
            try:
                go("7000")
                visible("loading-line", header, "Loading line")
                assert (control / "held").exists(), "The relay did not hold a response"
            finally:
                (control / "hold").unlink(missing_ok=True)
            visible("delayed-last", last_band, "7000 FINAL TARGET PROOF")
        else:
            time.sleep(0.8)
        press(ord("G"), ctrl=True)
        visible("go-to-line", header, "Go to Line")
        type_text("3500")
        press(13)
        visible("middle", middle_band, "3500 MIDDLE TARGET PROOF")
        press(ord("G"), ctrl=True)
        type_text("7000")
        press(27)
        visible("cancelled", middle_band, "3500 MIDDLE TARGET PROOF")
        go("7001")
        visible("range", header, "Enter a line from 1 to 7000")
        for invalid in ("9007199254740992", "0"):
            press(ord("A"), ctrl=True)
            type_text(invalid)
            press(13)
            visible(f"range-{invalid}", header, "Enter a line from 1 to 7000")
        press(ord("A"), ctrl=True)
        type_text("7000")
        press(13)
        visible("last", last_band, "7000 FINAL TARGET PROOF")
        press(ord("F"), ctrl=True)
        type_text("TARGET")
        press(114)
        visible("search-first", last_band, "FINAL TARGET PROOF")
        press(114)
        visible("search", [0, 68, 320, 730], "3500", "MIDDLE TARGET PROOF")
    finally:
        if user32.GetForegroundWindow() == viewer:
            key(user32, 27)
    print("PASS: Ctrl+G, original line numbers, cancel, range correction, Ctrl+F and F3")


if __name__ == "__main__":
    main()

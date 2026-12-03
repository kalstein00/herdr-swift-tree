"""Open a Files row with native input and close its expanded preview once."""

import argparse
import asyncio
import ctypes
from ctypes import wintypes
from pathlib import Path
import runpy
from threading import Event
import time

from windows_capture import WindowsCapture
from assert_herdr_panel import recognize_panel


def capture_viewer(viewer, path):
    saved = Event()
    capture = WindowsCapture(window_hwnd=viewer, cursor_capture=False)

    @capture.event
    def on_frame_arrived(frame, _control):
        if not saved.is_set():
            frame.save_as_image(str(path))
            saved.set()

    @capture.event
    def on_closed():
        pass

    controller = capture.start_free_threaded()
    try:
        assert saved.wait(5), "Could not capture the expanded preview"
    finally:
        controller.stop()
        controller.wait()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--window", type=int, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--row", type=int, nargs=2, required=True)
    parser.add_argument("--file", required=True)
    parser.add_argument("--marker", required=True)
    parser.add_argument("--delay-control", type=Path)
    args = parser.parse_args()
    window_type = runpy.run_path(str(Path(__file__).with_name("windows-preview-resize.py")))["HerdrWindow"]
    args.evidence.mkdir(parents=True, exist_ok=True)
    window = window_type(args.app, args.window, args.evidence)
    window.capture("tree")
    window.move(*args.row)
    user32 = window.user32
    user32.GetWindow.argtypes = (wintypes.HWND, wintypes.UINT)
    user32.GetWindow.restype = wintypes.HWND
    control = args.delay_control
    if control:
        for marker in ("hold", "held", "forwarded"):
            (control / marker).unlink(missing_ok=True)
        (control / "hold").touch()
    try:
        window.button(2)
        window.button(4)
        time.sleep(0.065)
        window.button(2)
        window.button(4)
        if control:
            deadline = time.monotonic() + 4
            while not (control / "held").exists() and time.monotonic() < deadline:
                time.sleep(0.025)
            assert (control / "held").exists(), "The relay did not hold a response"
            window.capture("held")
            assert user32.GetForegroundWindow() == args.window
    finally:
        if control:
            (control / "hold").unlink(missing_ok=True)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        viewer = user32.GetForegroundWindow()
        if user32.GetWindow(viewer, 4) == args.window:
            break
        time.sleep(0.025)
    else:
        window.capture("no-expanded-preview")
        raise AssertionError("Double-click did not open an expanded preview")

    title = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(viewer, title, len(title))
    assert title.value.endswith(args.file), title.value
    expanded = args.evidence / "expanded.png"
    deadline = time.monotonic() + 8
    while True:
        capture_viewer(viewer, expanded)
        first_line = asyncio.run(recognize_panel(expanded, [0, 73, 550, 41], 2))
        if first_line.strip().startswith("1 ") and args.marker in first_line:
            break
        assert time.monotonic() < deadline, f"First line not visible: {first_line!r}"
        time.sleep(0.2)
    user32.keybd_event(27, 0, 0, 0)
    user32.keybd_event(27, 0, 2, 0)
    time.sleep(0.5)
    assert user32.GetForegroundWindow() == args.window and user32.IsWindowEnabled(args.window), (
        "One Esc did not restore the Files window"
    )
    window.capture("returned")
    restored = asyncio.run(recognize_panel(args.evidence / "returned.png", [1133, 552, 440, 102], 2))
    assert args.file.casefold() in restored.casefold() and args.marker in restored, restored
    print(f"PASS: {args.file} expanded and one Esc restored the Files window")


if __name__ == "__main__":
    main()

"""Navigate from a native SwiftTree function outline to source declarations."""

import argparse
import asyncio
import ctypes
from ctypes import wintypes
from pathlib import Path
import re
import runpy
import time

from assert_herdr_panel import recognize_panel


def normalized(text):
    return re.sub(r"[^a-z0-9]+", "", text.casefold())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", required=True, type=Path)
    parser.add_argument("--window", required=True, type=int)
    parser.add_argument("--evidence", required=True, type=Path)
    parser.add_argument("--row", required=True, type=int, nargs=2)
    parser.add_argument("--file", required=True)
    parser.add_argument("--labels", nargs="*", default=[])
    parser.add_argument("--entry", action="append", nargs=3, metavar=("Y", "LINE", "SOURCE"), default=[])
    parser.add_argument("--plain-marker")
    args = parser.parse_args()
    args.evidence.mkdir(parents=True, exist_ok=True)
    tools = Path(__file__).parent
    window_type = runpy.run_path(str(tools / "windows-preview-resize.py"))["HerdrWindow"]
    capture = runpy.run_path(str(tools / "windows-preview-double-click.py"))["capture_viewer"]
    key = runpy.run_path(str(tools / "windows-preview-go-to-line.py"))["key"]
    owner = window_type(args.app, args.window, args.evidence)
    user32 = owner.user32
    user32.GetWindow.argtypes = (wintypes.HWND, wintypes.UINT)
    user32.GetWindow.restype = wintypes.HWND
    owner.click(*args.row)
    time.sleep(0.7)
    owner.click(1498, 570)
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        hwnd = user32.GetForegroundWindow()
        if user32.GetWindow(hwnd, 4) == args.window:
            break
        time.sleep(0.025)
    else:
        raise AssertionError("Fixture error: Expand did not open a preview")
    title = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(hwnd, title, len(title))
    assert title.value.endswith(args.file), title.value

    def await_view(name, crop, validate):
        path = args.evidence / f"{name}.png"
        deadline = time.monotonic() + 8
        while True:
            capture(hwnd, path)
            words = asyncio.run(recognize_panel(path, crop, 2))
            if validate(normalized(words)):
                return
            assert time.monotonic() < deadline, f"{name} did not match: {words!r}"
            time.sleep(0.15)

    try:
        if args.plain_marker:
            await_view("full-width", [0, 73, 190, 38], lambda words: normalized(args.plain_marker) in words)
        else:
            expected = normalized("".join(args.labels))
            await_view("outline", [0, 74, 237, 256], lambda words: words == expected)
            viewer = window_type(args.app, hwnd, args.evidence)
            for y, line, source in args.entry:
                viewer.click(75, int(y))
                target = normalized(line + source)
                await_view(f"source-{line}", [230, 426, 640, 38], lambda words: target in words)
    finally:
        if user32.GetForegroundWindow() == hwnd:
            key(user32, 27)
    print(f"PASS: {args.file} function outline")


if __name__ == "__main__":
    main()

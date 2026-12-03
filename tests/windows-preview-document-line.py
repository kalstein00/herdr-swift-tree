"""Drive Ctrl+G from a rendered Markdown or HTML document in Windows Herdr."""

import argparse
import asyncio
import ctypes
from ctypes import wintypes
from pathlib import Path
import runpy
import time

from PIL import Image, ImageChops, ImageStat
from assert_herdr_panel import recognize_panel


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--window", type=int, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--row", type=int, nargs=2, required=True)
    parser.add_argument("--file", choices=("Journey.html", "Journey.md"), required=True)
    args = parser.parse_args()
    args.evidence.mkdir(parents=True, exist_ok=True)
    tests = Path(__file__).parent
    window_type = runpy.run_path(str(tests / "windows-preview-resize.py"))["HerdrWindow"]
    capture = runpy.run_path(str(tests / "windows-preview-double-click.py"))["capture_viewer"]
    key = runpy.run_path(str(tests / "windows-preview-go-to-line.py"))["key"]
    window = window_type(args.app, args.window, args.evidence)
    user32 = window.user32
    user32.GetWindow.argtypes = (wintypes.HWND, wintypes.UINT)
    user32.GetWindow.restype = wintypes.HWND
    window.click(*args.row)
    time.sleep(0.7)
    window.click(1498, 570)
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        viewer = user32.GetForegroundWindow()
        if user32.GetWindow(viewer, 4) == args.window:
            break
        time.sleep(0.025)
    else:
        raise AssertionError("Fixture error: Expand did not open a preview")
    title = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(viewer, title, len(title))
    assert title.value.endswith(args.file), title.value

    def press(code, *, ctrl=False):
        assert user32.GetForegroundWindow() == viewer, "Expanded preview lost focus"
        key(user32, code, ctrl=ctrl)

    def frame(name):
        path = args.evidence / f"{name}.png"
        capture(viewer, path)
        return path

    def text(path, crop):
        return " ".join(asyncio.run(recognize_panel(path, crop, 2)).split()).casefold()

    def await_label(name, label, crop):
        deadline = time.monotonic() + 8
        while True:
            path = frame(name)
            observed = text(path, crop)
            if label.casefold() in observed:
                return path
            assert time.monotonic() < deadline, f"{name}: expected {label!r}, saw {observed!r}"
            time.sleep(0.15)

    try:
        body = [260, 82, 520, 590] if args.file.endswith(".md") else [6, 82, 640, 590]
        top = await_label("document-top", "DOCUMENT START PROOF", body)
        viewer_window = window_type(args.app, viewer, args.evidence)
        viewer_window.click(500, 280)
        user32.mouse_event(0x0800, 0, 0, -960, 0)
        time.sleep(0.5)
        before = await_label("document-before", "SCROLL POSITION PROOF", body)
        assert top.read_bytes() != before.read_bytes()
        press(ord("G"), ctrl=True)
        await_label("go-to-line", "Go to Line", [0, 83, 500, 49])
        press(ord("1"))
        press(27)
        after = await_label("document-after-cancel", "SCROLL POSITION PROOF", body)
        assert text(before, body) == text(after, body), "Escape changed the visible document text"
        box = (360, 120, 730, 672) if args.file.endswith(".md") else (12, 120, 740, 672)
        with Image.open(before) as start, Image.open(after) as end:
            difference = ImageChops.difference(start.crop(box).convert("RGB"), end.crop(box).convert("RGB"))
            # Focus changes can alter text antialiasing even with identical text and geometry.
            assert max(ImageStat.Stat(difference).mean) < 6, "Escape changed the document viewport"
        press(ord("G"), ctrl=True)
        for digit in "120":
            press(ord(digit))
        press(13)
        await_label("source", "120 SOURCE TARGET PROOF", [0, 432, 280, 24])
        if args.file.endswith(".md"):
            viewer_window.click(1047, 25)
            viewer_window.click(103, 122)
            await_label("markdown-outline", "OUTLINE DESTINATION PROOF", body)
    finally:
        if user32.GetForegroundWindow() == viewer:
            key(user32, 27)
            time.sleep(0.2)
            if user32.GetForegroundWindow() == viewer:
                key(user32, 27)
    print(f"PASS: {args.file} Document cancel and Source jump")


if __name__ == "__main__":
    main()

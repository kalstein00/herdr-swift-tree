"""Exercise the SwiftTree preview divider through an isolated Windows Herdr window."""

import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import subprocess
import time

from PIL import Image


def preview_boundary(frame):
    # The full-width edge above the preview title is followed by its bottom
    # border, 32 pixels below it at the fixture's default 100% scale.
    x_positions = (frame.width - 12, *range(frame.width - 300, frame.width - 20, 12))
    border = frame.getpixel((frame.width - 45, 92))

    def is_line(y, color):
        return all(frame.getpixel((x, y)) == color for x in x_positions)

    edges = []
    for y in range(130, frame.height - 80):
        color = frame.getpixel((x_positions[0], y))
        # The divider itself changes shade on hover. The title's lower edge
        # keeps the panel border color.
        if is_line(y + 32, border) and is_line(y, color) and not is_line(y + 1, color):
            edges.append(y)
    assert len(edges) <= 1, f"Ambiguous preview boundary: {edges}"
    return edges[0] if edges else None


def preview_title_pixels(frame, boundary):
    return frame.crop((frame.width - 368, boundary + 5, frame.width - 255, boundary + 27)).tobytes()


class HerdrWindow:
    def __init__(self, app, window, evidence):
        self.app = app
        self.window = window
        self.evidence = evidence
        self.user32 = ctypes.windll.user32
        self.user32.SetProcessDPIAware()
        self.user32.GetForegroundWindow.restype = wintypes.HWND
        self.user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        self.user32.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
        self.focus()

    def focus(self):
        self.user32.SetForegroundWindow(self.window)
        time.sleep(0.15)
        if self.user32.GetForegroundWindow() != self.window:
            self.user32.keybd_event(0x12, 0, 0, 0)
            self.user32.SetForegroundWindow(self.window)
            self.user32.keybd_event(0x12, 0, 2, 0)
            time.sleep(0.15)
        assert self.user32.GetForegroundWindow() == self.window, "The isolated Herdr window did not gain focus"

    def move(self, x, y):
        assert self.user32.GetForegroundWindow() == self.window, "The isolated Herdr window lost focus"
        point = wintypes.POINT(x, y)
        assert self.user32.ClientToScreen(self.window, ctypes.byref(point))
        assert self.user32.SetCursorPos(point.x, point.y)
        time.sleep(0.12)

    def button(self, flags):
        self.user32.mouse_event(flags, 0, 0, 0, 0)

    def click(self, x, y):
        self.move(x, y)
        self.button(2)
        self.button(4)
        time.sleep(0.2)

    def capture(self, name):
        path = self.evidence / f"{name}.png"
        self.command("shot", str(path))
        with Image.open(path) as image:
            return image.convert("RGB")

    def command(self, *args):
        return subprocess.check_output([self.app, *args], encoding="utf-8")

    def drag(self, x, start, delta, name):
        self.move(x, start - 1)
        self.button(2)
        try:
            self.move(x - 34, start - 1 + delta)
            return preview_boundary(self.capture(name))
        finally:
            self.button(4)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", required=True, type=Path)
    parser.add_argument("--window", required=True, type=int, help="HWND of the isolated Herdr window")
    parser.add_argument("--evidence", required=True, type=Path)
    args = parser.parse_args()
    assert os.environ.get("HERDR_APP_HOME") and os.environ.get("HC_SESSION"), "Set the isolated Herdr profile and core session"
    args.evidence.mkdir(parents=True, exist_ok=True)
    window = HerdrWindow(args.app, args.window, args.evidence)
    status = json.loads(window.command("status"))
    assert status["layout"] == "swifttree" and not status["overlays"] and not status["errors"], status

    files = window.capture("tree")
    file_x = files.width - 310
    window.click(file_x, 112)
    window.move(files.width - 395, 200)
    opened = window.capture("preview-before")
    original = preview_boundary(opened)
    assert original is not None, "The first file did not open a preview"

    divider_x = files.width - 193
    raised = window.drag(divider_x, original, -104, "preview-drag-up-held")
    assert raised is not None and abs(raised - (original - 104)) <= 3, (
        f"Dragging up while pressed should move the preview boundary from {original} to about {original - 104}; observed {raised}"
    )

    lowered = window.drag(divider_x, raised, 62, "preview-drag-down-held")
    assert lowered is not None and abs(lowered - (raised + 62)) <= 3, (
        f"Dragging down while pressed should move the preview boundary from {raised} to about {raised + 62}; observed {lowered}"
    )

    first_file = window.capture("preview-after-drags")
    window.click(file_x, 140)
    second_file = window.capture("preview-file-switch")
    assert preview_boundary(second_file) == lowered, "Switching files changed the divider"
    assert preview_title_pixels(first_file, lowered) != preview_title_pixels(second_file, lowered), (
        "The second file did not replace the preview"
    )
    window.click(files.width - 32, lowered + 17)
    assert preview_boundary(window.capture("preview-closed")) is None, "The preview close button did not close it"
    window.click(file_x, 140)
    window.move(files.width - 395, 200)
    reopened = window.capture("preview-reopened")
    assert preview_boundary(reopened) == lowered, "Reopening the preview lost the adjusted height"
    assert preview_title_pixels(reopened, lowered) == preview_title_pixels(second_file, lowered), "The second file did not reopen"
    print(f"PASS preview resize: {original} -> {raised} -> {lowered}, kept after file switch and reopen")


if __name__ == "__main__":
    main()

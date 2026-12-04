"""Verify the first expanded preview frame from the native Files Expand button."""

import argparse
import asyncio
from pathlib import Path
import runpy
from threading import Event
import time

from PIL import Image
from windows_capture import WindowsCapture
from assert_herdr_panel import recognize_panel


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--window", type=int, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--expand", type=int, nargs=2, required=True)
    parser.add_argument("--monitor", type=int, default=1, help="Windows Graphics Capture monitor containing Herdr")
    parser.add_argument("--background", required=True)
    parser.add_argument("--foreground", required=True)
    parser.add_argument("--marker", required=True)
    parser.add_argument("--allow-fast-open", action="store_true", help="Allow the body to appear between capture frames")
    parser.add_argument("--trace", type=Path)
    parser.add_argument("--delay-control", type=Path)
    parser.add_argument("--error", action="store_true")
    args = parser.parse_args()
    args.evidence.mkdir(parents=True, exist_ok=True)
    window_type = runpy.run_path(str(Path(__file__).with_name("windows-preview-resize.py")))["HerdrWindow"]
    window = window_type(args.app, args.window, args.evidence)
    trace_start = len(args.trace.read_text().splitlines()) if args.trace else 0
    benchmark = runpy.run_path(str(Path(__file__).parents[1] / "scripts/preview_benchmark.py"))
    user32 = benchmark["u"]
    left, top, right, bottom = benchmark["monitor_rect"](args.window)
    armed = Event()
    frames = []
    started = None
    capture = WindowsCapture(cursor_capture=False, monitor_index=args.monitor)

    @capture.event
    def on_frame_arrived(frame, _control):
        if frame.frame_buffer.shape[:2] != (bottom - top, right - left):
            return
        armed.set()
        stamp = frame.timespan * 100
        if started is None or stamp < started or len(frames) >= 24:
            return
        viewer = user32.GetForegroundWindow()
        if user32.GetWindow(viewer, 4) != args.window:
            return
        x, y, end_x, end_y = benchmark["get_rect"](viewer)
        if left <= x < end_x <= right and top <= y < end_y <= bottom:
            pixels = frame.frame_buffer[y-top:end_y-top, x-left:end_x-left, :3]
            frames.append((stamp, viewer, pixels[:, :, ::-1].copy()))

    @capture.event
    def on_closed():
        pass

    controller = capture.start_free_threaded()
    try:
        window.focus()
        assert armed.wait(5), "No Windows Graphics Capture frame"
        if args.delay_control:
            (args.delay_control / "held").unlink(missing_ok=True)
            (args.delay_control / "hold").touch()
        started = time.perf_counter_ns()
        benchmark["click"](args.window, args.expand)
        time.sleep(1)
        if args.delay_control:
            assert (args.delay_control / "held").exists(), "The SSH relay did not hold a response"
    finally:
        if args.delay_control:
            (args.delay_control / "hold").unlink(missing_ok=True)
        controller.stop()
        controller.wait()

    viewer = user32.GetForegroundWindow()
    try:
        assert user32.GetWindow(viewer, 4) == args.window, "Expand did not open the owned preview"
        loading = inspect_loading(frames, args.evidence, started, viewer)
        if loading:
            assert_colors(loading, args.background, args.foreground, "Loading preview")
        assert loading or args.error or args.allow_fast_open, "No loading label was captured before the result"
        result = capture_result(viewer, args.marker, args.evidence)
        if args.error:
            assert_colors(result, args.background, args.foreground, args.marker)
        if args.trace:
            events = args.trace.read_text().splitlines()[trace_start:]
            theme = f"theme/{args.background}/{args.foreground}"
            start = next(index for index, event in enumerate(events) if " show/" in event)
            assert events[start - 1].endswith(" " + theme), f"Host did not apply {theme} before show: {events}"
            print(events[start - 1], events[start], sep="\n")
    finally:
        if user32.GetWindow(user32.GetForegroundWindow(), 4) == args.window:
            benchmark["escape"](args.window)


def inspect_loading(frames, evidence, started, viewer):
    first = evidence / "first.png"
    loading = evidence / "loading.png"
    first_painted = None
    for stamp, captured_viewer, pixels in frames:
        if captured_viewer != viewer:
            continue
        # The foreground HWND can change before the desktop capture shows it.
        # Identify the first frame with the preview's own title, including
        # frames in which the client is blank, stale or only partially drawn.
        Image.fromarray(pixels).save(loading)
        title = asyncio.run(recognize_panel(loading, [0, 0, 510, 52], 2))
        if "expanded preview" not in title.casefold():
            continue
        if first_painted is None:
            first_painted = stamp
            Image.fromarray(pixels).save(first)
        if "Loading preview" in asyncio.run(recognize_panel(loading, status_crop(pixels.shape[1], pixels.shape[0]), 2)):
            print(f"HWND={viewer}, click QPC={started}, first frame QPC={first_painted}, loading QPC={stamp}", flush=True)
            assert stamp == first_painted, f"The first painted preview frame lacked its loading label: {first}"
            return loading
    loading.unlink(missing_ok=True)
    print(f"HWND={viewer}, click QPC={started}, no composed loading label", flush=True)
    return None


def capture_result(viewer, marker, evidence):
    capture_viewer = runpy.run_path(str(Path(__file__).with_name("windows-preview-double-click.py")))["capture_viewer"]
    result = evidence / "result.png"
    deadline = time.monotonic() + 10
    while True:
        capture_viewer(viewer, result)
        with Image.open(result) as image:
            crop = [0, 0, image.width, image.height]
        observed = asyncio.run(recognize_panel(result, crop, 1))
        if marker in observed:
            return result
        assert time.monotonic() < deadline, f"Expected {marker!r}, saw {observed!r}"


def status_crop(width, height):
    return [width // 2 - 250, height // 2 - 40, 500, 115]


def assert_colors(path, background, foreground, label):
    with Image.open(path) as frame:
        crop = status_crop(frame.width, frame.height)
        text_pixels = frame.crop((crop[0], crop[1], crop[0] + crop[2], crop[1] + crop[3])).convert("RGB")
        expected_background = tuple(bytes.fromhex(background))
        expected_foreground = tuple(bytes.fromhex(foreground))
        actual_background = text_pixels.getpixel((0, 0))
        assert actual_background == expected_background, (
            f"{label}: background {actual_background} != {expected_background} in {path}"
        )
        # GDI antialiases the narrow label strokes, so the composed foreground
        # can be a blend of the requested ink and the background.
        foreground_distance = sum(abs(a - b) for a, b in zip(expected_foreground, expected_background))
        closest = min(sum(abs(a - b) for a, b in zip(pixel, expected_foreground))
                      for pixel in text_pixels.get_flattened_data())
        assert closest < foreground_distance / 3, f"{label}: foreground too far from {expected_foreground} in {path}"
    text = asyncio.run(recognize_panel(path, crop, 2))
    assert label in text, f"Expected {label!r}, saw {text!r} in {path}"


if __name__ == "__main__":
    main()

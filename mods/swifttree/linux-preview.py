"""Read bounded text previews from regular Linux files."""

import codecs
import io
import json
import os
import stat
import sys


PAGE_BYTES = 4096
PREVIEW_BYTES = 64 * 1024
CONTEXT_COLUMNS = 8192


def version(info):
    return f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"


def page(file, size, offset):
    file.seek(offset)
    data = file.read(min(PAGE_BYTES, PREVIEW_BYTES - offset))
    partial = offset + len(data) < size
    decoder = codecs.getincrementaldecoder("utf-8")()
    text = decoder.decode(data, final=not partial)
    if partial and text.endswith("\r"):
        text = text[:-1]
    next_offset = offset + len(text.encode("utf-8"))
    if offset == 0:
        text = text.removeprefix("\ufeff")
    if "\0" in text:
        raise ValueError("Binary file")
    return {
        "text": text,
        "partial": partial,
        "nextOffset": next_offset if partial and offset < next_offset < PREVIEW_BYTES else None,
    }


def context(file, line, column):
    reader = io.TextIOWrapper(file, encoding="utf-8-sig", newline="\n")
    start_line = max(1, line - 20)
    lines = []
    for number in range(1, line + 21):
        # Keep only the requested UTF-16 window even for a very long line.
        start = 2 * (column if number == line else 0)
        end = start + 2 * CONTEXT_COLUMNS
        row = bytearray()
        cursor = 0
        chunk = reader.readline(8192)
        if not chunk:
            break
        while chunk:
            if "\0" in chunk:
                raise ValueError("Binary file")
            if start_line <= number and cursor < end:
                encoded = chunk.encode("utf-16-le")
                row.extend(encoded[max(0, start - cursor):max(0, end - cursor)])
                cursor += len(encoded)
            if chunk.endswith("\n"):
                break
            chunk = reader.readline(8192)
        if number >= start_line:
            lines.append(row.decode("utf-16-le", errors="ignore").removesuffix("\n").removesuffix("\r"))
    reader.detach()
    return {"startLine": start_line, "lines": lines, "columns": CONTEXT_COLUMNS}


def read(action, path, expected, args):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as file:
        info = os.fstat(file.fileno())
        snapshot = version(info)
        if not stat.S_ISREG(info.st_mode) or (expected and expected != snapshot):
            return None
        if action == "page":
            offset, = map(int, args)
            if not 0 <= offset < PREVIEW_BYTES or offset > info.st_size:
                return None
            result = page(file, info.st_size, offset)
        elif action == "match":
            line, column = map(int, args)
            if line < 1 or column < 0:
                return None
            result = context(file, line, column)
        else:
            return None
        if snapshot != version(os.fstat(file.fileno())) or snapshot != version(os.stat(path)):
            return None
        return {**result, "version": snapshot}


if __name__ == "__main__":
    action, path, expected, *args = sys.argv[1:]
    try:
        print(json.dumps(read(action, path, expected, args)))
    except (OSError, ValueError):
        print("null")

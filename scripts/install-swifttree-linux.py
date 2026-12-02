#!/usr/bin/env python3
"""Install SwiftTree in a running Linux Herdr profile."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


def find_blocks(node, block_id):
    if node.get("id") == block_id:
        yield node
    for child in node.get("children", ()):
        yield from find_blocks(child, block_id)


def install(app_home, herdr):
    layout_file = app_home / "layouts/swifttree.json"
    keys_file = app_home / "keys.json"
    mod = app_home / "mods/swifttree"
    environment = dict(os.environ, HERDR_APP_HOME=str(app_home))

    def layout_command(*args):
        subprocess.run([herdr, "do", *args], env=environment, check=True)

    if not layout_file.exists():
        layout_command("layout.clone", "--name", "main", "--as", "swifttree")
        for _ in range(30):
            if layout_file.is_file():
                break
            time.sleep(0.1)
    layout = json.loads(layout_file.read_text(encoding="utf-8"))
    files, = find_blocks(layout, "files")
    if files["type"] != "block" or files["content"]["mod"] not in ("files", "swifttree"):
        raise ValueError("The SwiftTree layout must have its original Files block ID")
    files["content"]["mod"] = "swifttree"
    if not any(find_blocks(layout, "swifttree-preview-warmup")):
        layout["children"].insert(0, {
            "id": "swifttree-preview-warmup",
            "type": "block",
            "resizable": False,
            "size": {"px": 0},
            "content": {"mod": "swifttree", "props": {"role": "preview-warmup"}},
        })

    keys = json.loads(keys_file.read_text(encoding="utf-8"))
    bindings = keys.setdefault("layout:swifttree", {})
    terminal = keys.get("terminal", {})
    global_keys = keys.get("global", {})
    filename = "swifttree.search-filenames"
    if bindings.get("ctrl-p") in (None, "mod.open:swifttree"):
        bindings["ctrl-p"] = filename
    if bindings.get("ctrl-p") != filename or "ctrl-p" in terminal:
        print("An existing Ctrl+P binding can take precedence over SwiftTree file search.")
    content = "swifttree.search-content"
    release_terminal_find = terminal.get("ctrl-shift-f") == "terminal.search"
    can_move_terminal_find = terminal.get("ctrl-shift-g") == "terminal.search" or not any(
        "ctrl-shift-g" in group for group in (terminal, global_keys, bindings)
    )
    if (bindings.get("ctrl-shift-f") not in (None, content)
            or global_keys.get("ctrl-shift-f") not in (None, content)
            or ("ctrl-shift-f" in terminal and not (release_terminal_find and can_move_terminal_find))):
        print("Existing Ctrl+Shift+F or Ctrl+Shift+G bindings conflict with SwiftTree content search.")
    else:
        if release_terminal_find:
            terminal["ctrl-shift-g"] = terminal.pop("ctrl-shift-f")
        bindings["ctrl-shift-f"] = content

    source = Path(__file__).resolve().parents[1] / "mods/swifttree"
    with tempfile.TemporaryDirectory(prefix=".swifttree-install-", dir=app_home) as temporary:
        stage = Path(temporary)
        (stage / "mod").mkdir()
        for item in source.iterdir():
            if item.is_file() and item.suffix in (".js", ".json", ".py", ".svg"):
                shutil.copy2(item, stage / "mod" / item.name)
        (stage / "layout").write_text(json.dumps(layout, indent=2), encoding="utf-8")
        (stage / "keys").write_text(json.dumps(keys, indent=2), encoding="utf-8")
        applied = []
        try:
            for name, destination in (("mod", mod), ("layout", layout_file), ("keys", keys_file)):
                backup = stage / (name + ".previous")
                if destination.exists():
                    destination.rename(backup)
                applied.append((name, destination, backup))
                (stage / name).replace(destination)
            layout_command("layout.switch", "--name", "swifttree")
        except BaseException:
            for name, destination, backup in reversed(applied):
                if destination.exists():
                    destination.rename(stage / (name + ".rejected"))
                if backup.exists():
                    backup.rename(destination)
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--herdr-app", default="herdr-app")
    default_home = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "herdr-app"
    parser.add_argument("--app-home", type=Path, default=os.environ.get("HERDR_APP_HOME") or default_home)
    arguments = parser.parse_args()
    profile = arguments.app_home.resolve(strict=True)
    with (profile / ".swifttree-install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        install(profile, arguments.herdr_app)

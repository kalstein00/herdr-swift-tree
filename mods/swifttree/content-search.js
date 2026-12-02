const MAX_RESULT_RECORDS = 3000;

// Leave room for stderr and base64 encoding inside Herdr's 8 MiB exec response.
const REMOTE_SEARCH = `
  if ! command -v rg >/dev/null; then
    printf 'cannot start rg: program not found\\n' >&2
    exit 127
  fi
  {
    rg "$@"
    printf '\\nswifttree-rg-exit:%s\\n' "$?" >&2
  } | { head -c 4194304 && cat >/dev/null; }
`;

async function runSearch(exec, machine, args) {
  if (!machine) return exec("rg", args);

  const result = await exec("sh", ["-c", REMOTE_SEARCH, "sh", ...args], { on: machine });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Remote ripgrep launch failed.");
  // The draining pipeline reports its own status; rg's status follows its stderr.
  const status = result.stderr.match(/\nswifttree-rg-exit:(\d+)\n$/);
  if (!status) throw new Error("Missing remote ripgrep exit status.");
  return { code: Number(status[1]), stdout: result.stdout, stderr: result.stderr.slice(0, status.index) };
}

function characterOffset(text, byteOffset) {
  let bytes = 0;
  let offset = 0;
  for (const character of text) {
    if (bytes >= byteOffset) break;
    const codePoint = character.codePointAt(0);
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    offset += character.length;
  }
  return offset;
}

export async function searchContents(exec, root, query, includeHidden) {
  const linuxPath = root.machine || root.folder.startsWith("/");
  const glob = linuxPath ? "--glob" : "--iglob";
  const args = [
    "--no-config", "--no-mmap", "--json", "--fixed-strings", "--ignore-case",
    glob, "!.git", glob, "!**/.git/**",
  ];
  if (includeHidden) args.push("--hidden");
  args.push("--regexp", query, "--", root.folder);
  const { code, stdout, stderr } = await runSearch(exec, root.machine, args);
  if (code === 1) return { files: [], partial: false };
  if (code !== 0) throw new Error(stderr?.trim() || "ripgrep could not complete the search.");

  const files = new Map();
  const pending = new Map();
  const records = stdout.split("\n");
  // Herdr can cut stdout mid-record without exposing the truncation flag.
  records.pop();
  let complete = false;
  // Bound the number of records processed on the UI thread for broad queries.
  for (const record of records.slice(0, MAX_RESULT_RECORDS)) {
    if (!record) continue;
    const { type, data } = JSON.parse(record);
    if (type === "summary") {
      complete = true;
      continue;
    }
    if (type === "end") {
      const path = data.path.text;
      const file = pending.get(path);
      // The end record is where ripgrep reports late binary detection.
      if (file && data.binary_offset == null) files.set(path, file);
      pending.delete(path);
      continue;
    }
    if (type !== "match") continue;
    const path = data.path.text;
    const text = data.lines.text?.replace(/\r?\n$/, "");
    const match = data.submatches[0];
    if (!path || text == null || !match) continue;
    let file = pending.get(path);
    if (!file) {
      const trailing = linuxPath ? /\/+$/ : /[\\/]+$/;
      const separator = linuxPath ? "/" : /[\\/]/;
      const relative = path.slice(root.folder.replace(trailing, "").length + 1);
      file = { path, relative, name: path.split(separator).at(-1), matches: [] };
      pending.set(path, file);
    }
    file.matches.push({
      line: data.line_number,
      text,
      start: characterOffset(text, match.start),
      end: characterOffset(text, match.end),
    });
  }
  if (!complete && pending.size) {
    // A cut stream can omit the end record that would flag a later NUL.
    const scan = await runSearch(exec, root.machine, [
      "--no-config", "--no-mmap", "--text", "--files-without-match", "--null",
      "--regexp", "\\x00", "--", ...pending.keys(),
    ]);
    if (scan.code !== 0 && scan.code !== 1) {
      throw new Error(scan.stderr.trim() || "Could not verify the remaining ripgrep results.");
    }
    if (scan.code === 0) {
      for (const path of scan.stdout.split("\0")) {
        if (pending.has(path)) files.set(path, pending.get(path));
      }
    }
  }
  return {
    files: [...files.values()].sort((left, right) => left.relative.localeCompare(right.relative)),
    partial: !complete,
  };
}

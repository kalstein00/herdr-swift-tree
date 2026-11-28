const MAX_RESULT_RECORDS = 3000;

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
  const glob = root.machine ? "--glob" : "--iglob";
  const args = [
    "--no-config", "--no-mmap", "--json", "--fixed-strings", "--ignore-case",
    glob, "!.git", glob, "!**/.git/**",
  ];
  if (includeHidden) args.push("--hidden");
  args.push("--regexp", query, "--", root.folder);
  const options = root.machine ? { on: root.machine } : undefined;
  const { code, stdout, stderr } = await exec("rg", args, options);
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
      const trailing = root.machine ? /\/+$/ : /[\\/]+$/;
      const separator = root.machine ? "/" : /[\\/]/;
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
  return {
    files: [...files.values()].sort((left, right) => left.relative.localeCompare(right.relative)),
    partial: !complete,
  };
}

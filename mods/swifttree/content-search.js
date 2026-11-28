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
  if (code === 1) return [];
  if (code !== 0) throw new Error(stderr?.trim() || "ripgrep could not complete the search.");

  const files = new Map();
  for (const record of stdout.split("\n")) {
    if (!record) continue;
    const { type, data } = JSON.parse(record);
    if (type === "end" && data.binary_offset != null) {
      files.delete(data.path.text);
      continue;
    }
    if (type !== "match") continue;
    const path = data.path.text;
    const text = data.lines.text?.replace(/\r?\n$/, "");
    const match = data.submatches[0];
    if (!path || text == null || !match) continue;
    let file = files.get(path);
    if (!file) {
      const trailing = root.machine ? /\/+$/ : /[\\/]+$/;
      const separator = root.machine ? "/" : /[\\/]/;
      const relative = path.slice(root.folder.replace(trailing, "").length + 1);
      file = { path, relative, name: path.split(separator).at(-1), matches: [] };
      files.set(path, file);
    }
    file.matches.push({
      line: data.line_number,
      text,
      start: characterOffset(text, match.start),
      end: characterOffset(text, match.end),
    });
  }
  return [...files.values()].sort((left, right) => left.relative.localeCompare(right.relative));
}

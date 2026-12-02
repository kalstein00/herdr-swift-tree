import { Buffer } from "buffer";

const pageBytes = 4096;
const prefixBytes = 64 * 1024;
const rangeBytes = 256 * 1024;
const contextColumns = 8192;

const readRangeScript = String.raw`
export LC_ALL=C TZ=UTC
file_version() { stat -L -c '%d|%i|%s|%y|%z' -- "$1"; }
[ -f "$1" ] || exit 44
exec 3< "$1"
fd=/proc/$$/fd/3
[ -f "$fd" ] || exit 44
version=$(file_version "$fd") || exit 44
[ -z "$4" ] || [ "$4" = "$version" ] || exit 46
printf '%s\n' "$version"
dd bs=65536 iflag=skip_bytes,count_bytes,fullblock skip="$2" count="$3" status=none <&3 | base64 -w 0
[ "$(file_version "$fd")" = "$version" ] && [ "$(file_version "$1")" = "$version" ] || exit 46
`;

function decodePrefix(bytes, final) {
  let end = bytes.length;
  if (!final && end) {
    let lead = end - 1;
    while (lead >= 0 && (bytes[lead] & 0xc0) === 0x80) lead--;
    if (lead >= 0) {
      const byte = bytes[lead];
      const width = byte < 0x80 ? 1 : byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4;
      if (end - lead < width) end = lead;
    }
  }
  const data = bytes.subarray(0, end);
  const text = data.toString("utf8");
  if (text.includes("\0") || Buffer.from(text, "utf8").toString("base64") !== data.toString("base64")) {
    return null;
  }
  return { text, count: end };
}

export function createLinuxRemotePreview(exec) {
  async function range(file, offset, limit, current) {
    if (!file.path.startsWith("/") || !current()) return null;
    try {
      const { code, stdout } = await exec("sh", [
        "-c", readRangeScript, "swifttree-preview", file.path, String(offset), String(limit), file.version ?? "",
      ], { on: file.machine, timeout: 8000 });
      if (!current() || code !== 0) return null;
      const delimiter = stdout.indexOf("\n");
      if (delimiter < 0) return null;
      const version = stdout.slice(0, delimiter);
      const size = Number(version.split("|")[2]);
      const bytes = Buffer.from(stdout.slice(delimiter + 1), "base64");
      if (!Number.isSafeInteger(size) || size < offset || bytes.length !== Math.min(limit, size - offset)
        || (file.version && version !== file.version)) return null;
      const atEnd = offset + bytes.length === size;
      const decoded = decodePrefix(bytes, atEnd);
      return decoded && { ...decoded, atEnd, version };
    } catch {
      return null;
    }
  }

  return {
    async readPage(path, machine, offset, version, current) {
      const result = await range({ path, machine, version }, offset, Math.min(pageBytes, prefixBytes - offset), current);
      if (!result) return null;
      let { text, count } = result;
      if (!result.atEnd && text.endsWith("\r")) {
        text = text.slice(0, -1);
        count--;
      }
      if (offset === 0 && text.startsWith("\uFEFF")) text = text.slice(1);
      const next = offset + count;
      return { text, partial: !result.atEnd, version: result.version,
        nextOffset: !result.atEnd && next > offset && next < prefixBytes ? next : null };
    },
    async readMatch(file, current) {
      const startLine = Math.max(1, file.line - 20);
      const endLine = file.line + 20;
      const lines = [];
      let offset = 0;
      let number = 1;
      let column = 0;
      let row = "";
      let version = file.version;
      while (current() && number <= endLine) {
        const result = await range({ ...file, version }, offset, rangeBytes, current);
        if (!result || (!result.count && !result.atEnd)) return null;
        const parts = (offset === 0 ? result.text.replace(/^\uFEFF/, "") : result.text).split("\n");
        for (let index = 0; index < parts.length && number <= endLine; index++) {
          const part = parts[index];
          const from = number === file.line ? file.column : 0;
          if (number >= startLine) row += part.slice(Math.max(0, from - column), Math.max(0, from + contextColumns - column));
          column += part.length;
          if (index < parts.length - 1 || result.atEnd) {
            if (number >= startLine) lines.push(row.replace(/[\uD800-\uDBFF]$/, "").replace(/\r$/, ""));
            number++;
            column = 0;
            row = "";
          }
        }
        if (result.atEnd) break;
        offset += result.count;
        version = result.version;
      }
      return current() ? { startLine, lines, columns: contextColumns } : null;
    },
  };
}

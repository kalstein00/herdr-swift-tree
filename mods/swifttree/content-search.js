const MAX_RESULT_RECORDS = 3000;
const REMOTE_OUTPUT_LIMIT = 4194304;
const REMOTE_PAGE_LIMIT = 32768;

// Leave room for stderr and base64 encoding inside Herdr's 8 MiB exec response.
const REMOTE_SEARCH = `
  if ! command -v rg >/dev/null; then
    printf 'cannot start rg: program not found\\n' >&2
    exit 127
  fi
  {
    rg "$@"
    printf '\\nswifttree-rg-exit:%s\\n' "$?" >&2
  } | { stdbuf -o0 head -c ${REMOTE_OUTPUT_LIMIT} && cat >/dev/null; }
`;

async function runSearch(exec, machine, args) {
  if (!machine) return exec("rg", args);

  const result = await exec("sh", ["-c", REMOTE_SEARCH, "sh", ...args], { on: machine });
  return remoteStatus(result);
}

function remoteStatus(result) {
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

function searchArguments(root, query, includeHidden) {
  const linuxPath = root.machine || root.folder.startsWith("/");
  const glob = linuxPath ? "--glob" : "--iglob";
  const args = [
    "--no-config", "--no-mmap", "--json", "--fixed-strings", "--ignore-case",
    glob, "!.git", glob, "!**/.git/**",
  ];
  if (includeHidden) args.push("--hidden");
  args.push("--regexp", query, "--", root.folder);
  return args;
}

function createContentResults(root) {
  const linuxPath = root.machine || root.folder.startsWith("/");
  const confirmed = new Map();
  const pending = new Map();
  let complete = false;
  let count = 0;
  function accept(record) {
    if (!record || count++ >= MAX_RESULT_RECORDS) return false;
    const { type, data } = JSON.parse(record);
    if (type === "summary") {
      complete = true;
      return false;
    }
    if (type === "end") {
      const path = data.path.text;
      const file = pending.get(path);
      // The end record is where ripgrep reports late binary detection.
      if (file && data.binary_offset == null) confirmed.set(path, file);
      pending.delete(path);
      return Boolean(file && data.binary_offset == null);
    }
    if (type !== "match") return false;
    const path = data.path.text;
    const text = data.lines.text?.replace(/\r?\n$/, "");
    const match = data.submatches[0];
    if (!path || text == null || !match) return false;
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
    return false;
  }
  function files() {
    return [...confirmed.values()].sort((left, right) => left.relative.localeCompare(right.relative));
  }
  return {
    accept,
    files,
    async finish(exec, { code, stderr }) {
      if (code === 1) return { files: [], partial: false };
      if (code !== 0) throw new Error(stderr?.trim() || "ripgrep could not complete the search.");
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
            if (pending.has(path)) confirmed.set(path, pending.get(path));
          }
        }
      }
      return { files: files(), partial: !complete };
    },
  };
}

export async function searchContents(exec, root, query, includeHidden) {
  const result = await runSearch(exec, root.machine, searchArguments(root, query, includeHidden));
  const results = createContentResults(root);
  if (result.code === 0) {
    const records = result.stdout.split("\n");
    // Herdr can cut stdout mid-record without exposing the truncation flag.
    records.pop();
    for (const record of records.slice(0, MAX_RESULT_RECORDS)) results.accept(record);
  }
  return results.finish(exec, result);
}

const WRITE_REMOTE_RESULTS = String.raw`
directory=$1
shift
(
  ${REMOTE_SEARCH}
) > "$directory/results"
`;

const PREPARE_REMOTE_RESULTS = String.raw`
find /tmp -regextype posix-extended -maxdepth 1 -type d -uid "$(id -u)" -mmin +10 \
  -regex '/tmp/swifttree-content-[A-Za-z0-9]{10}' -exec sh -c '
    for directory do
      rm -f -- "$directory/results"
      rmdir -- "$directory"
    done
  ' sh {} + 2>/dev/null
exec mktemp -d /tmp/swifttree-content-XXXXXXXXXX
`;

const READ_REMOTE_PAGE = String.raw`
export LC_ALL=C
file=$1/results
offset=$2
# Keep the private results directory current while a consumer is reading.
[ -d "$1" ] && touch -c -- "$1" || exit 1
if [ ! -f "$file" ]; then [ "$3" != settled ]; exit $?; fi
# A sentinel preserves the final newlines across command substitution.
data=$(dd if="$file" bs=${REMOTE_PAGE_LIMIT} iflag=skip_bytes,count_bytes skip="$offset" count=${REMOTE_PAGE_LIMIT} status=none && printf .) || exit 1
hex=$(printf '%s' "${"${data%.}"}" | od -An -v -tx1) || exit 1
printf '%s' "$hex" | tr -d ' \n'
`;

function finalRecordBoundary(hex) {
  let end = hex.lastIndexOf("0a");
  while (end >= 0 && end % 2 !== 0) {
    end = hex.lastIndexOf("0a", end - 1);
  }
  return end < 0 ? 0 : end + 2;
}

export async function searchRemoteContents(access, search, root, query, includeHidden, current, wait, publish) {
  const options = { on: root.machine };
  const prepared = await access.exec("sh", ["-c", PREPARE_REMOTE_RESULTS, "swifttree-prepare"], options);
  const directory = prepared.stdout.trim();
  if (prepared.code !== 0 || !/^\/tmp\/swifttree-content-[A-Za-z0-9]{10}$/.test(directory)) {
    throw new Error(prepared.stderr.trim() || "Could not create the remote search results file.");
  }

  let producer;
  let settled = false;
  try {
    if (!current()) return null;
    let outcome;
    let failure;
    producer = search.exec("sh", [
      "-c", WRITE_REMOTE_RESULTS, "swifttree-search", directory, "--line-buffered", ...searchArguments(root, query, includeHidden),
    ], options).then(result => { outcome = result; }, error => { failure = error; })
      .finally(() => { settled = true; });
    const results = createContentResults(root);
    let offset = 0;
    let unfinished = "";
    while (current()) {
      const alreadySettled = settled;
      const page = await search.exec("sh", ["-c", READ_REMOTE_PAGE, "swifttree-page",
        directory, String(offset), alreadySettled ? "settled" : "running"], options);
      if (!current()) return null;
      if (page.code !== 0) throw new Error("Could not read the remote search results.");
      const hex = page.stdout;
      const size = hex.length / 2;
      if (!Number.isInteger(size) || size > Math.min(REMOTE_PAGE_LIMIT, REMOTE_OUTPUT_LIMIT - offset)
        || !/^[0-9a-f]*$/.test(hex)) throw new Error("Incomplete remote search results.");
      if (!size) {
        if (alreadySettled) break;
        await wait();
        continue;
      }
      offset += size;
      const end = finalRecordBoundary(hex);
      if (!end) {
        unfinished += hex;
        continue;
      }
      const records = decodeURIComponent((unfinished + hex.slice(0, end)).replace(/../g, "%$&"));
      unfinished = hex.slice(end);
      let added = false;
      for (const record of records.split("\n")) {
        if (results.accept(record)) added = true;
      }
      if (added) publish(results.files());
    }
    if (!current()) return null;
    if (failure) throw failure;
    return await results.finish(search.exec, remoteStatus(outcome));
  } finally {
    if (producer && !settled) {
      search.cancel();
      await producer;
    }
    const cleanup = { ...options, timeout: 3000 };
    await access.exec("rm", ["-f", "--", directory + "/results"], cleanup)
      .then(() => access.exec("rmdir", ["--", directory], cleanup)).catch(() => {});
  }
}

import { mkdir, rmdir, unlink, writeFile } from "fs/promises";
import { windowsHelperPath } from "./windows-directory.js";

const MAX_RESULT_RECORDS = 3000;
const SEARCH_RECORD_BATCH = 64;
const SEARCH_PARSE_BUDGET = 4;
const SEARCH_OUTPUT_LIMIT = 4194304;
const SEARCH_PAGE_LIMIT = 32768;

// Leave room for stderr and base64 encoding inside Herdr's 8 MiB exec response.
const REMOTE_SEARCH = `
  if ! command -v rg >/dev/null; then
    printf 'cannot start rg: program not found\\n' >&2
    exit 127
  fi
  {
    rg "$@"
    printf '\\nswifttree-rg-exit:%s\\n' "$?" >&2
  } | { stdbuf -o0 head -c ${SEARCH_OUTPUT_LIMIT} && cat >/dev/null; }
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
  if (byteOffset === 0) return 0;
  const firstNonAscii = text.search(/[^\x00-\x7f]/);
  if (firstNonAscii < 0 || byteOffset <= firstNonAscii) return Math.min(byteOffset, text.length);

  let bytes = firstNonAscii;
  let offset = firstNonAscii;
  while (offset < text.length && bytes < byteOffset) {
    const codePoint = text.codePointAt(offset);
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    offset += codePoint > 0xffff ? 2 : 1;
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
    async finish(verify, { code, stderr }) {
      if (code === 1) return { files: [], partial: false };
      if (code !== 0) throw new Error(stderr?.trim() || "ripgrep could not complete the search.");
      if (!complete && pending.size) {
        // A cut stream can omit the end record that would flag a later NUL.
        const scan = await verify([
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
  return results.finish(args => runSearch(exec, root.machine, args), result);
}

const WRITE_REMOTE_RESULTS = String.raw`
directory=$1
cd -- "$2" || exit 2
shift 2
(
  ${REMOTE_SEARCH}
) > "$directory/results"
`;

const WRITE_LOCAL_RESULTS = String.raw`
directory=$1
cd -- "$2" || exit 2
shift 2
if ! command -v rg >/dev/null; then
    printf 'cannot start rg: program not found\n' >&2
    exit 127
fi
mkfifo -- "$directory/pipe" || exit 2
rg "$@" > "$directory/pipe" &
worker=$!
{ stdbuf -o0 head -c ${SEARCH_OUTPUT_LIMIT} && cat >/dev/null; } < "$directory/pipe" > "$directory/results" &
drain=$!
while kill -0 "$worker" 2>/dev/null; do
    if [ -f "$directory/cancel" ]; then
        kill "$worker" 2>/dev/null
        break
    fi
    sleep 0.05
done
wait "$worker"
status=$?
wait "$drain" || exit 2
exit "$status"
`;

const LAUNCH_LOCAL_RESULTS = String.raw`
directory=$1
script=$2
shift 2
command -v setsid >/dev/null && command -v timeout >/dev/null || exit 2
setsid --fork sh -c '
  directory=$1
  script=$2
  shift 2
  capture() {
    mkfifo -- "$directory/stderr.pipe" || return 2
    { head -c ${SEARCH_PAGE_LIMIT} && cat >/dev/null; } < "$directory/stderr.pipe" > "$directory/stderr" &
    diagnostics=$!
    timeout --kill-after=1s 28s sh -c "$script" swifttree-search "$directory" "$@" 2> "$directory/stderr.pipe"
    status=$?
    wait "$diagnostics" || return 2
    return "$status"
  }
  capture "$@"
  printf "%s\n" "$?" > "$directory/exit.partial" && mv -- "$directory/exit.partial" "$directory/exit"
' swifttree-writer "$directory" "$script" "$@" </dev/null >/dev/null 2>&1
`;

const READ_LOCAL_STATUS = String.raw`
[ -f "$1/exit" ] || exit 1
cat -- "$1/exit" || exit 2
if [ -f "$1/stderr" ]; then cat -- "$1/stderr" >&2; fi
`;

const WAIT_LOCAL_CLEANUP = String.raw`
[ -f "$1/exit" ] && exit 0
touch -- "$1/cancel" || exit 2
for attempt in 1 2 3 4 5 6 7 8 9 10; do
    [ -f "$1/exit" ] && exit 0
    sleep 0.1
done
exit 1
`;

const PREPARE_REMOTE_RESULTS = String.raw`
find /tmp -regextype posix-extended -maxdepth 1 -type d -uid "$(id -u)" -mmin +10 \
  -regex '/tmp/swifttree-content-[A-Za-z0-9]{10}' -exec sh -c '
    for directory do
      rm -f -- "$directory/results" "$directory/pipe" "$directory/cancel" "$directory/stderr" "$directory/stderr.pipe" "$directory/exit.partial" "$directory/exit"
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
hex=$(od -An -v -tx1 -j "$offset" -N ${SEARCH_PAGE_LIMIT} -- "$file") || exit 1
hex=$(printf '%s' "$hex" | tr -d ' \n') || exit 1
# Encode whole bytes before the page reaches the JavaScript parser.
printf '%s' "$hex" | sed 's/../%&/g'
`;

function finalByteBoundary(encoded, delimiter) {
  const end = encoded.lastIndexOf(delimiter);
  return end < 0 ? 0 : end + 3;
}

function validatedPage(page, offset) {
  if (page.code !== 0) throw new Error("Could not read the search results.");
  const encoded = page.stdout;
  const size = encoded.length / 3;
  if (!Number.isInteger(size) || size > Math.min(SEARCH_PAGE_LIMIT, SEARCH_OUTPUT_LIMIT - offset)
    || !/^(?:%[0-9a-f]{2})*$/.test(encoded)) throw new Error("Incomplete search results.");
  return encoded;
}

function scratchExclusion(folder, parent, pattern, windows = false) {
  const normalize = path => (windows ? path.replace(/\\/g, "/") : path).replace(/\/+$/, "");
  const root = normalize(folder);
  const location = normalize(parent);
  const prefix = root + "/";
  const comparable = path => windows ? path.toLowerCase() : path;
  if (comparable(location) === comparable(root)) return [windows ? "--iglob" : "--glob", "!/" + pattern + "/"];
  if (!comparable(location).startsWith(comparable(prefix))) return [];
  const relative = location.slice(prefix.length).replace(/[\\*?{}\[\]]/g, "\\$&");
  return [windows ? "--iglob" : "--glob", "!/" + relative + "/" + pattern + "/"];
}

async function startLocalPosixSearch(access, directory, folder, args, wait) {
  // Keep the Herdr command channel available for result pages and previews.
  const launch = await access.exec("sh", ["-c", LAUNCH_LOCAL_RESULTS, "swifttree-launch", directory,
    WRITE_LOCAL_RESULTS, folder, ...args]);
  if (launch.code !== 0) throw new Error(launch.stderr.trim() || "Could not launch ripgrep search.");
  const deadline = Date.now() + 32000;
  while (Date.now() < deadline) {
    const state = await access.exec("sh", ["-c", READ_LOCAL_STATUS, "swifttree-status", directory]);
    if (state.code === 0 && /^\d+\s*$/.test(state.stdout)) {
      return { code: Number(state.stdout), stderr: state.stderr };
    }
    if (state.code !== 1) throw new Error("Could not read the ripgrep exit status.");
    await wait();
  }
  throw new Error("Ripgrep did not report its exit status.");
}

async function preparePosixTransport(access, search, root, wait) {
  const options = { on: root.machine };
  const prepared = await access.exec("sh", ["-c", PREPARE_REMOTE_RESULTS, "swifttree-prepare"], options);
  const directory = prepared.stdout.trim();
  if (prepared.code !== 0 || !/^\/tmp\/swifttree-content-[A-Za-z0-9]{10}$/.test(directory)) {
    throw new Error(prepared.stderr.trim() || "Could not create the search results file.");
  }
  const cleanupOptions = { ...options, timeout: 3000 };
  const files = root.machine ? ["results"] : ["results", "pipe", "cancel", "stderr", "stderr.pipe", "exit.partial", "exit"];
  let launchingLocal = false;
  return {
    exclusion: scratchExclusion(root.folder, "/tmp", "swifttree-content-??????????"),
    start: root.machine
      ? args => search.exec("sh", ["-c", WRITE_REMOTE_RESULTS, "swifttree-search", directory, root.folder, ...args], options)
      : args => {
        launchingLocal = true;
        return startLocalPosixSearch(access, directory, root.folder, args, wait);
      },
    read: (offset, status) => search.exec("sh", ["-c", READ_REMOTE_PAGE, "swifttree-page", directory, offset, status], options),
    status: root.machine ? remoteStatus : result => result,
    cancel: root.machine ? undefined : () => access.exec("touch", ["--", directory + "/cancel"], cleanupOptions),
    async cleanup() {
      if (launchingLocal) {
        const state = await access.exec("sh", ["-c", WAIT_LOCAL_CLEANUP, "swifttree-cleanup", directory], cleanupOptions);
        if (state.code !== 0) return;
      }
      await access.exec("rm", ["-f", "--", ...files.map(name => directory + "/" + name)], cleanupOptions);
      await access.exec("rmdir", ["--", directory], cleanupOptions);
    },
  };
}

async function prepareWindowsTransport(search, home, root) {
  const directory = home + "/.swifttree-content-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  await mkdir(directory);
  const helper = windowsHelperPath(home);
  return {
    exclusion: scratchExclusion(root.folder, home, ".swifttree-content-[0-9]*-*", true),
    start: args => search.exec(helper, ["content-search", directory, root.folder, ...args]),
    read: (offset, status) => search.exec(helper, ["content-search-page", directory, offset, status]),
    status: result => result,
    cancel: () => writeFile(directory + "/cancel", ""),
    async cleanup() {
      await unlink(directory + "/results").catch(() => {});
      await unlink(directory + "/cancel").catch(() => {});
      await rmdir(directory);
    },
  };
}

export async function searchRemoteContents(access, search, root, query, includeHidden, current, wait, publish, yieldWork = wait) {
  const transport = await preparePosixTransport(access, search, root);
  const verify = args => runSearch(search.exec, root.machine, args);
  return searchPages(transport, search, root, query, includeHidden, current, wait, publish, verify, yieldWork);
}

export async function searchLocalContents(access, search, home, root, query, includeHidden, current, wait, publish, yieldWork = wait) {
  const prepare = () => root.folder.startsWith("/")
    ? preparePosixTransport(access, search, root, wait)
    : prepareWindowsTransport(search, home, root);
  const transport = await prepare();
  const verify = async args => verifyLocalResults(await prepare(), args, current, wait);
  return searchPages(transport, search, root, query, includeHidden, current, wait, publish, verify, yieldWork);
}

async function verifyLocalResults(transport, args, current, wait) {
  let producer;
  let settled = false;
  try {
    if (!current()) return { code: 1, stdout: "" };
    producer = transport.start(args).finally(() => { settled = true; });
    // Race the short wait with the producer so quiet verification can still be cancelled.
    while (!settled && current()) await Promise.race([producer, wait()]);
    if (!current()) return { code: 1, stdout: "" };
    const outcome = await producer;
    if (outcome.code !== 0) return outcome;
    let encoded = "";
    while (current()) {
      const offset = encoded.length / 3;
      const page = validatedPage(await transport.read(String(offset), "settled"), offset);
      if (!page) break;
      encoded += page;
    }
    // Ignore the final path if the spool cap cut its null terminator.
    const completePaths = encoded.slice(0, finalByteBoundary(encoded, "%00"));
    return { ...outcome, stdout: decodeURIComponent(completePaths) };
  } finally {
    if (producer && !settled) {
      await transport.cancel().catch(() => {});
      await producer.catch(() => {});
    }
    await transport.cleanup().catch(() => {});
  }
}

async function searchPages(transport, search, root, query, includeHidden, current, wait, publish, verify, yieldWork) {
  let producer;
  let settled = false;
  try {
    if (!current()) return null;
    let outcome;
    let failure;
    producer = transport.start([
      "--line-buffered",
      // A root can contain the scratch directory of this or another search.
      ...transport.exclusion,
      ...searchArguments(root, query, includeHidden),
    ])
      .then(result => { outcome = result; }, error => { failure = error; })
      .finally(() => { settled = true; });
    const results = createContentResults(root);
    let offset = 0;
    let unfinished = "";
    while (current()) {
      const alreadySettled = settled;
      if (alreadySettled) {
        if (failure) throw failure;
        const status = transport.status(outcome);
        if (status.code !== 0) return results.finish(verify, status);
      }
      const page = await transport.read(String(offset), alreadySettled ? "settled" : "running");
      if (!current()) return null;
      const encoded = validatedPage(page, offset);
      const size = encoded.length / 3;
      if (!size) {
        if (alreadySettled) break;
        await wait();
        continue;
      }
      offset += size;
      const end = finalByteBoundary(encoded, "%0a");
      if (!end) {
        unfinished += encoded;
        continue;
      }
      const records = decodeURIComponent(unfinished + encoded.slice(0, end)).split("\n");
      unfinished = encoded.slice(end);
      let added = false;
      const count = records.length - 1;
      let started = Date.now();
      let processed = 0;
      for (let index = 0; index < count; index++) {
        if (results.accept(records[index])) added = true;
        processed++;
        if (index + 1 < count && (processed >= SEARCH_RECORD_BATCH || Date.now() - started >= SEARCH_PARSE_BUDGET)) {
          await yieldWork();
          if (!current()) return null;
          started = Date.now();
          processed = 0;
        }
      }
      if (added) publish(results.files());
    }
    if (!current()) return null;
    if (failure) throw failure;
    const result = await results.finish(verify, transport.status(outcome));
    return current() ? result : null;
  } finally {
    if (producer && !settled) {
      await transport.cancel?.().catch(() => {});
      search.cancel();
      await producer;
    }
    await transport.cleanup().catch(() => {});
  }
}

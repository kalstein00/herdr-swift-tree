import { mkdir, readFile, readdir, rmdir, unlink } from "fs/promises";
import { folderPrefix } from "./tree-folders.js";

function gitPathKey(path, ignoreCase) {
  return ignoreCase ? path.replace(/[A-Z]/g, letter => letter.toLowerCase()) : path;
}

async function readGitScope(chunks, ignoreCase, readChunk, current) {
  if (!Number.isSafeInteger(chunks) || chunks < 0 || typeof ignoreCase !== "boolean") {
    throw new Error("Invalid Git file enumeration.");
  }
  const files = new Set();
  const folders = new Set();
  for (let index = 0; index < chunks; index++) {
    if (!current()) return null;
    for (const path of searchRecords(await readChunk(index))) {
      if (!path) continue;
      const normalized = gitPathKey(path.replace(/\/$/, ""), ignoreCase);
      files.add(normalized);
      for (let end = normalized.lastIndexOf("/"); end > 0; end = normalized.lastIndexOf("/", end - 1)) {
        const parent = normalized.slice(0, end);
        if (folders.has(parent)) break;
        folders.add(parent);
      }
    }
  }
  return { files, folders, ignoreCase };
}

function searchRecords(buffer) {
  if (!buffer) return [];
  if (!buffer.endsWith("\0")) throw new Error("Incomplete file enumeration.");
  return buffer.slice(0, -1).split("\0");
}

async function removeGitSearchScratch(directory) {
  for (const name of await readdir(directory).catch(() => [])) {
    if (/^\d+$/.test(name)) await unlink(`${directory}/${name}`).catch(() => {});
  }
  await rmdir(directory).catch(() => {});
}

export async function windowsGitSearchScope(exec, helper, home, root, current) {
  const now = Date.now();
  const scratch = `${home}/.swifttree-search-${now}-${Math.random().toString(36).slice(2)}`;
  await mkdir(scratch);
  try {
    const result = await exec(helper, ["git-search-scope", root, scratch]);
    if (result.code === 44) return null;
    if (result.code !== 0) throw new Error("Git file enumeration did not complete.");
    const { chunks, ignoreCase } = JSON.parse(result.stdout);
    return await readGitScope(chunks, ignoreCase, index => readFile(`${scratch}/${index}`, "utf8"), current);
  } finally {
    await removeGitSearchScratch(scratch);
  }
}

const prepareLinuxSearchScratch = String.raw`
find /tmp -regextype posix-extended -maxdepth 1 -type d -uid "$(id -u)" -mmin +10 \
    -regex '/tmp/\.swifttree-search-[0-9]{13}-[a-z0-9]+' -exec sh -c '
        for old do
            find "$old" -maxdepth 1 -type f \( -name "paths" -o -name "chunk-*" -o -name "supplement-*" \) -delete
            rmdir -- "$old"
        done
    ' sh {} + 2>/dev/null
umask 077
mkdir -- "$2" || exit 1
`;

const splitLinuxSearchPaths = String.raw`
if [ -s "$2/paths" ]; then
    split -d -a 8 -t '\0' -C 512K -- "$2/paths" "$2/chunk-" || exit 1
fi
rm -- "$2/paths" || exit 1
count=$(find "$2" -maxdepth 1 -type f -name 'chunk-*' -printf . | wc -c)
`;

const inlineFirstSearchPage = String.raw`
if [ "$count" -gt 0 ]; then cat -- "$2/chunk-00000000"; fi
`;

const includeFilesSkippedByRipgrep = String.raw`
# Find file links without descending through directory links.
find -P . -mindepth 1 -name .git -prune -o -type l -xtype f -printf '%P\0' \
    > "$2/supplement-links" 2>/dev/null
if [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" = true ]; then
    # Git ignore rules do not remove tracked files. Reject missing paths
    # and paths under a directory that was replaced by a symlink.
    git ls-files -z --cached --ignored --exclude-standard > "$2/supplement-tracked" || exit 1
    xargs -0 -r sh -c '
        for path do
            [ -f "./$path" ] || continue
            parent=$path
            while [ "${"${parent%/*}"}" != "$parent" ]; do
                parent=${"${parent%/*}"}
                [ ! -L "./$parent" ] || continue 2
            done
            printf "%s\0" "$path"
        done
    ' sh < "$2/supplement-tracked" >> "$2/paths" || exit 1
    if [ -s "$2/supplement-links" ]; then
        git check-ignore --stdin -z < "$2/supplement-links" > "$2/supplement-ignored"
        case "$?" in 0|1) ;; *) exit 45;; esac
        LC_ALL=C sort -zu -o "$2/supplement-links" "$2/supplement-links" || exit 1
        LC_ALL=C sort -zu -o "$2/supplement-ignored" "$2/supplement-ignored" || exit 1
        LC_ALL=C comm -z -23 "$2/supplement-links" "$2/supplement-ignored" >> "$2/paths" || exit 1
    fi
else
    cat -- "$2/supplement-links" >> "$2/paths" || exit 1
fi
`;

const prepareRipgrepFileList = String.raw`
rg --no-require-git --version >/dev/null 2>&1 || exit 44
cd -P "$1" || exit 1
[ -r . ] && [ -x . ] || exit 1
${prepareLinuxSearchScratch}
rg --files --null --hidden --no-config --case-sensitive --no-require-git \
    --glob '!.git' --glob '!**/.git/**' > "$2/paths"
status=$?
case "$status" in
    0|1|2) ;;
    *) exit 1 ;;
esac
empty_after_error=false
if [ "$status" -eq 2 ] && [ ! -s "$2/paths" ]; then empty_after_error=true; fi
${splitLinuxSearchPaths}
printf '{"chunks":%s,"emptyAfterError":%s}\n' "$count" "$empty_after_error"
${inlineFirstSearchPage}
`;

const prepareRipgrepSupplement = String.raw`
cd -P "$1" || exit 1
[ -r . ] && [ -x . ] || exit 1
${prepareLinuxSearchScratch}
: > "$2/paths" || exit 1
${includeFilesSkippedByRipgrep}
${splitLinuxSearchPaths}
printf '{"chunks":%s}\n' "$count"
${inlineFirstSearchPage}
`;

const prepareLinuxGitScope = String.raw`
command -v git >/dev/null || exit 44
cd -P "$1" || exit 1
probe=$(LC_ALL=C git rev-parse --is-inside-work-tree 2>&1) || {
    case "$probe" in *"not a git repository"*) exit 44;; esac
    exit 1
}
[ "$probe" = true ] || exit 44
${prepareLinuxSearchScratch}
git -c core.fsmonitor=false ls-files -z --cached --others --exclude-standard > "$2/paths" || exit 1
ignore_case=$(git config --bool --get core.ignorecase)
[ "$ignore_case" = true ] || ignore_case=false
${splitLinuxSearchPaths}
printf '{"chunks":%s,"ignoreCase":%s}\n' "$count" "$ignore_case"
${inlineFirstSearchPage}
`;

const prepareLinuxFileList = String.raw`
cd -P "$1" || exit 1
[ -r . ] && [ -x . ] || exit 1
${prepareLinuxSearchScratch}
# Walk in parent-first order, with the actual type and the type of a symlink's target.
# A vanished or unreadable child must not hide results from its accessible siblings.
find -P . -mindepth 1 -name .git -prune -o -printf '%y%Y%P\0' > "$2/paths" 2>/dev/null || {
    [ -r . ] && [ -x . ] && [ -s "$2/paths" ] || exit 1
}
${splitLinuxSearchPaths}
printf '{"chunks":%s}\n' "$count"
${inlineFirstSearchPage}
`;

const clearLinuxSearchScratch = String.raw`
[ -d "$1" ] && [ ! -L "$1" ] || exit 0
find "$1" -maxdepth 1 -type f \( -name 'paths' -o -name 'chunk-*' -o -name 'supplement-*' \) -delete
rmdir -- "$1"
`;

async function withLinuxSearchPages(access, root, machine, prepare, stage, consume) {
  const scratch = `/tmp/.swifttree-search-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    const result = await access.prepareSearchListing(machine, scratch,
      ["sh", "-c", prepare, "swifttree", root, scratch],
      ["sh", "-c", clearLinuxSearchScratch, "swifttree", scratch], stage);
    if (result?.code === 44 || result?.code === 45) return null;
    if (result?.code !== 0) throw new Error(result?.error || "Remote file enumeration did not complete.");
    const headerEnd = result.stdout.indexOf("\n");
    if (headerEnd < 0) throw new Error("Invalid remote file enumeration.");
    const metadata = JSON.parse(result.stdout.slice(0, headerEnd));
    if (!Number.isSafeInteger(metadata.chunks) || metadata.chunks < 0) throw new Error("Invalid remote file enumeration.");
    const firstPage = result.stdout.slice(headerEnd + 1);
    return await consume(metadata, async index => {
      if (index === 0) return firstPage;
      const suffix = String(index).padStart(8, "0");
      const reply = await access.readSearchPage(machine, `${scratch}/chunk-${suffix}`);
      if (reply?.code !== 0) throw new Error("Could not read the remote file list.");
      return reply.stdout;
    });
  } finally {
    access.releaseSearchListing(scratch);
  }
}

function linuxGitSearchScope(access, root, machine, current) {
  return withLinuxSearchPages(access, root, machine, prepareLinuxGitScope, "filename_fallback",
    ({ chunks, ignoreCase }, read) => readGitScope(chunks, ignoreCase, read, current));
}

async function publishLinuxPages(chunks, read, current, publish, addRecords, files = []) {
  for (let index = 0; index < chunks && current(); index++) {
    const page = await read(index);
    if (!current()) break;
    await addRecords(searchRecords(page), files);
    if (current()) publish(files);
  }
  return files;
}

function linuxSearchPath(prefix, relative) {
  const components = relative.split("/");
  if (components.some(part => !part || part === "." || part === ".." || part === ".git")) return null;
  const name = components.pop();
  return { name, path: prefix + relative, folder: components.join("/") };
}

export async function collectLinuxFiles(access, root, machine, current, publish) {
  if (root.split("/").includes(".git")) {
    return [];
  }
  const prefix = folderPrefix(root, "/");
  const seen = new Set();
  const addPaths = (records, files) => {
    for (const relative of records) {
      const file = linuxSearchPath(prefix, relative);
      if (!file || seen.has(relative)) continue;
      seen.add(relative);
      files.push(file);
    }
  };
  let emptyAfterError = false;
  const listed = await withLinuxSearchPages(access, root, machine, prepareRipgrepFileList, "filename_scan",
    (metadata, read) => {
      emptyAfterError = metadata.emptyAfterError === true;
      return publishLinuxPages(metadata.chunks, read, current, publish, addPaths);
    });
  if (!current()) return;
  if (listed === null) return collectLinuxFilesWithoutRipgrep(access, root, machine, current, publish);

  // Physical file-link discovery can be slow even where ripgrep prunes the tree.
  // Let the picker display the ripgrep results before probing for links.
  const augmented = await withLinuxSearchPages(access, root, machine, prepareRipgrepSupplement, "filename_supplement",
    ({ chunks }, read) => publishLinuxPages(chunks, read, current, files => {
      if (files.length > listed.length) publish(files);
    }, addPaths, [...listed]));
  if (!current()) return;
  if (augmented === null) return collectLinuxFilesWithoutRipgrep(access, root, machine, current, publish);
  if (emptyAfterError && !augmented.length) throw new Error("Remote file enumeration did not complete.");
  return augmented;
}

async function collectLinuxFilesWithoutRipgrep(access, root, machine, current, publish) {
  const gitScope = await linuxGitSearchScope(access, root, machine, current);
  if (!current()) return;
  const folders = new Map([["", { scope: gitScope, offset: 0 }]]);
  const prefix = folderPrefix(root, "/");
  return withLinuxSearchPages(access, root, machine, prepareLinuxFileList, "filename_fallback",
    ({ chunks }, read) => publishLinuxPages(chunks, read, current, publish, async (records, files) => {
      for (const record of records) {
        const directory = record[0] === "d";
        const link = record[0] === "l";
        const fileTarget = record[1] === "f";
        const relative = record.slice(2);
        const file = linuxSearchPath(prefix, relative);
        if (!file) continue;
        const policy = folders.get(file.folder);
        if (!policy) continue;
        const { scope, offset } = policy;
        const key = gitPathKey(relative.slice(offset), scope?.ignoreCase);
        if (directory) {
          if (!scope || scope.folders.has(key)) {
            folders.set(relative, policy);
          } else if (scope.files.has(key)) {
            const nested = await linuxGitSearchScope(access, prefix + relative, machine, current);
            if (!current()) return;
            folders.set(relative, { scope: nested, offset: relative.length + 1 });
          }
        } else if ((!link || fileTarget) && (!scope || scope.files.has(key))) {
          files.push(file);
        }
      }
    }));
}

export async function collectWindowsFiles(root, readDirectory, isCurrent, publish, readGitScope) {
  const components = root.split(/[\\/]/);
  if (components.some(name => gitPathKey(name, true) === ".git")) return;
  const rootScope = await readGitScope(root);
  const folders = [{ path: root, relative: "", policyPath: "", scope: rootScope }];
  const files = [];
  let lastPublication = 0;
  while (folders.length && isCurrent()) {
    const folder = folders.pop();
    const listing = await readDirectory(folder.path, Boolean(folder.relative));
    if (!isCurrent()) return;
    if (listing.status !== "ready") continue;
    const scope = folder.nestedRepository ? await readGitScope(folder.path) : folder.scope;
    if (!isCurrent()) return;
    const prefix = folderPrefix(folder.path, "\\");
    for (const entry of listing.entries) {
      const path = prefix + entry.name;
      if (gitPathKey(entry.name, true) === ".git") continue;
      const relative = folder.relative ? folder.relative + "/" + entry.name : entry.name;
      const policyPath = folder.policyPath ? folder.policyPath + "/" + entry.name : entry.name;
      const policyKey = gitPathKey(policyPath, scope?.ignoreCase);
      if (entry.directory) {
        if (entry.link) continue;
        if (!scope || scope.folders.has(policyKey)) {
          folders.push({ path, relative, policyPath, scope });
        } else if (scope.files.has(policyKey)) {
          folders.push({ path, relative, policyPath: "", nestedRepository: true });
        }
      } else if (!entry.targetUnknown && (!scope || scope.files.has(policyKey))) {
        files.push({ name: entry.name, path, folder: folder.relative });
      }
    }
    const now = Date.now();
    if (now - lastPublication >= 80) {
      publish(files);
      lastPublication = now;
    }
  }
  if (isCurrent()) publish(files);
}

export function matchingFiles(files, query) {
  const input = query.trim();
  const quoted = input.startsWith('"') && input.endsWith('"');
  const letters = [...input.replaceAll('"', "")].map(letter => letter.toLowerCase());
  if (!letters.length) return [];
  const matches = [];
  for (const file of files) {
    const name = [...file.name];
    const foldedName = name.map(letter => letter.toLowerCase());
    const start = foldedName.findIndex((letter, index) =>
      letter === letters[0] && letters.every((expected, offset) => foldedName[index + offset] === expected));
    if (start >= 0) {
      const hits = letters.map((_, offset) => start + offset);
      matches.push({ file, hits, rank: start === 0 ? 2 : 1, score: -name.length });
      continue;
    }
    if (quoted) continue;

    const hits = [];
    let score = 0;
    for (let index = 0; index < name.length && hits.length < letters.length; index++) {
      if (foldedName[index] !== letters[hits.length]) continue;
      const previous = hits.at(-1);
      if (index === 0 || /[._ -]/.test(name[index - 1])) score += 5;
      if (previous === index - 1) score += 3;
      hits.push(index);
    }
    if (hits.length === letters.length) {
      matches.push({ file, hits, rank: 0, score: score - name.length / 100 });
    }
  }
  return matches.sort((left, right) => right.rank - left.rank || right.score - left.score ||
    left.file.name.localeCompare(right.file.name) || left.file.folder.localeCompare(right.file.folder));
}

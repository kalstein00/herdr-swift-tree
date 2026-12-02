import { mkdir, rmdir, unlink, writeFile } from "fs/promises";
import { linuxDirectoryFingerprintFormat } from "./linux-watch.js";
import { sortLinuxListing } from "./windows-directory.js";

const listFolder = String.raw`
probe_folder() {
    if [ -d "$1" ]; then
        [ -r "$1" ] && [ -x "$1" ] && return 0
        return 43
    fi

    # A failed -d also covers an unreadable ancestor. Ask find for the path error.
    detail=$(LC_ALL=C find -H "$1/" -maxdepth 0 2>&1 >/dev/null)
    if [ "$?" -eq 0 ]; then return 0; fi
    case "$detail" in
        *": Permission denied") return 43 ;;
        *": No such file or directory"|*": Not a directory") return 44 ;;
        *) return 1 ;;
    esac
}

probe_folder "$1" || exit $?
cd -P "$1" || {
    probe_folder "$1" || exit $?
    exit 1
}
# Sample before enumerating so a later metadata change invalidates this listing.
if fingerprint=$(LC_ALL=C TZ=UTC stat -L --printf '${linuxDirectoryFingerprintFormat}' -- . 2>/dev/null); then
    inode_and_times=${"${fingerprint#*:}"}
    identity=${"${fingerprint%%:*}"}:${"${inode_and_times%%:*}"}
else
    fingerprint=
    identity=$(LC_ALL=C find -P . -maxdepth 0 -printf '%D:%i') || exit $?
fi
case ",$2," in
    *",$identity,"*) exit 45 ;;
esac
printf '%s\0' "${"${fingerprint:-$identity}"}"
find -P . -mindepth 1 -maxdepth 1 \( -type l -printf 'l%Y%f\0' \) -o -printf '%y-%f\0' || {
    probe_folder "$1" || exit $?
    exit 1
}
probe_folder "$1" || exit $?
current=$(LC_ALL=C find -H "$1" -maxdepth 0 -printf '%D:%i') || exit $?
[ "$current" = "$identity" ] || exit 1
printf '\0'
`;

function compareNames(left, right) {
  const leftParts = left.match(/\d+|\D+/g);
  const rightParts = right.match(/\d+|\D+/g);
  for (let index = 0; index < Math.min(leftParts.length, rightParts.length); index++) {
    const a = leftParts[index];
    const b = rightParts[index];
    let order;
    if (/^\d/.test(a) && /^\d/.test(b)) {
      const first = a.replace(/^0+(?=\d)/, "");
      const second = b.replace(/^0+(?=\d)/, "");
      order = first.length - second.length || first.localeCompare(second);
    } else {
      order = a.localeCompare(b);
    }
    if (order) return order;
  }
  return leftParts.length - rightParts.length || left.length - right.length || left.localeCompare(right);
}

export async function readLinuxDirectory(exec, appHome, folder, machine, access, ancestors = "", native = !machine) {
  if (!folder.startsWith("/")) return { status: "failed" };
  try {
    if (native) {
      const args = ["-c", listFolder, "swifttree", folder, ancestors];
      const { code, stdout } = await exec("sh", args, machine ? { on: machine } : undefined);
      if (code === 43) return { status: "denied" };
      if (code === 44) return { status: "missing" };
      if (code === 45) return { status: "cycle" };
      if (code !== 0 || !stdout.endsWith("\0\0")) return { status: "failed" };
      const [header, ...records] = stdout.slice(0, -2).split("\0");
      const identity = header.match(/^\d+:\d+(?=:|$)/)?.[0];
      if (!identity || records.some(record => record.length < 3)) return { status: "failed" };
      const entries = records.map(record => {
        const link = record[0] === "l";
        const target = link ? record[1] : record[0];
        return { name: record.slice(2), directory: target === "d",
          ...(link && { link: true }), ...(link && !["d", "f"].includes(target) && { targetUnknown: true }) };
      });
      entries.sort((left, right) => Number(right.directory) - Number(left.directory)
        || compareNames(left.name, right.name));
      return { status: "ready", identity, fingerprint: header === identity ? null : header,
        hasSymbolicLinks: entries.some(entry => entry.link), entries };
    }
    if (access) {
      return await access({ machine, folder, script: listFolder, ancestors }) ?? { status: "failed" };
    }
    // Keep the core's base64 output so names are decoded strictly on Windows.
    const { stdout } = await exec("hc", [
      "exec", "--json", "--on", machine, "--", "sh", "-c", listFolder, "swifttree", folder, ancestors,
    ]);
    const response = JSON.parse(stdout);
    if (response.timed_out) return { status: "failed" };
    if (response.code === 43) return { status: "denied" };
    if (response.code === 44) return { status: "missing" };
    if (response.code === 45) return { status: "cycle" };
    if (response.code !== 0 || typeof response.stdout !== "string") return { status: "failed" };

    const scratch = `${appHome}/.swifttree-list-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const listingPath = `${scratch}/entries`;
    await mkdir(scratch);
    try {
      await writeFile(listingPath, response.stdout);
      return await sortLinuxListing(exec, appHome, listingPath);
    } finally {
      await unlink(listingPath).catch(() => {});
      await rmdir(scratch).catch(() => {});
    }
  } catch {
    return { status: "failed" };
  }
}

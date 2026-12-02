import { createLinuxRemotePreview } from "./linux-remote-preview.js";

export function createLinuxPreview(exec, home) {
  const remote = createLinuxRemotePreview(exec);
  async function read(action, path, machine, version, args, current = () => true) {
    if (!current()) return null;
    try {
      const reply = await exec("python3", [
        home + "/mods/swifttree/linux-preview.py",
        action, path, version ?? "", ...args.map(String),
      ], { timeout: 15000 });
      return reply.code === 0 && current() ? JSON.parse(reply.stdout) : null;
    } catch {
      return null;
    }
  }
  return {
    read(path, machine) {
      return this.readPage(path, machine, 0, null);
    },
    readPage(path, machine, offset, version, current = () => true) {
      if (machine) return remote.readPage(path, machine, offset, version, current);
      return read("page", path, machine, version, [offset], current);
    },
    readMatch(file, current) {
      if (file.machine) return remote.readMatch(file, current);
      return read("match", file.path, file.machine, file.version, [file.line, file.column], current);
    },
  };
}

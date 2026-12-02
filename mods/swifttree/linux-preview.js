export function createLinuxPreview(exec, home) {
  async function read(action, path, machine, version, args, current = () => true) {
    if (machine || !current()) return null;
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
      return read("page", path, machine, null, [0]);
    },
    readPage(path, machine, offset, version, current) {
      return read("page", path, machine, version, [offset], current);
    },
    readMatch(file, current) {
      return read("match", file.path, file.machine, file.version, [file.line, file.column], current);
    },
  };
}

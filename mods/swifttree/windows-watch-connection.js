import { mkdir, rmdir, unlink } from "fs/promises";
import { connect } from "net";
import { appHome, exec, readTextFile } from "herdr";
import { windowsHelperPath } from "./windows-directory.js";

const launchTimeout = 30000;
const endpointTimeout = 4500;
// Allow time for the local socket and filesystem operations as well as the two waits.
export const windowsServiceStartupTimeout = launchTimeout + endpointTimeout + 1000;

async function waitForEndpoint(file, current, cx) {
  const deadline = Date.now() + endpointTimeout;
  while (current() && Date.now() < deadline) {
    const text = await readTextFile(file);
    if (text !== null) {
      const response = JSON.parse(text);
      if (!Number.isInteger(response.port) || response.port < 1 || response.port > 65535
          || !/^[A-Za-z0-9+/]{22}==$/.test(response.token)) {
        throw new Error("Invalid Windows watcher endpoint.");
      }
      return response;
    }
    await new Promise(resolve => cx.timer.after(25, resolve));
  }
  throw new Error("Windows watcher did not start.");
}

export async function connectWindowsEndpoint({ port, token }) {
  const socket = await connect("127.0.0.1", port);
  try {
    await socket.write(token);
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  }
}

export async function connectWindowsService(args, current, cx, onEndpoint) {
  const home = appHome();
  const scratch = `${home}/.swifttree-watch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const endpoint = `${scratch}/endpoint.json`;
  await mkdir(scratch);
  try {
    if (!current()) return null;
    const { code } = await exec(windowsHelperPath(home), [...args, endpoint], { timeout: launchTimeout });
    if (code !== 0) throw new Error("Could not launch the Windows worker.");
    const address = await waitForEndpoint(endpoint, current, cx);
    if (!current()) return null;
    const socket = await connectWindowsEndpoint(address);
    if (current()) onEndpoint?.(address);
    return socket;
  } finally {
    await unlink(endpoint).catch(() => {});
    await unlink(`${endpoint}.tmp`).catch(() => {});
    await rmdir(scratch).catch(() => {});
  }
}

export function connectWindowsWatcher(folder, current, cx, ancestors = null) {
  const args = ["start-watch", folder];
  if (ancestors !== null) args.push(ancestors || "-");
  return connectWindowsService(args, current, cx);
}

export async function readWindowsMessages(socket, onMessage, limit = 2 * 1024 * 1024) {
  let parts = [];
  let length = 0;
  for (;;) {
    const bytes = await socket.read(8192);
    if (bytes === null) return;
    const chunk = String.fromCharCode(...bytes).split("\n");
    for (const [index, part] of chunk.entries()) {
      length += part.length;
      if (length > limit) throw new Error("Windows worker message exceeds its limit.");
      if (part) parts.push(part);
      if (index === chunk.length - 1) break;
      if (length) onMessage(JSON.parse(parts.join("")));
      parts = [];
      length = 0;
    }
  }
}

export function readWindowsWatch(socket, onBatch) {
  return readWindowsMessages(socket, paths => {
    if (!Array.isArray(paths) || paths.some(path => typeof path !== "string")) {
      throw new Error("Invalid Windows change batch.");
    }
    onBatch(paths);
  });
}

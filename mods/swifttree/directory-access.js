import { exec, layout, setShared, shared } from "herdr";
import { connectWindowsEndpoint, connectWindowsService, readWindowsMessages } from "./windows-watch-connection.js";
import { recordSshCoreConnection, recordSshDiagnostic, sshDiagnosticsRecording } from "./ssh-diagnostics.js";

const endpointKey = "swifttree-directory-endpoint";
const retryDelay = 1000;
const commandTimeout = 30000;

export async function resolveCorePid(attempt, client) {
  const started = Date.now();
  const record = (outcome, fields) => {
    if (attempt) recordSshDiagnostic("pid_lookup", outcome, { client, attempt, elapsedMs: Date.now() - started, ...fields });
  };
  try {
    const { code, stdout } = await exec("hc", ["server", "status", "--json"], { timeout: 1500 });
    if (code === 0) {
      const { pid } = JSON.parse(stdout);
      if (Number.isInteger(pid) && pid > 0) {
        record("ready", { pid });
        return String(pid);
      }
      record("invalid-reply");
    } else record("exit", { exitCode: code });
  } catch {
    // The app can open before Herdr Core is ready.
    record("unavailable");
  }
  return "0";
}

function hasWarmup(node) {
  return node?.id === "swifttree-preview-warmup" || node?.children?.some(hasWarmup);
}

async function connectShared(current, cx) {
  const deadline = Date.now() + (hasWarmup(layout()) ? 8000 : 1000);
  let failedToken;
  while (current() && Date.now() < deadline) {
    const endpoint = shared(endpointKey);
    if (endpoint && endpoint.token !== failedToken) {
      try {
        return await connectWindowsEndpoint(endpoint);
      } catch {
        failedToken = endpoint.token;
      }
    }
    await new Promise(resolve => cx.timer.after(50, resolve));
  }
  return null;
}

export function createDirectoryAccess(cx, role) {
  const owner = role === "warmup";
  const client = Math.random().toString(36).slice(2, 12);
  let nextRequest = 0;
  let lastConnect;
  let lastWatch;
  let active = null;
  let startup = null;
  let restartAfter = 0;
  let ownerRetry = retryDelay;
  let closed = false;

  async function launch(current, cx, publish) {
    let corePid = await resolveCorePid(1, client);
    if (corePid === "0" && current()) {
      await new Promise(resolve => cx.timer.after(200, resolve));
      if (current()) corePid = await resolveCorePid(2, client);
    }
    if (corePid === "0" || !current()) return null;
    const started = Date.now();
    try {
      const socket = await connectWindowsService(["start-directory", corePid], current, cx, publish);
      recordSshDiagnostic("directory_worker", socket ? "ready" : "cancelled", { client, elapsedMs: Date.now() - started });
      return socket;
    } catch (error) {
      const outcome = error?.message === "Windows watcher did not start." ? "endpoint-timeout" : "launch-failed";
      recordSshDiagnostic("directory_worker", outcome, { client, elapsedMs: Date.now() - started });
      throw error;
    }
  }

  function start() {
    if (closed || startup || Date.now() < restartAfter) return startup;
    let ready;
    startup = new Promise(resolve => { ready = resolve; });
    cx.spawn(async cx => {
      const pending = new Map();
      let socket;
      let published;
      const current = () => !closed;
      const publish = endpoint => {
        published = endpoint;
        setShared(endpointKey, endpoint);
      };
      try {
        if (owner) {
          socket = await launch(current, cx, publish);
        } else {
          const started = Date.now();
          socket = await connectShared(current, cx);
          recordSshDiagnostic("worker_attach", socket ? "ready" : closed ? "cancelled" : "attach-timeout",
            { client, elapsedMs: Date.now() - started });
          // Custom layouts can omit the background block.
          if (!socket && current() && !hasWarmup(layout())) {
            socket = await launch(current, cx, role === "panel" ? publish : undefined);
          }
        }
        if (!socket || closed) return;
        ownerRetry = retryDelay;
        active = { socket, pending, writes: Promise.resolve() };
        ready(active);
        await readWindowsMessages(socket, reply => {
          const receive = pending.get(reply?.id);
          if (receive) receive(reply.result ?? reply.listing ?? null, reply.diagnostic);
        }, 48 * 1024 * 1024);
      } catch {
        // The next request can attach to a replacement worker.
      } finally {
        if (published && shared(endpointKey)?.token === published.token) setShared(endpointKey, null);
        active = null;
        ready(null);
        for (const receive of pending.values()) receive(null, null, "disconnected");
        socket?.close();
        startup = null;
        if (owner && !closed) {
          cx.timer.after(ownerRetry, start);
          ownerRetry = Math.min(ownerRetry * 2, 15000);
        } else restartAfter = Date.now() + retryDelay;
      }
    });
    return startup;
  }

  if (owner) start();
  const requestDirectory = async (request, timeout = commandTimeout, search = null, stage =
    request.machine && !request.kind ? "folder_read" : null) => {
    const cancelled = request.kind ? null : { status: "cancelled" };
    if (closed || search?.cancelled) return cancelled;
    const id = ++nextRequest;
    const recording = stage && sshDiagnosticsRecording();
    const started = recording && Date.now();
    const record = (outcome, diagnostic) => {
      if (!recording || sshDiagnosticsRecording() !== recording) return;
      const { connection, connectPid, connectionAt, result, exitCode, rpcKind } = diagnostic ?? {};
      const handshake = connection && `${recording}:${connectPid}:${connectionAt}`;
      if (handshake && lastConnect !== handshake) {
        lastConnect = handshake;
        recordSshCoreConnection(diagnostic);
      }
      const status = result ?? outcome;
      if (stage === "watch_sample") {
        const watch = `${recording}:${status}`;
        if (status === "ok" && lastWatch === watch) return;
        lastWatch = watch;
      }
      recordSshDiagnostic(stage, status, { client, request: id, elapsedMs: Date.now() - started, exitCode, rpcKind });
    };
    const connecting = active ?? start();
    // Local reads have their own native fallback while the core starts.
    if (!request.kind && !request.machine && !active && !shared(endpointKey)) return null;
    const connection = await connecting;
    if (closed || search?.cancelled) return cancelled;
    if (!connection || connection.pending.size >= 32) {
      record(connection ? "busy" : "bridge-unavailable");
      return null;
    }
    const { socket, pending } = connection;
    return new Promise(resolve => {
      let sent = false;
      const write = (message, current = () => true) => {
        connection.writes = connection.writes.then(() => {
          if (current()) return socket.write(JSON.stringify(message) + "\n");
        }).catch(() => {
          pending.get(id)?.(null, null, "write-failed");
          socket.close();
        });
      };
      const cancel = (outcome = "cancelled") => {
        if (!pending.has(id)) return;
        if (sent) write({ kind: "cancel", id });
        pending.get(id)(null, null, outcome);
      };
      const cancelSearch = () => cancel();
      const expiry = cx.timer.after(timeout + 2000, () => cancel("timeout"));
      pending.set(id, (result, diagnostic, outcome) => {
        pending.delete(id);
        expiry.cancel();
        search?.pending.delete(cancelSearch);
        record(outcome ?? (result === null ? "no-reply" : "ok"), diagnostic);
        resolve(closed ? cancelled : result);
      });
      search?.pending.add(cancelSearch);
      write({ ...request, id, ...(recording && { diagnose: true }) }, () => {
        sent = pending.has(id);
        return sent;
      });
    });
  };
  const execute = async (command, args, options, search, stage) => {
    if (options?.on) {
      const timeout = options.timeout ?? commandTimeout;
      const result = await requestDirectory({
        kind: "exec", machine: options.on, argv: [command, ...args], timeout: Math.ceil(timeout / 1000),
      }, timeout, search, stage);
      if (result?.error) throw new Error(result.error);
      if (!result) throw new Error("Herdr Core bridge is unavailable.");
      return result;
    }
    return exec(command, args, options);
  };
  requestDirectory.exec = execute;
  requestDirectory.watch = (command, args, options) => execute(command, args, options, null, "watch_sample");
  requestDirectory.search = () => {
    const search = { cancelled: false, pending: new Set() };
    return {
      exec: (command, args, options) => execute(command, args, options, search),
      cancel() {
        search.cancelled = true;
        for (const cancel of search.pending) cancel();
      },
    };
  };
  requestDirectory.prepareGitScope = (machine, scope, argv, cleanup) =>
    requestDirectory({ kind: "git-prepare", machine, scope, argv, cleanup, timeout: commandTimeout / 1000 });
  requestDirectory.releaseGitScope = scope => requestDirectory({ kind: "git-release", scope });
  requestDirectory.machines = () => requestDirectory({ kind: "machines" }, 3000, null, "machine_probe");
  requestDirectory.close = () => {
    closed = true;
    active?.socket.close();
  };
  return requestDirectory;
}

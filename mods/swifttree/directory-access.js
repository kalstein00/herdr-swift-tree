import { exec, hc, layout, setShared, shared } from "herdr";
import { createLinuxDirectoryAccess } from "./linux-directory-access.js";
import { connectWindowsEndpoint, connectWindowsService, readWindowsMessages, windowsServiceStartupTimeout } from "./windows-watch-connection.js";
import { recordSshCoreConnection, recordSshDiagnostic, sshDiagnosticsRecording } from "./ssh-diagnostics.js";

const endpointKey = "swifttree-directory-endpoint";
const retryDelay = 1000;
const warmupDiscoveryTimeout = 8000;
const commandTimeout = 30000;

function hasWarmup(node) {
  return node?.id === "swifttree-preview-warmup" || node?.children?.some(hasWarmup);
}

async function connectShared(current, cx) {
  const started = Date.now();
  const deadline = started + warmupDiscoveryTimeout + windowsServiceStartupTimeout;
  let launch;
  let failedToken;
  while (current()) {
    const worker = shared(endpointKey);
    if (worker?.token && worker.token !== failedToken) {
      try {
        return { socket: await connectWindowsEndpoint(worker), outcome: "ready" };
      } catch {
        failedToken = worker.token;
      }
    }
    const now = Date.now();
    const warmup = hasWarmup(layout());
    if (warmup && worker?.launchId && now < worker.until) launch = worker;
    if (warmup && launch && worker?.launchId === launch.launchId && worker.failed) return { outcome: "launch-failed" };
    // A replacement launch can take over, within the original attachment's overall limit.
    const until = warmup ? Math.min(launch?.until ?? (started + warmupDiscoveryTimeout), deadline) : started + retryDelay;
    if (now >= until) return { outcome: "attach-timeout" };
    await new Promise(resolve => cx.timer.after(50, resolve));
  }
  return { outcome: "cancelled" };
}

export function createDirectoryAccess(cx, role) {
  if (globalThis.process?.platform === "linux") return createLinuxDirectoryAccess(exec, hc);
  const owner = role === "warmup";
  const client = Math.random().toString(36).slice(2, 12);
  let nextRequest = 0;
  const searchCleanups = new Set();
  let finishFilenameSearch;
  let lastConnect;
  let lastWatch;
  let active = null;
  let startup = null;
  let ownedLaunchId;
  let restartAfter = 0;
  let ownerRetry = retryDelay;
  let closed = false;

  async function launch(current, cx, publish) {
    const started = Date.now();
    try {
      const socket = await connectWindowsService(["start-directory"], current, cx, publish);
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
    const started = Date.now();
    const pendingLaunch = owner ? { launchId: `${client}:${started}`, until: started + windowsServiceStartupTimeout } : null;
    if (pendingLaunch) {
      ownedLaunchId = pendingLaunch.launchId;
      setShared(endpointKey, pendingLaunch);
    }
    cx.spawn(async cx => {
      const pending = new Map();
      let socket;
      let published;
      let launchFailed = false;
      const current = () => !closed;
      const publish = endpoint => {
        if (pendingLaunch && shared(endpointKey)?.launchId !== pendingLaunch.launchId) return;
        published = endpoint;
        setShared(endpointKey, endpoint);
      };
      try {
        if (owner) {
          socket = await launch(current, cx, publish);
        } else {
          const started = Date.now();
          const attached = await connectShared(current, cx);
          socket = attached.socket;
          recordSshDiagnostic("worker_attach", closed ? "cancelled" : attached.outcome,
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
        launchFailed = Boolean(pendingLaunch && !socket && !closed);
        // The next request can attach to a replacement worker.
      } finally {
        const worker = shared(endpointKey);
        if (pendingLaunch && worker?.launchId === pendingLaunch.launchId) {
          setShared(endpointKey, launchFailed ? { launchId: pendingLaunch.launchId, failed: true } : null);
        } else if (published && worker?.token === published.token) setShared(endpointKey, null);
        active = null;
        ready(null);
        for (const receive of pending.values()) receive(null, null, closed ? "cancelled" : "disconnected");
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
    if (stage?.startsWith("filename_")) record("started");
    const connecting = active ?? start();
    // Local reads have their own native fallback while the core starts.
    if (!request.kind && !request.machine && !active && !shared(endpointKey)?.token) return null;
    const connection = await connecting;
    if (closed || search?.cancelled) {
      record("cancelled");
      return cancelled;
    }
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
        record(closed ? "cancelled" : outcome ?? (result === null ? "no-reply" : "ok"),
          closed ? null : diagnostic);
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
  requestDirectory.prepareSearchListing = (machine, scope, argv, cleanup, stage) =>
    requestDirectory({ kind: "git-prepare", machine, scope, argv, cleanup, timeout: commandTimeout / 1000 },
      commandTimeout, null, stage);
  requestDirectory.readSearchPage = (machine, path) =>
    requestDirectory({ kind: "search-page", machine, argv: ["cat", path], timeout: commandTimeout / 1000 },
      commandTimeout, null, "filename_page");
  requestDirectory.releaseSearchListing = scope => {
    const cleanup = requestDirectory({ kind: "git-release", scope }, commandTimeout, null, "filename_cleanup");
    searchCleanups.add(cleanup);
    const retire = () => searchCleanups.delete(cleanup);
    void cleanup.then(retire, retire);
  };
  requestDirectory.waitForSearchCleanup = () => Promise.allSettled(searchCleanups);
  requestDirectory.beginFilenameSearch = () => {
    const recording = sshDiagnosticsRecording();
    if (!recording) return () => {};
    const started = Date.now();
    const request = ++nextRequest;
    recordSshDiagnostic("filename_search", "started", { client, request });
    const finish = outcome => {
      if (finishFilenameSearch !== finish) return;
      finishFilenameSearch = null;
      if (sshDiagnosticsRecording() === recording) {
        recordSshDiagnostic("filename_search", outcome, { client, request, elapsedMs: Date.now() - started });
      }
    };
    finishFilenameSearch = finish;
    return finish;
  };
  requestDirectory.machines = () => requestDirectory({ kind: "machines" }, 3000, null, "machine_probe");
  requestDirectory.close = () => {
    if (closed) return;
    closed = true;
    finishFilenameSearch?.("cancelled");
    if (ownedLaunchId && shared(endpointKey)?.launchId === ownedLaunchId) setShared(endpointKey, null);
    if (active) {
      for (const receive of active.pending.values()) receive(null, null, "cancelled");
      active.socket.close();
    }
  };
  return requestDirectory;
}

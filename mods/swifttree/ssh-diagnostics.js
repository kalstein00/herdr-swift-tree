import { appHome, readTextFile, setShared, shared, writeTextFile } from "herdr";

const recordingKey = "swifttree-ssh-diagnostics-recording";
const writeErrorKey = "swifttree-ssh-diagnostics-write-error";
const filenameEventsPendingKey = "swifttree-ssh-diagnostics-filename-events-pending";
export const sshDiagnosticsFilename = "swifttree-ssh-diagnostics.jsonl";
const maxEvents = 512;
const stages = new Set([
  "recording", "pid_lookup", "directory_worker", "worker_attach", "core_connect", "folder_read",
  "watch_sample", "watch_state", "machine_probe",
  "filename_search", "filename_scan", "filename_supplement", "filename_fallback", "filename_page", "filename_cleanup",
]);
const outcomes = new Set([
  "enabled", "ready", "started", "cancelled", "skipped", "search-failed", "invalid-reply", "launch-failed", "endpoint-timeout",
  "attach-timeout", "bridge-unavailable", "busy", "write-failed", "disconnected", "timeout",
  "executable-unavailable", "process-start-failed", "hello-no-reply", "hello-timeout", "hello-rejected", "connection-closed",
  "ok", "exit", "rpc-error", "no-reply", "command-timeout", "truncated", "worker-error",
  "ssh-unreachable", "ssh-connecting", "ssh-disconnected",
  "invalid-listing", "invalid-sample", "unavailable", "recovered", "offline", "connected",
]);
const rpcKinds = new Set([
  "unavailable", "unknown_method", "invalid_params", "internal", "not_found", "spawn_failed",
  "unreachable", "connecting", "connection_lost", "timeout", "forbidden",
]);
let writes = Promise.resolve();
let stopping = null;
let filenameEvents = [];

export function sshDiagnosticsRecording() {
  return shared(recordingKey);
}

export function sshDiagnosticsWriteFailed() {
  return sshDiagnosticsRecording() && shared(writeErrorKey) === sshDiagnosticsRecording();
}

export function sshDiagnosticsStopping() {
  return stopping !== null;
}

export function setSshDiagnosticsEnabled(enabled) {
  if (stopping) return stopping;
  if (enabled) {
    setShared(recordingKey, `${Date.now()}:${Math.random().toString(36).slice(2)}`);
    recordSshDiagnostic("recording", "enabled");
    return;
  }
  if (!sshDiagnosticsRecording()) return;
  filenameEvents = [];
  if (shared(filenameEventsPendingKey)) setShared(filenameEventsPendingKey, null);
  // Stop accepting events, then let a submitted native write finish before showing Off.
  stopping = writes.then(() => {
    stopping = null;
    setShared(recordingKey, null);
  });
  setShared(recordingKey, false);
  return stopping;
}

function logPath() {
  return `${appHome()}/${sshDiagnosticsFilename}`;
}

function safeEntry({ timestamp, stage, outcome, client, request, elapsedMs, attempt, pid, exitCode, rpcKind }) {
  if (!stages.has(stage) || !outcomes.has(outcome) ||
      typeof timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp)) return null;
  const entry = { timestamp, stage, outcome };
  if (typeof client === "string" && /^[a-z0-9]{1,12}$/.test(client)) entry.client = client;
  for (const [key, value] of Object.entries({ request, elapsedMs, attempt, pid, exitCode })) {
    if (Number.isSafeInteger(value)) entry[key] = value;
  }
  if (rpcKinds.has(rpcKind)) entry.rpcKind = rpcKind;
  return entry;
}

function entries(text) {
  return (text ?? "").split("\n").filter(Boolean).flatMap(line => {
    try {
      const entry = safeEntry(JSON.parse(line));
      return entry ? [entry] : [];
    } catch {
      return [];
    }
  });
}

function encode(records) {
  return records.map(record => JSON.stringify(record) + "\n").join("");
}

export function recordSshDiagnostic(stage, outcome, details = {}) {
  const recording = sshDiagnosticsRecording();
  if (!recording) return;
  const entry = safeEntry({ ...details, timestamp: details.timestamp ?? new Date().toISOString(), stage, outcome });
  if (!entry) return;
  if (stage.startsWith("filename_")) {
    filenameEvents.push({ entry, recording });
    if (filenameEvents.length > maxEvents) filenameEvents.shift();
    if (!shared(filenameEventsPendingKey)) setShared(filenameEventsPendingKey, true);
    return;
  }
  append(entry, recording);
}

// Search overlays can be destroyed with an async file write still pending.
// Submit these writes from the Files pane or its warmup view.
export function flushSshFilenameDiagnostics() {
  if (!filenameEvents.length) return;
  const pending = filenameEvents;
  filenameEvents = [];
  setShared(filenameEventsPendingKey, null);
  const recording = sshDiagnosticsRecording();
  for (const event of pending) {
    if (event.recording === recording) append(event.entry, recording);
  }
}

function append(entry, recording) {
  const path = logPath();
  // Herdr compares the old text when saving. Retry when another view appended first.
  writes = writes.then(async () => {
    for (let attempt = 0; attempt < 4 && sshDiagnosticsRecording() === recording; attempt++) {
      try {
        const previous = await readTextFile(path);
        if (sshDiagnosticsRecording() !== recording) return;
        const records = entries(previous);
        // Several views may observe the same handshake in different requests.
        if (entry.stage === "core_connect" && entry.pid !== undefined && records.some(record =>
          record.stage === entry.stage && record.timestamp === entry.timestamp &&
          record.pid === entry.pid && record.outcome === entry.outcome)) return;
        records.push(entry);
        records.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        await writeTextFile(path, encode(records.slice(-maxEvents)), previous);
        return;
      } catch {
        // The next attempt reads the current committed log before appending.
      }
    }
    if (sshDiagnosticsRecording() === recording && !sshDiagnosticsWriteFailed()) setShared(writeErrorKey, recording);
  }).catch(() => {});
}

export function recordSshCoreConnection({ connection, connectPid, handshakeMs, connectionAt }) {
  const recording = sshDiagnosticsRecording();
  if (typeof recording !== "string") return;
  const started = Number(recording.split(":", 1)[0]);
  const happened = Date.parse(connectionAt);
  if (!Number.isFinite(happened) || (Number.isFinite(started) && happened < started)) return;
  recordSshDiagnostic("core_connect", connection, { timestamp: connectionAt, pid: connectPid, elapsedMs: handshakeMs });
}

export async function readSshDiagnostics() {
  flushSshFilenameDiagnostics();
  await writes;
  return encode(entries(await readTextFile(logPath())));
}

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../mods/swifttree/ssh-diagnostics.js", import.meta.url), "utf8");

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function harness() {
  const values = new Map();
  let text = null;
  let onWrite;
  const host = {
    appHome: () => "test-profile",
    shared: key => values.get(key) ?? null,
    setShared: (key, value) => values.set(key, value),
    readTextFile: async () => text,
    async writeTextFile(_path, next, expected) {
      assert.equal(text, expected);
      await onWrite?.();
      text = next;
    },
  };
  // Load the production module with Herdr's host calls replaced by a controlled file writer.
  globalThis.swiftTreeDiagnosticsTestHost = host;
  const moduleSource = source.replace(
    /^import \{ (.+) \} from "herdr";/m,
    "const { $1 } = globalThis.swiftTreeDiagnosticsTestHost;",
  );
  const sdk = await import(`data:text/javascript,${encodeURIComponent(moduleSource)}#${Math.random()}`);
  return { sdk, holdWith: callback => { onWrite = callback; }, fileText: () => text };
}

test("stopping recording blocks new events and waits for the submitted write before showing off", async () => {
  const { sdk, holdWith, fileText } = await harness();
  sdk.setSshDiagnosticsEnabled(true);
  await sdk.readSshDiagnostics();
  const entered = deferred();
  const release = deferred();
  holdWith(() => { entered.resolve(); return release.promise; });
  sdk.recordSshDiagnostic("folder_read", "exit", { exitCode: 71 });
  await entered.promise;

  try {
    const stopping = sdk.setSshDiagnosticsEnabled(false);
    assert.equal(sdk.sshDiagnosticsStopping?.(), true);
    assert.equal(Boolean(sdk.sshDiagnosticsRecording()), false);
    const before = fileText();
    sdk.recordSshDiagnostic("watch_sample", "exit", { exitCode: 72 });
    sdk.setSshDiagnosticsEnabled(true);
    assert.equal(Boolean(sdk.sshDiagnosticsRecording()), false);
    assert.equal(fileText(), before);

    release.resolve();
    await stopping;
    assert.equal(sdk.sshDiagnosticsStopping(), false);
    const saved = fileText();
    assert.match(saved, /"exitCode":71/);
    assert.doesNotMatch(saved, /"exitCode":72/);
    sdk.recordSshDiagnostic("folder_read", "exit", { exitCode: 73 });
    assert.equal(await sdk.readSshDiagnostics(), saved);
  } finally {
    release.resolve();
  }
});

test("one Core handshake uses its producer timestamp even when seen by multiple later requests", async () => {
  const { sdk } = await harness();
  const beforeRecording = new Date(Date.now() - 1000).toISOString();
  sdk.setSshDiagnosticsEnabled(true);
  const happenedAt = new Date().toISOString();
  await new Promise(resolve => setTimeout(resolve, 20));
  sdk.recordSshCoreConnection({
    connection: "ready", connectPid: 41, handshakeMs: 8, connectionAt: beforeRecording,
  });
  const handshake = { connection: "ready", connectPid: 42, handshakeMs: 9, connectionAt: happenedAt };
  sdk.recordSshCoreConnection(handshake);
  sdk.recordSshCoreConnection(handshake);
  const records = (await sdk.readSshDiagnostics()).trim().split("\n").map(JSON.parse);
  assert.deepEqual(records.filter(record => record.stage === "core_connect"), [{
    timestamp: happenedAt, stage: "core_connect", outcome: "ready", elapsedMs: 9, pid: 42,
  }]);
});

test("filename search diagnostics keep timing and omit command arguments and paths", async () => {
  const { sdk, fileText } = await harness();
  sdk.setSshDiagnosticsEnabled(true);
  const details = { client: "abc123", request: 7, path: "/synthetic/private", argv: ["synthetic-token"] };
  sdk.recordSshDiagnostic("filename_scan", "started", details);
  sdk.recordSshDiagnostic("filename_scan", "command-timeout", { ...details, elapsedMs: 30000 });
  const records = (await sdk.readSshDiagnostics()).trim().split("\n").slice(1).map(JSON.parse);
  assert.deepEqual(records.map(({ timestamp, ...record }) => record), [
    { stage: "filename_scan", outcome: "started", client: "abc123", request: 7 },
    { stage: "filename_scan", outcome: "command-timeout", client: "abc123", request: 7, elapsedMs: 30000 },
  ]);
  await sdk.setSshDiagnosticsEnabled(false);
  sdk.recordSshDiagnostic("filename_page", "started", details);
  assert.doesNotMatch(fileText(), /synthetic|filename_page/);
});

test("disabling diagnostics discards filename events awaiting the Files view", async () => {
  const { sdk, fileText } = await harness();
  sdk.setSshDiagnosticsEnabled(true);
  await sdk.readSshDiagnostics();
  const before = fileText();
  sdk.recordSshDiagnostic("filename_search", "cancelled", { client: "abc123", request: 7 });
  await sdk.setSshDiagnosticsEnabled(false);
  sdk.flushSshFilenameDiagnostics();
  assert.equal(await sdk.readSshDiagnostics(), before);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../mods/swifttree/directory-access.js", import.meta.url), "utf8");
const endpointKey = "swifttree-directory-endpoint";

async function harness(context, warmup = true, holdFilenameSearch = false) {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const shared = new Map();
  const cx = {
    spawn: callback => { void callback(cx); },
    timer: { after(ms, callback) {
      const timer = setTimeout(callback, ms);
      return { cancel: () => clearTimeout(timer) };
    } },
  };
  const launches = [];
  const owners = [];
  const diagnostics = [];
  const sentSearch = Promise.withResolvers();
  function socket() {
    return {
      write(line) {
        const request = JSON.parse(line);
        if (holdFilenameSearch && request.kind === "git-prepare") {
          sentSearch.resolve();
          return;
        }
        this.receive({ id: request.id, result: request.kind ? { code: 0 } : { status: "ready" } });
      },
      close() { this.stopReading?.(); },
    };
  }
  globalThis.directoryAccessTestHost = {
    layout: () => ({ id: warmup ? "swifttree-preview-warmup" : "custom" }),
    shared: key => shared.get(key),
    setShared: (key, value) => shared.set(key, value),
    connectWindowsEndpoint: async () => socket(),
    connectWindowsService: (_args, current, _cx, publish) => new Promise((resolve, reject) => {
      const token = `worker-${launches.length}`;
      launches.push({
        ready() {
          if (!current()) return resolve(null);
          publish?.({ token });
          resolve(socket());
        },
        fail() { reject(new Error("Could not launch the Windows worker.")); },
      });
    }),
    readWindowsMessages: (connection, receive) => {
      connection.receive = receive;
      return new Promise(resolve => { connection.stopReading = resolve; });
    },
    recordSshDiagnostic: (stage, outcome) => diagnostics.push({ stage, outcome }),
    sshDiagnosticsRecording: () => holdFilenameSearch && "test-recording",
    windowsServiceStartupTimeout: 35500,
  };
  const moduleSource = source.replace(/^import \{ (.+) \} from ".+";/gm,
    "const { $1 } = globalThis.directoryAccessTestHost;");
  const { createDirectoryAccess } = await import(`data:text/javascript,${encodeURIComponent(moduleSource)}#${encodeURIComponent(context.name)}`);
  function access(role) {
    const client = createDirectoryAccess(cx, role);
    owners.push(client);
    return client;
  }
  async function tick(ms) {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) {
      context.mock.timers.tick(50);
      await Promise.resolve();
    }
  }
  context.after(() => {
    for (const client of owners) client.close();
    delete globalThis.directoryAccessTestHost;
  });
  return { access, tick, shared, launches, diagnostics, searchSent: sentSearch.promise };
}

test("closing the picker records cancellation before its view is disposed", async context => {
  const { access, shared, diagnostics, searchSent } = await harness(context, true, true);
  shared.set(endpointKey, { token: "existing-worker" });
  const picker = access();
  const finish = picker.beginFilenameSearch();
  const search = picker.prepareSearchListing("ssh", "test-scope", [], [], "filename_supplement");
  await searchSent;

  picker.close();
  assert.deepEqual(diagnostics.filter(event => event.stage.startsWith("filename_")), [
    { stage: "filename_search", outcome: "started" },
    { stage: "filename_supplement", outcome: "started" },
    { stage: "filename_search", outcome: "cancelled" },
    { stage: "filename_supplement", outcome: "cancelled" },
  ]);
  const count = diagnostics.length;
  finish("ok");
  assert.equal(await search, null);
  assert.equal(diagnostics.length, count);
});

test("the first SSH read and watch wait for the same running worker launch", async context => {
  const { access, tick, launches } = await harness(context);
  access("warmup");
  const panel = access("panel");
  const settled = [];
  const listing = panel({ machine: "ssh", folder: "/fixture" }).then(value => {
    settled.push("listing");
    return value;
  });
  const watch = panel.watch("sh", [], { on: "ssh", timeout: 8000 }).then(value => {
    settled.push("watch");
    return value;
  }, error => { settled.push(error.message); });
  await tick(9250);
  assert.deepEqual(settled, [], "an in-progress worker launch must not turn into a folder or watch error");
  launches[0].ready();
  await tick(100);
  assert.deepEqual(await Promise.all([listing, watch]), [{ status: "ready" }, { code: 0 }]);
});

test("a layout without warmup starts its own worker despite a persisted launch claim", async context => {
  const { access, tick, shared, launches } = await harness(context, false);
  shared.set(endpointKey, { launchId: "previous-process", until: 35500 });
  const listing = access("panel")({ machine: "ssh", folder: "/fixture" });

  await tick(1250);
  assert.equal(launches.length, 1, "standalone startup must not wait for the previous process's deadline");
  launches[0].ready();
  await tick(100);
  assert.deepEqual(await listing, { status: "ready" });
});

test("a retained filename search survives the gap between warmup owners", async context => {
  const { access, tick, launches } = await harness(context);
  const oldOwner = access("warmup");
  const overlay = access();
  const results = [];
  const listing = overlay({ machine: "ssh", folder: "/fixture" }).then(value => results.push(value));

  await tick(250);
  oldOwner.close();
  launches[0].ready();
  await tick(250);
  access("warmup");
  await tick(250);
  assert.deepEqual(results, [], "closing or replacing an owner must keep the original request pending");

  launches[1].ready();
  await tick(100);
  await listing;
  assert.deepEqual(results, [{ status: "ready" }]);
  assert.equal(launches.length, 2);
});

test("the observed warmup launch can still fail the initial attachment promptly", async context => {
  const { access, tick, launches, diagnostics } = await harness(context);
  access("warmup");
  const values = [];
  const listing = access("panel")({ machine: "ssh", folder: "/fixture" }).then(value => values.push(value));

  await tick(250);
  launches[0].fail();
  await tick(250);
  assert.deepEqual(values, [null]);
  assert.ok(diagnostics.some(event => event.stage === "worker_attach" && event.outcome === "launch-failed"));
  await listing;
});

test("a replacement worker does not extend the attachment beyond its overall limit", async context => {
  const { access, tick, launches } = await harness(context);
  const oldOwner = access("warmup");
  const results = [];
  const listing = access()({ machine: "ssh", folder: "/fixture" }).then(value => results.push(value));

  await tick(20000);
  oldOwner.close();
  launches[0].ready();
  access("warmup");
  await tick(23250);
  assert.deepEqual(results, [], "the newer launch may outlast the original worker's deadline");

  await tick(500);
  await listing;
  assert.deepEqual(results, [null]);
});

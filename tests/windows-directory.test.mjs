import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { readWindowsDirectory } from "../mods/swifttree/windows-directory.js";
import { buildWindowsReader } from "./native-windows-reader.mjs";

const run = promisify(execFile);
async function exec(file, args) {
  return { code: 0, ...await run(file, args) };
}

test("reads literal NTFS paths and follows the default numeric Explorer collation", async context => {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, "swift-tree-test-"));
  assert.equal(dirname(await realpath(root)), temp);
  context.after(() => rm(root, { recursive: true, force: true }));
  await buildWindowsReader(root);
  const folder = join(root, "O'Brien’s [fixtures] & files");
  await mkdir(folder);

  const folders = ["Zeta", "Folder02", "Folder10", "Folder2"];
  const files = ["alpha.txt", "item02.txt", "item2.txt", "item10.txt", "éclair.txt", "파일2.txt"];
  await Promise.all(folders.map(name => mkdir(join(folder, name))));
  await Promise.all(files.map(name => writeFile(join(folder, name), "")));

  const collator = new Intl.Collator(undefined, { numeric: true });
  const compare = (left, right) => collator.compare(left, right) || left.length - right.length;
  const expected = [
    ...folders.sort(compare).map(name => ({ name, directory: true })),
    ...files.sort(compare).map(name => ({ name, directory: false })),
  ];
  const listing = await readWindowsDirectory(exec, root, folder);
  assert.equal(listing.status, "ready");
  assert.match(listing.identity, /^[0-9a-f]{16}:[0-9a-f]{32}$/);
  assert.deepEqual(listing.entries, expected);
  const empty = await readWindowsDirectory(exec, root, join(folder, "Zeta"));
  assert.equal(empty.status, "ready");
  assert.notEqual(empty.identity, listing.identity);
  assert.deepEqual(empty.entries, []);
  assert.deepEqual(await readWindowsDirectory(exec, root, join(folder, "missing")), { status: "missing" });

  const scratch = join(root, "directory");
  await mkdir(scratch);
  const endpoint = join(scratch, "endpoint.json");
  const executable = join(root, "mods", "swifttree", "swifttree-windows.exe");
  const wrapper = join(root, "Core wrapper.cmd");
  await writeFile(wrapper, [
    "@echo off",
    'set "SWIFTTREE_TEST_CORE_SESSION=from-wrapper"',
    `"${process.execPath}" %*`,
    "",
  ].join("\r\n"));
  await writeFile(join(root, "connect"), `
    if (process.env.SWIFTTREE_TEST_CORE_SESSION !== "from-wrapper") process.exit(2);
    const { writeFileSync } = require("node:fs");
    let input = Buffer.alloc(0);
    let framed = false;
    process.stdin.on("data", chunk => {
      input = Buffer.concat([input, chunk]);
      if (!framed) {
        const newline = input.indexOf(10);
        if (newline < 0) return;
        const hello = JSON.parse(input.subarray(0, newline));
        input = input.subarray(newline + 1);
        framed = hello.method === "hello" && hello.params.framed;
        if (!framed) return;
        console.log(JSON.stringify({ jsonrpc: "2.0", id: hello.id, result: { framed: true } }));
      }
      while (input.length >= 9) {
        const end = 9 + input.readUInt32LE(5);
        if (input.length < end) return;
        const call = JSON.parse(input.subarray(9, end));
        input = input.subarray(end);
        if (call.method === "machine.exec") writeFileSync("blocked-" + process.pid + "-" + call.id, "");
      }
    });
  `);
  await writeFile(join(root, "settings.json"), JSON.stringify({ core: wrapper }));
  const encoded = [process.pid, endpoint].map(value => Buffer.from(String(value)).toString("base64"));
  const server = spawn(executable, ["directory-worker", ...encoded], { cwd: root, windowsHide: true, stdio: "ignore" });
  const exit = once(server, "exit");
  let appCore;
  let blocked = [];
  try {
    let ready;
    for (let attempt = 0; attempt < 40 && !ready; attempt++) {
      ready = await readFile(endpoint, "utf8").then(JSON.parse, error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (!ready) await setTimeout(25);
    }
    assert.ok(ready, "resident directory worker must publish a rendezvous endpoint");
    const socket = connect(ready.port, "127.0.0.1");
    socket.setTimeout(3000, () => socket.destroy(new Error("Directory worker response timed out")));
    try {
      await once(socket, "connect");
      const lines = createInterface({ input: socket, crlfDelay: Infinity });
      const responses = new Map();
      const requests = [{ id: 1, folder }, { id: 2, folder: join(folder, "missing") }];
      socket.write(ready.token + requests.map(request => JSON.stringify(request) + "\n").join(""));
      for await (const line of lines) {
        if (!line) continue;
        const { id, listing } = JSON.parse(line);
        responses.set(id, listing);
        if (responses.size === requests.length) break;
      }
      assert.deepEqual(responses.get(1), listing);
      assert.deepEqual(responses.get(2), { status: "missing" });

      const unavailable = createInterface({ input: socket, crlfDelay: Infinity });
      socket.write(JSON.stringify({ id: 5, kind: "machines", diagnose: true }) + "\n");
      for await (const line of unavailable) {
        if (!line) continue;
        const reply = JSON.parse(line);
        assert.equal(reply.id, 5);
        assert.equal(reply.diagnostic.connection, "executable-unavailable");
        break;
      }

      // Herdr starts a configured .cmd via cmd.exe, including any session settings applied by the wrapper.
      appCore = spawn(process.env.ComSpec, ["/e:ON", "/v:OFF", "/d", "/c", `""${wrapper}" connect"`], {
        cwd: root, windowsHide: true, windowsVerbatimArguments: true, stdio: ["pipe", "ignore", "ignore"],
      });
      await once(appCore, "spawn");
      socket.write([3, 4].map(id => JSON.stringify({
        id, machine: "stalled-test-core", folder: "/synthetic", script: "exit 1",
      }) + "\n").join(""));
      for (let attempt = 0; attempt < 40 && blocked.length < 2; attempt++) {
        blocked = (await readdir(root)).map(name => /^blocked-(\d+)-(\d+)$/.exec(name))
          .filter(Boolean);
        if (blocked.length < 2) await setTimeout(25);
      }
      assert.equal(blocked.length, 2, "both bridge reads must reach the Core session selected by the wrapper");
    } finally {
      socket.destroy();
    }
    assert.deepEqual(await Promise.race([exit, setTimeout(3000, null, { ref: false })]), [0, null]);
    assert.equal(new Set(blocked.map(match => match[1])).size, 1, "both calls must share a single Core process");
    assert.throws(() => process.kill(Number(blocked[0][1]), 0), { code: "ESRCH" });
  } finally {
    if (server.exitCode == null && server.signalCode == null) server.kill();
    await exit;
    if (appCore && appCore.exitCode === null && appCore.signalCode === null) {
      const appCoreExit = once(appCore, "exit");
      appCore.stdin.end();
      await appCoreExit;
    }
  }

  const sdk = join(root, "external-sdk");
  await mkdir(sdk);
  await symlink(sdk, join(folder, "FirstSDK"), "junction");
  await symlink(sdk, join(folder, "SecondSDK"), "junction");
  await symlink(folder, join(sdk, "Ancestor"), "junction");
  await writeFile(join(sdk, "header.h"), "");

  const aliases = await readWindowsDirectory(exec, root, folder);
  assert.deepEqual(aliases.entries.filter(entry => entry.link), [
    { name: "FirstSDK", directory: true, link: true },
    { name: "SecondSDK", directory: true, link: true },
  ]);
  const first = await readWindowsDirectory(exec, root, join(folder, "FirstSDK"), "open", undefined, listing.identity);
  const second = await readWindowsDirectory(exec, root, join(folder, "SecondSDK"), "open", undefined, listing.identity);
  assert.deepEqual(first, second);
  assert.notEqual(first.identity, listing.identity);
  assert.deepEqual(first.entries, [
    { name: "Ancestor", directory: true, link: true },
    { name: "header.h", directory: false },
  ]);
  assert.deepEqual(await readWindowsDirectory(
    exec, root, join(folder, "FirstSDK", "Ancestor"), "open", undefined, `${first.identity},${listing.identity}`,
  ), { status: "cycle" });
});

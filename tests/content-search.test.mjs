import assert from "node:assert/strict";
import test from "node:test";
import { searchContents, searchLocalContents, searchRemoteContents } from "../mods/swifttree/content-search.js";

const folder = "/workspace";
const path = folder + "/Solo.txt";
const encodePage = value => Buffer.from(value).toString("hex").replace(/../g, "%$&");
const match = JSON.stringify({
  type: "match",
  data: {
    path: { text: path },
    lines: { text: "needle\n" },
    line_number: 1,
    submatches: [{ start: 0, end: 6 }],
  },
}) + "\n";

test("a confirmed text file still contributes matches when its end record is beyond the limit", async () => {
  const stdout = match.repeat(3100) + '{"type":"end","data":{"path":' + JSON.stringify({ text: path }) +
    ',"binary_offset":null}}\n{"type":"summary"}\n';
  const exec = async (_program, args) => args.includes("--files-without-match")
    ? { code: 0, stdout: path + "\0", stderr: "" }
    : { code: 0, stdout, stderr: "" };

  const result = await searchContents(exec, { folder }, "needle", false);
  assert.equal(result.partial, true);
  assert.equal(result.files[0]?.relative, "Solo.txt");
  assert.equal(result.files[0].matches[0].text, "needle");
});

test("an unfinished match group is omitted when the file contains a later NUL", async () => {
  const exec = async (_program, args) => args.includes("--files-without-match")
    ? { code: 1, stdout: "", stderr: "" }
    : { code: 0, stdout: match + '{"type":"end",', stderr: "" };

  assert.deepEqual(await searchContents(exec, { folder }, "needle", false), { files: [], partial: true });
});

test("search offsets convert UTF-8 bytes to UTF-16 after an ASCII prefix", async () => {
  const record = JSON.parse(match);
  record.data.lines.text = "ascii😀éneedle\n";
  record.data.submatches = [{ start: 11, end: 17 }];
  const end = JSON.stringify({ type: "end", data: { path: { text: path } } });
  const exec = async () => ({ code: 0, stdout: JSON.stringify(record) + "\n" + end + '\n{"type":"summary"}\n', stderr: "" });
  const result = await searchContents(exec, { folder }, "needle", false);
  assert.deepEqual(result.files[0].matches[0], { line: 1, text: "ascii😀éneedle", start: 8, end: 14 });
});

test("a remote pipeline failure cannot be reported as ripgrep's successful zero-match result", async () => {
  const exec = async () => ({ code: 1, stdout: "", stderr: "head: invalid option -- c" });
  await assert.rejects(searchContents(exec, { folder, machine: "remote" }, "needle", false),
    /head: invalid option/);
});

test("content search includes hidden and linked files by default and completes through a loop", async () => {
  const linked = path.replace("Solo.txt", "alias/Solo.txt");
  const end = JSON.stringify({ type: "end", data: { path: { text: linked } } });
  const exec = async (_program, args) => {
    assert.ok(args.includes("--hidden"));
    assert.ok(args.includes("--follow"));
    assert.ok(args.includes("--no-require-git"));
    return { code: 2, stdout: match.replace(path, linked) + end + '\n{"type":"summary"}\n',
      stderr: "rg: File system loop found: /workspace/loop points to an ancestor /workspace\n" };
  };
  const result = await searchContents(exec, { folder }, "needle");
  assert.equal(result.partial, false);
  assert.deepEqual(result.files.map(file => file.relative), ["alias/Solo.txt"]);
});

test("a directory loop does not hide a genuine content search failure", async () => {
  const exec = async () => ({ code: 2, stdout: '{"type":"summary"}\n', stderr:
    "rg: File system loop found: /workspace/loop points to an ancestor /workspace\n" +
    "rg: /workspace/locked: Permission denied (os error 13)\n" });
  await assert.rejects(searchContents(exec, { folder }, "needle"), /Permission denied/);
});

test("publishes a verified remote file before the producer finishes and omits a late binary file", async () => {
  const root = { folder, machine: "remote" };
  const directory = "/tmp/.herdr-swifttree-content-AbC012xYz9";
  const binary = path.replace("Solo", "Binary");
  const second = path.replace("Solo", "After");
  const end = (filename, binaryOffset = null) => JSON.stringify({
    type: "end", data: { path: { text: filename }, binary_offset: binaryOffset },
  }) + "\n";
  const text = "x".repeat(70000) + "é needle";
  const firstPage = Buffer.from(match.replace("needle\\n", text + "\\n") + end(path)
    + match.replace(path, binary) + end(binary, 100000));
  const splitCharacter = firstPage.indexOf(Buffer.from("é")) + 1;
  const fullOutput = Buffer.concat([firstPage, Buffer.from(match.replace(path, second) + end(second) + '{"type":"summary"}\n')]);
  const finished = Promise.withResolvers();
  let released = false;
  let waits = 0;
  const publications = [];
  const cleanup = [];
  const access = {
    async exec(name, args, options) {
      assert.equal(options.on, "remote");
      if (args.at(-1) === "swifttree-prepare") return { code: 0, stdout: directory + "\n", stderr: "" };
      cleanup.push([name, args.at(-1)]);
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const search = {
    async exec(_program, args, options) {
      assert.equal(options.on, "remote");
      if (args[2] === "swifttree-search") return finished.promise;
      assert.equal(args[2], "swifttree-page");
      assert.equal(args[3], directory);
      const offset = Number(args[4]);
      const cap = offset < splitCharacter ? Math.min(offset + 32768, splitCharacter) : offset + 32768;
      const data = (released ? fullOutput : firstPage).subarray(offset, cap);
      return { code: 0, stdout: encodePage(data), stderr: "" };
    },
    cancel() { assert.fail("the successful producer should not be cancelled"); },
  };
  const result = await searchRemoteContents(access, search, root, "needle", false, () => true, () => {
    assert.ok(++waits < 3, "The first file must publish before the producer is released");
  }, files => {
    publications.push(files.map(file => file.path));
    if (!released) {
      assert.deepEqual(files.map(file => file.path), [path]);
      assert.equal(files[0].matches[0].text, text);
      released = true;
      finished.resolve({ code: 0, stdout: "", stderr: "\nswifttree-rg-exit:0\n" });
    }
  });
  assert.deepEqual(publications, [[path], [second, path]]);
  assert.deepEqual(result.files.map(file => file.path), [second, path]);
  assert.equal(result.partial, false);
  assert.deepEqual(cleanup, [["rm", directory + "/results"], ["rmdir", directory]]);
});

test("a remote page failure cancels the producer and removes temporary results", async () => {
  const directory = "/tmp/.herdr-swifttree-content-AbC012xYz9";
  const producer = Promise.withResolvers();
  const operations = [];
  const access = {
    async exec(name, args) {
      operations.push([name, args.at(-1)]);
      return { code: 0, stdout: name === "sh" ? directory + "\n" : "", stderr: "" };
    },
  };
  const search = {
    async exec(_program, args) {
      if (args[2] === "swifttree-search") return producer.promise;
      return { code: 1, stdout: "", stderr: "dd could not read results" };
    },
    cancel() {
      operations.push(["cancel"]);
      producer.reject(new Error("cancelled"));
    },
  };
  await assert.rejects(searchRemoteContents(access, search, { folder, machine: "remote" }, "needle", false,
    () => true, () => assert.fail("must stop on read failure"), () => assert.fail("must not publish")),
  /Could not read the search results/);
  assert.deepEqual(operations, [
    ["sh", "swifttree-prepare"], ["cancel"], ["rm", directory + "/results"], ["rmdir", directory],
  ]);
});

test("a retired local search signals its producer before removing the results file", async () => {
  const directory = "/tmp/.herdr-swifttree-content-AbC012xYz9";
  const launch = Promise.withResolvers();
  const effects = [];
  let current = true;
  let cancelled = false;
  const access = {
    async exec(name, args) {
      if (args[2] === "swifttree-status") return { code: cancelled ? 0 : 1, stdout: "143", stderr: "" };
      if (args[2] === "swifttree-launch") return launch.promise;
      effects.push(name);
      if (args.at(-1) === "swifttree-prepare") return { code: 0, stdout: directory, stderr: "" };
      if (name === "touch") {
        cancelled = true;
        launch.resolve({ code: 0, stdout: "", stderr: "" });
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const search = {
    async exec() { return { code: 0, stdout: "", stderr: "" }; },
    cancel() { effects.push("cancel"); },
  };
  assert.equal(await searchLocalContents(access, search, "", { folder }, "needle", false,
    () => current, () => { current = false; }, () => assert.fail("must not publish")), null);
  assert.deepEqual(effects, ["sh", "touch", "cancel", "sh", "rm", "rmdir"]);
});

test("a failed local status read requests cancellation before cleanup", async () => {
  const directory = "/tmp/.herdr-swifttree-content-AbC012xYz9";
  const effects = [];
  const access = {
    async exec(name, args) {
      if (args[2] === "swifttree-status") throw new Error("status request failed");
      if (args[2] === "swifttree-cleanup") effects.push("signal and wait");
      if (name === "rm" || name === "rmdir") effects.push(name);
      return { code: 0, stdout: args[2] === "swifttree-prepare" ? directory : "", stderr: "" };
    },
  };
  const search = {
    exec: async () => ({ code: 0, stdout: "", stderr: "" }),
    cancel() {},
  };
  await assert.rejects(searchLocalContents(access, search, "", { folder }, "needle", false,
    () => true, () => {}, () => assert.fail("must not publish")), /status request failed/);
  assert.deepEqual(effects, ["signal and wait", "rm", "rmdir"]);
});

test("a Linux local search reads a verified row before the background producer exits", async () => {
  const directory = "/tmp/.herdr-swifttree-content-AbC012xYz9";
  const first = Buffer.from(match + JSON.stringify({ type: "end", data: { path: { text: path } } }) + "\n");
  let snapshot = first;
  let released = false;
  const access = {
    async exec(_name, args) {
      if (args[2] === "swifttree-status") return { code: released ? 0 : 1, stdout: "0", stderr: "" };
      return { code: 0, stdout: directory, stderr: "" };
    },
  };
  const search = {
    async exec(_name, args) {
      const stdout = args[2] === "swifttree-page" ? encodePage(snapshot.subarray(Number(args[4]))) : "";
      return { code: 0, stdout, stderr: "" };
    },
    cancel() { assert.fail("the successful producer should not be cancelled"); },
  };
  const result = await searchLocalContents(access, search, "", { folder }, "needle", false,
    () => true, () => {}, files => {
      assert.equal(released, false);
      assert.equal(files[0].matches[0].text, "needle");
      snapshot = Buffer.concat([first, Buffer.from('{"type":"summary"}\n')]);
      released = true;
    });
  assert.equal(result.partial, false);
  assert.equal(result.files.length, 1);
});

test("replacing a local query also cancels an in-progress binary verification", async () => {
  const directories = ["/tmp/.herdr-swifttree-content-AbC012xYz9", "/tmp/.herdr-swifttree-content-0123456789"];
  const signals = [];
  let prepared = 0;
  let current = true;
  const access = {
    async exec(name, args) {
      if (args[2] === "swifttree-prepare") return { code: 0, stdout: directories[prepared++], stderr: "" };
      if (args[2] === "swifttree-status") {
        if (args[3] === directories[0]) return { code: 0, stdout: "0", stderr: "" };
        return { code: signals.length ? 0 : 1, stdout: "143", stderr: "" };
      }
      if (name === "touch") signals.push(args.at(-1));
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const search = {
    async exec(_name, args) {
      const stdout = args[2] === "swifttree-page" && args[4] === "0" ? encodePage(match) : "";
      return { code: 0, stdout, stderr: "" };
    },
    cancel() {},
  };
  const result = await searchLocalContents(access, search, "", { folder }, "needle", true,
    () => current, () => { if (prepared === 2) current = false; }, () => assert.fail("must not publish"));
  assert.equal(result, null);
  assert.deepEqual(signals, [directories[1] + "/cancel"]);
});

test("local binary verification accepts only complete NUL-terminated paths", async () => {
  const directories = ["/tmp/.herdr-swifttree-content-AbC012xYz9", "/tmp/.herdr-swifttree-content-0123456789"];
  const other = path.replace("Solo", "Unconfirmed");
  let prepared = 0;
  const access = {
    async exec(_name, args) {
      const stdout = args[2] === "swifttree-prepare" ? directories[prepared++] : "0";
      return { code: 0, stdout, stderr: "" };
    },
  };
  const search = {
    async exec(_name, args) {
      let stdout = "";
      if (args[2] === "swifttree-page" && args[4] === "0") {
        stdout = encodePage(args[3] === directories[0] ? match + match.replace(path, other) : path + "\0" + other);
      }
      return { code: 0, stdout, stderr: "" };
    },
    cancel() { assert.fail("the successful producer should not be cancelled"); },
  };
  const result = await searchLocalContents(access, search, "", { folder }, "needle", false,
    () => true, () => {}, () => assert.fail("unconfirmed rows must not publish"));
  assert.equal(result.partial, true);
  assert.deepEqual(result.files.map(file => file.path), [path]);
});

test("reserved spool names are excluded through aliases without omitting ordinary folders", async () => {
  const directory = "/tmp/.herdr-swifttree-content-AbC012xYz9";
  for (const root of ["/workspace", "/", "/tmp"]) {
    const access = {
      async exec(_program, args) {
        if (args[2] === "swifttree-launch") {
          assert.equal(args[5], root);
          assert.equal(args.filter(arg => arg.startsWith("!.herdr-swifttree-")).length, 3);
          assert.ok(!args.some(arg => arg.startsWith("!swifttree-content-")));
          return { code: 1, stdout: "", stderr: "fixture exits after checking arguments" };
        }
        return { code: 0, stdout: directory, stderr: "" };
      },
    };
    const search = {
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      cancel() {},
    };
    await assert.rejects(searchLocalContents(access, search, "", { folder: root }, "needle", true,
      () => true, () => {}, () => assert.fail("must not publish")), /fixture exits after checking arguments/);
  }
});

test("large result pages yield before processing more records", async () => {
  const directory = "/tmp/.herdr-swifttree-content-AbC012xYz9";
  const records = match.repeat(80) + JSON.stringify({ type: "end", data: { path: { text: path } } }) +
    '\n{"type":"summary"}\n';
  const access = {
    async exec(_program, args) {
      return { code: 0, stdout: args[2] === "swifttree-prepare" ? directory : "0", stderr: "" };
    },
  };
  const search = {
    async exec(_program, args) {
      return { code: 0, stdout: args[4] === "0" ? encodePage(records) : "", stderr: "" };
    },
    cancel() {},
  };
  let yielded = false;
  const result = await searchLocalContents(access, search, "", { folder }, "needle", false,
    () => true, () => {}, () => assert.ok(yielded), () => { yielded = true; });
  assert.equal(result.files[0].matches.length, 80);
  assert.equal(result.partial, false);
});

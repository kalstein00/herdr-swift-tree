import assert from "node:assert/strict";
import test from "node:test";
import { searchContents, searchRemoteContents } from "../mods/swifttree/content-search.js";

const folder = "/workspace";
const path = folder + "/Solo.txt";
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

test("a remote pipeline failure cannot be reported as ripgrep's successful zero-match result", async () => {
  const exec = async () => ({ code: 1, stdout: "", stderr: "head: invalid option -- c" });
  await assert.rejects(searchContents(exec, { folder, machine: "remote" }, "needle", false),
    /head: invalid option/);
});

test("publishes a verified remote file before the producer finishes and omits a late binary file", async () => {
  const root = { folder, machine: "remote" };
  const directory = "/tmp/swifttree-content-AbC012xYz9";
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
      return { code: 0, stdout: data.toString("hex"), stderr: "" };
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
  const directory = "/tmp/swifttree-content-AbC012xYz9";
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
  /Could not read the remote search results/);
  assert.deepEqual(operations, [
    ["sh", "swifttree-prepare"], ["cancel"], ["rm", directory + "/results"], ["rmdir", directory],
  ]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { collectLinuxFiles } from "../mods/swifttree/file-search.js";

const root = "/work tree";
const machine = "ssh-fixture";
const page = (...records) => records.join("\0") + "\0";

test("SSH filename search uses one ripgrep walk and returns the first page with the prepare reply", async () => {
  const commands = [];
  const published = [];
  const access = {
    async prepareSearchListing(on, scope, args) {
      assert.equal(on, machine);
      assert.equal(args[4], root);
      commands.push("prepare");
      assert.match(args[2], /rg --files --null --hidden/);
      assert.match(args[2], /git ls-files -z --cached --ignored --exclude-standard/);
      return { code: 0, stdout: '{"chunks":2}\n' + page(".Hidden.txt", "sub/한글\nProof.txt") };
    },
    async readSearchPage(on, path) {
      assert.match(path, /\/chunk-00000001$/);
      assert.equal(on, machine);
      commands.push("read");
      return { code: 0, stdout: page("Last.txt", ".Hidden.txt", "../Outside.txt") };
    },
    async releaseSearchListing() { commands.push("release"); },
  };

  await collectLinuxFiles(access, root, machine, () => true, (files, complete) =>
    published.push({ paths: files.map(file => file.path), complete }));

  assert.deepEqual(published, [
    { paths: [`${root}/.Hidden.txt`, `${root}/sub/한글\nProof.txt`], complete: false },
    { paths: [`${root}/.Hidden.txt`, `${root}/sub/한글\nProof.txt`, `${root}/Last.txt`], complete: true },
  ]);
  assert.deepEqual(commands, ["prepare", "read", "release"]);
});

function directoryAccess(responses) {
  const prepared = [];
  const released = [];
  const reads = [];
  const pages = new Map();
  return {
    prepared, released, reads,
    async prepareSearchListing(on, scope, args, cleanup) {
      assert.equal(on, machine);
      assert.deepEqual(args.slice(0, 2), ["sh", "-c"]);
      assert.equal(args.at(-1), scope);
      assert.equal(cleanup.at(-1), scope);
      const response = responses[prepared.length];
      const mode = args[2].includes("rg --files") ? "rg" : args[2].includes("ls-files -z") ? "git" : "find";
      assert.equal(mode, response.mode);
      assert.equal(args[4], response.root ?? root);
      prepared.push(scope);
      if (!response.pages) return { code: 44 };
      pages.set(scope, response.pages);
      const header = JSON.stringify({ chunks: response.pages.length, ignoreCase: response.ignoreCase ?? false });
      return { code: 0, stdout: header + "\n" + (response.pages[0] ?? "") };
    },
    async readSearchPage(on, path) {
      assert.equal(on, machine);
      const index = path.lastIndexOf("/chunk-");
      assert.ok(index > 0);
      reads.push(path);
      return { code: 0, stdout: pages.get(path.slice(0, index))[Number(path.slice(index + 7))] };
    },
    async releaseSearchListing(scope) { released.push(scope); },
  };
}

test("SSH filename search without ripgrep filters remote pages by Git scope and physical link type", async () => {
  const actualName = "한글\nProof.txt";
  const access = directoryAccess([
    { mode: "rg" },
    { mode: "git", ignoreCase: true, pages: [page(`deep/${actualName.toLowerCase()}`, "embedded", "link.txt", "directory-link", "dangling", "gone.txt")] },
    { mode: "find", pages: [page("ddDeep", `ffDeep/${actualName}`, "ddIgnored", "ffIgnored/Hidden.txt", "lfLink.txt"),
      page("ldDirectory-link", "lNDangling", "ddEmbedded", "ffEmbedded/Keep.txt", "ffEmbedded/Drop.txt")] },
    { mode: "git", root: `${root}/Embedded`, pages: [page("Keep.txt")] },
  ]);
  const published = [];
  await collectLinuxFiles(access, root, machine, () => true, files => published.push([...files]));

  assert.deepEqual(published.map(files => files.map(file => file.path)), [
    [`${root}/Deep/${actualName}`, `${root}/Link.txt`],
    [`${root}/Deep/${actualName}`, `${root}/Link.txt`, `${root}/Embedded/Keep.txt`],
  ]);
  assert.equal(published[1][0].name, actualName);
  assert.equal(published[1][2].folder, "Embedded");
  assert.equal(access.reads.length, 1);
  assert.deepEqual(new Set(access.released), new Set(access.prepared));
});

test("SSH filename search releases its listing and stops reading pages after the root changes", async () => {
  const access = directoryAccess([{ mode: "rg", pages: [page("First.txt"), page("Second.txt")] }]);
  let current = true;
  const observed = [];
  await collectLinuxFiles(access, root, machine, () => current, files => {
    observed.push(...files.map(file => file.name));
    current = false;
  });

  assert.deepEqual(observed, ["First.txt"]);
  assert.equal(access.reads.length, 0);
  assert.deepEqual(access.released, access.prepared);
});

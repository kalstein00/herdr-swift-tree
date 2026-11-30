import assert from "node:assert/strict";
import test from "node:test";
import { matchingFiles } from "../mods/swifttree/file-search.js";

function file(name, folder = "") {
  return { name, folder, path: folder ? folder + "/" + name : name };
}

test("prefers filename prefixes and meaningful word starts over an embedded substring", () => {
  const items = [
    file("icon.ts"),
    file("Team-Controller.ts"),
    file("ControllerService.ts"),
    file("Controller.ts"),
  ];
  assert.deepEqual(matchingFiles(items, "con").map(({ file }) => file.name),
    ["Controller.ts", "ControllerService.ts", "Team-Controller.ts", "icon.ts"]);
});

test("matches relative paths and highlights only the filename portion of a path match", () => {
  const browser = file("Controller.ts", "src/browser");
  const server = file("Controller.ts", "src/server");
  const [top] = matchingFiles([browser, server], "server/con");
  assert.equal(top.file, server);
  assert.deepEqual(top.hits, [0, 1, 2]);
});

test("a contiguous filename match stays above a longer gapped match", () => {
  const contiguous = file("xabcdefg.ts");
  const gapped = file("X-a-bcdefg.ts");
  assert.deepEqual(matchingFiles([gapped, contiguous], "abcdefg").map(({ file }) => file),
    [contiguous, gapped]);
});

test("camel-case scoring works when other filename characters are Unicode", () => {
  const camelCase = file("xBuild-é.txt");
  const lowercase = file("xbuild.txt");
  assert.deepEqual(matchingFiles([lowercase, camelCase], "bui").map(({ file }) => file),
    [camelCase, lowercase]);
  assert.deepEqual(matchingFiles([file("🦀acontroller.ts"), file("🦀zController.ts")], "con")[0].hits,
    [2, 3, 4]);
});

test("quoted queries require a contiguous match and keep Unicode highlight positions", () => {
  const literal = file("🦀한글정리.ts");
  const fuzzy = file("🦀한-글.ts");
  const folderOnly = file("other.ts", "한글");
  assert.deepEqual(matchingFiles([fuzzy, literal, folderOnly], '"한글"').map(({ file, hits }) => [file, hits]),
    [[literal, [1, 2]]]);
});

test("narrowing a large result set can still find entries outside an earlier result page", () => {
  const items = Array.from({ length: 900 }, (_, index) => file("worker-" + index + ".ts"));
  items.push(file("WorkerExactProof.ts"));
  assert.equal(matchingFiles(items, "worker").length, 512);
  assert.deepEqual(matchingFiles(items, "workerexactproof").map(({ file }) => file.name), ["WorkerExactProof.ts"]);
});

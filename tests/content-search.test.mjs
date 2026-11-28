import assert from "node:assert/strict";
import test from "node:test";
import { searchContents } from "../mods/swifttree/content-search.js";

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

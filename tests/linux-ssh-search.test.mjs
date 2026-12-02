import assert from "node:assert/strict";
import test from "node:test";
import { createLinuxDirectoryAccess } from "../mods/swifttree/linux-directory-access.js";
import { createLinuxRemotePreview } from "../mods/swifttree/linux-remote-preview.js";

test("a cancelled remote search cannot return its late response to the caller", async () => {
  let complete;
  const response = new Promise(resolve => { complete = resolve; });
  const access = createLinuxDirectoryAccess(
    (_command, _args, options) => options.on === "remote" ? response : Promise.resolve({ code: 1 }),
    async () => ({ code: 0, stdout: '{"machines":[]}' }),
  );
  const old = access.search();
  const request = old.exec("sh", [], { on: "remote" });
  old.cancel();
  const fresh = access.search();
  assert.deepEqual(await fresh.exec("rg", [], { on: "different" }), { code: 1 });
  complete({ code: 0, stdout: "old result" });
  await assert.rejects(request, /Search cancelled/);
});

test("opens remote preview against the selected machine, literal path and version", async () => {
  const contents = Buffer.from("REMOTE FIXTURE\n" + "pad\n".repeat(1500) + "last match\n");
  const version = `1|2|${contents.length}|mtime|ctime`;
  const path = "/home/test/selected root/Proof's file.txt";
  const preview = createLinuxRemotePreview(async (command, args, options) => {
    assert.equal(command, "sh");
    assert.equal(options.on, "remote");
    const [file, offset, count, expected] = args.slice(-4);
    assert.equal(file, path);
    if (expected && expected !== version) return { code: 46, stdout: "" };
    const payload = contents.subarray(Number(offset), Number(offset) + Number(count)).toString("base64");
    return { code: 0, stdout: version + "\n" + payload };
  });
  const first = await preview.readPage(path, "remote", 0, null, () => true);
  assert.ok(first.text.startsWith("REMOTE FIXTURE\n"));
  assert.ok(first.partial);
  const match = { path, machine: "remote", version: first.version, line: 1502, column: 0 };
  const context = await preview.readMatch(match, () => true);
  assert.equal(context.lines[match.line - context.startLine], "last match");
  assert.equal(await preview.readMatch({ ...match, version: "stale" }, () => true), null);
});

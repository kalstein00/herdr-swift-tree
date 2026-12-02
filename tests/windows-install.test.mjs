import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const installer = fileURLToPath(new URL("../scripts/install-swifttree.ps1", import.meta.url));
const layout = { children: [{ id: "files", type: "block", content: { mod: "files" } }] };
const timeout = { error: "the window did not answer" };

async function prepareInstall(t, switchReply, activeLayout) {
  const temp = await realpath(tmpdir());
  const home = await mkdtemp(join(temp, "swifttree install "));
  assert.equal(dirname(await realpath(home)), temp);
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "layouts"));
  await writeFile(join(home, "layouts", "swifttree.json"), JSON.stringify(layout));
  await writeFile(join(home, "keys.json"), "{}");
  const app = join(home, "herdr.cmd");
  await writeFile(app, [
    "@echo off",
    ...(activeLayout ? [`if "%*"=="status" (echo {"layout":"${activeLayout}"} & exit /b 0)`] : []),
    'if not "%*"=="do layout.switch --name swifttree" exit /b 2',
    `echo ${JSON.stringify(switchReply)}`,
    `exit /b ${switchReply?.error ? 1 : 0}`,
  ].join("\r\n"));
  return {
    home,
    install: () => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy",
      "RemoteSigned", "-File", installer, "-AppHome", home, "-HerdrApp", app]),
  };
}

test("a window reply timeout keeps the installation ready for manual layout selection", async t => {
  const { home, install } = await prepareInstall(t, timeout);
  const { stdout } = await install();
  assert.match(stdout, /Ctrl\+Shift\+P/i);
  assert.match(stdout, /Layout:\s+Swifttree/i);
  const installed = JSON.parse(await readFile(join(home, "layouts", "swifttree.json"), "utf8"));
  assert.equal(installed.children.find(node => node.id === "files").content.mod, "swifttree");
  const keys = JSON.parse(await readFile(join(home, "keys.json"), "utf8"));
  assert.equal(keys["layout:swifttree"]["ctrl-p"], "swifttree.search-filenames");
  const matcher = await readFile(join(home, "mods", "swifttree", "filename-matcher.js"));
  assert.deepEqual(matcher, await readFile(new URL("../mods/swifttree/filename-matcher.js", import.meta.url)));
  for (const name of ["linux-directory-access.js", "linux-preview.js", "linux-remote-preview.js"]) {
    const installedScript = await readFile(join(home, "mods", "swifttree", name));
    assert.deepEqual(installedScript, await readFile(new URL(`../mods/swifttree/${name}`, import.meta.url)));
  }
  assert.ok((await readdir(join(home, "mods", "swifttree"))).includes("swifttree-windows.exe"));
  assert.ok(!(await readdir(home)).some(name => name.startsWith(".swifttree-install-")));
});

test("a late switch can be confirmed by the active layout", async t => {
  const { install } = await prepareInstall(t, timeout, "swifttree");
  const { stdout } = await install();
  assert.match(stdout, /Swifttree layout is active/i);
  assert.doesNotMatch(stdout, /Ctrl\+Shift\+P/i);
});

test("an empty switch reply cannot confirm activation when Herdr still shows main", async t => {
  const { install } = await prepareInstall(t, null, "main");
  const { stdout } = await install();
  assert.match(stdout, /Layout:\s+Swifttree/i);
  assert.doesNotMatch(stdout, /Swifttree layout is active/i);
});

test("an explicit switch rejection restores the previous installation", async t => {
  const { home, install } = await prepareInstall(t, { error: "unknown layout" });
  const mod = join(home, "mods", "swifttree");
  await mkdir(mod, { recursive: true });
  await writeFile(join(mod, "previous.js"), "previous version");
  await assert.rejects(install, /unknown layout/);
  assert.deepEqual(await readdir(mod), ["previous.js"]);
  assert.equal(await readFile(join(home, "layouts", "swifttree.json"), "utf8"), JSON.stringify(layout));
  assert.equal(await readFile(join(home, "keys.json"), "utf8"), "{}");
});

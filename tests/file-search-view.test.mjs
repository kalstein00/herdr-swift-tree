import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { matchingFiles } from "../mods/swifttree/file-search.js";

const source = await readFile(new URL("../mods/swifttree/file-search-view.js", import.meta.url), "utf8");

test("Enter opens the highlighted file while an SSH refresh is waiting to render", () => {
  const handlers = {};
  let query = "proof";
  const input = {
    value: () => query,
    on: (event, handler) => { handlers[event] = handler; },
    focus() {},
  };
  const element = new Proxy({}, { get: () => () => element });
  const build = () => element;
  const createView = new Function("div", "h_flex", "Input", "InputState", "v_flex", "shared", "theme",
    "matchingFiles", source.replace(/^import .*;\r?$/gm, "").replace(/^export /gm, "") + "\nreturn FileSearchView;");
  const FileSearchView = createView(build, build, { new: build }, { new: () => input }, build,
    () => null, () => ({}), matchingFiles);
  const cx = { focus_handle() {} };
  const root = { key: "ssh-fixture", machine: "fixture" };
  const view = new FileSearchView("picker", () => root, cx);
  view.root = root;
  const opened = [];
  view.open = (file, target = view.root) => opened.push([file.name, target.key]);

  view.files = [{ name: "OldProof.txt", path: "/old", folder: "" }];
  view.refresh();
  view.render(cx);
  view.files = [{ name: "NewProof.txt", path: "/new", folder: "" }];
  view.refresh();
  handlers.submit();
  view.render(cx);
  handlers.submit();
  query = "other";
  handlers.submit();

  assert.deepEqual(opened, [["OldProof.txt", root.key], ["NewProof.txt", root.key]]);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { collectLinuxFiles, matchingFiles } from "../mods/swifttree/file-search.js";

const source = await readFile(new URL("../mods/swifttree/file-search-view.js", import.meta.url), "utf8");

test("canceling an SSH refresh keeps the last completed cached links", async () => {
  const root = { key: "ssh-cache", folder: "/fixture", machine: "fixture" };
  const input = { value: () => "link", on() {}, focus() {} };
  const response = name => ({ code: 0, stdout: '{"chunks":1}\n' + name + "\0" });
  let job;
  let supplement = () => response("FileLink.txt");
  const cx = { focus_handle() {}, notify() {}, spawn(callback) { job = callback(cx); } };
  const access = {
    prepareSearchListing(_machine, _scope, _argv, _cleanup, stage) {
      return stage === "filename_scan" ? response("Ordinary.txt") : supplement();
    },
    async releaseSearchListing() {},
    async waitForSearchCleanup() {},
    beginFilenameSearch() { return () => {}; },
    close() {},
  };
  const createView = new Function("InputState", "shared", "createDirectoryAccess", "collectLinuxFiles", "matchingFiles",
    source.replace(/^import .*;\r?$/gm, "").replace(/^export /gm, "") + "\nreturn FileSearchView;");
  const FileSearchView = createView({ new: () => input }, () => null, () => access, collectLinuxFiles, matchingFiles);
  const open = () => {
    const view = new FileSearchView("picker", () => root, cx);
    view.sync(cx);
    return view;
  };
  const first = open();
  await job;
  first.close();
  const held = Promise.withResolvers();
  const entered = Promise.withResolvers();
  supplement = () => { entered.resolve(); return held.promise; };
  const second = open();
  await entered.promise;
  const cachedDuringRefresh = second.rows.map(({ file }) => file.name);
  second.close();
  held.resolve(response("FileLink.txt"));
  await job;
  const third = open();
  const cachedAfterCancel = third.rows.map(({ file }) => file.name);
  await job;
  assert.deepEqual([cachedDuringRefresh, cachedAfterCancel], [["FileLink.txt"], ["FileLink.txt"]]);
});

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

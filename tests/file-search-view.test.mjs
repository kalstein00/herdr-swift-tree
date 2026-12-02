import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { collectLinuxFiles, matchFilenameBatches, matchingFiles } from "../mods/swifttree/file-search.js";
import { resultLimit } from "../mods/swifttree/filename-matcher.js";
import { readRecentFiles } from "../mods/swifttree/recent-files.js";

const source = await readFile(new URL("../mods/swifttree/file-search-view.js", import.meta.url), "utf8");

function loadView(bindings) {
  bindings = { readRecentFiles, matchingFiles, resultLimit, ...bindings };
  const body = source.replace(/^import .*;\r?$/gm, "").replace(/^export /gm, "");
  return new Function(...Object.keys(bindings), body + "\nreturn FileSearchView;")(...Object.values(bindings));
}

function pickerElements(clicks = []) {
  const element = new Proxy({}, { get: (_target, method) => (...args) => {
    if (method === "on_click") clicks.push(args[0]);
    return element;
  } });
  const build = () => element;
  return { div: build, h_flex: build, Input: { new: build }, v_flex: build, theme: () => ({}) };
}

function rankingContext(notify) {
  const scheduled = [];
  const cx = {
    focus_handle() {},
    notify,
    timer: { after(_ms, callback) {
      scheduled.push(callback);
      return { cancel() {} };
    } },
  };
  return { cx, scheduled, finish: () => { while (scheduled.length) scheduled.shift()(cx); } };
}

test("typing a newer query cancels a long ranking pass before it can publish", () => {
  let query = "worker";
  const handlers = {};
  const input = { value: () => query, on: (event, handler) => { handlers[event] = handler; }, focus() {} };
  const publications = [];
  const { cx, scheduled, finish } = rankingContext(() => publications.push(view.rows.map(({ file }) => file.name)));
  const FileSearchView = loadView({ InputState: { new: () => input }, shared: () => null, matchFilenameBatches });
  const view = new FileSearchView("picker", () => null, cx);
  view.files = Array.from({ length: 5000 }, (_, index) =>
    ({ name: "Worker" + index + ".ts", path: "/worker/" + index, folder: "" }));
  view.files.push({ name: "CurrentQuery.ts", path: "/new", folder: "" });
  view.refresh(cx);
  const stale = scheduled.shift();
  assert.ok(stale);
  query = "currentquery";
  handlers.change(null, cx);
  stale(cx);
  finish();
  assert.deepEqual(publications.filter(rows => rows.length), [["CurrentQuery.ts"]]);
  assert.deepEqual(view.rows.map(({ file }) => file.name), ["CurrentQuery.ts"]);
});

test("Enter can open a recent file with a blank query before the listing responds", async () => {
  const root = { key: "ssh-history", folder: "/fixture", machine: "fixture" };
  const file = { name: "Proof.txt", path: "/fixture/Alpha/Proof.txt", folder: "Alpha" };
  const flight = Promise.withResolvers();
  const handlers = {};
  const input = { value: () => "", on: (event, handler) => { handlers[event] = handler; }, focus() {} };
  const access = { waitForSearchCleanup() {}, close() {} };
  let load;
  const FileSearchView = loadView({
    ...pickerElements(), InputState: { new: () => input }, shared: () => null, matchFilenameBatches,
    createDirectoryAccess: () => access, collectLinuxFiles: () => flight.promise,
    readRecentFiles: () => [file],
  });
  const { cx } = rankingContext(() => {});
  cx.spawn = callback => { load = callback(cx); };
  const picker = new FileSearchView("picker", () => root, cx);
  const opened = [];
  picker.open = selected => opened.push(selected);
  picker.render(cx);
  handlers.submit();
  flight.resolve([]);
  await load;
  assert.deepEqual(opened, [file]);
});

test("the completed SSH refresh prevents an older pass from publishing a renamed file", async () => {
  const root = { key: "ssh-rename", folder: "/fixture", machine: "fixture" };
  const oldFile = { name: "OldProof.txt", path: "/old", folder: "" };
  const newFile = { name: "NewProof.txt", path: "/new", folder: "" };
  const filler = Array.from({ length: 4096 }, (_, index) =>
    ({ name: "Other" + index, path: "/other" + index, folder: "" }));
  const refresh = Promise.withResolvers();
  let query = "";
  const handlers = {};
  const input = { value: () => query, on: (event, handler) => { handlers[event] = handler; }, focus() {} };
  const access = { beginFilenameSearch: () => () => {}, waitForSearchCleanup() {}, close() {} };
  let listing = [oldFile, ...filler];
  const clicks = [];
  const FileSearchView = loadView({
    ...pickerElements(clicks),
    InputState: { new: () => input }, shared: () => null, matchFilenameBatches,
    createDirectoryAccess: () => access, collectLinuxFiles: async () => listing,
  });
  const publications = [];
  let view;
  let load;
  const { cx, scheduled, finish } = rankingContext(() => publications.push(view.rows.map(({ file }) => file.name)));
  cx.spawn = callback => { load = callback(cx); };
  view = new FileSearchView("picker", () => root, cx);
  view.sync(cx);
  await load;
  view.close();

  listing = refresh.promise;
  view = new FileSearchView("picker", () => root, cx);
  view.sync(cx);
  query = "proof";
  handlers.change(null, cx);
  finish();
  view.render(cx);
  const opened = [];
  view.open = file => opened.push(file.name);
  handlers.submit();
  assert.deepEqual(opened, ["OldProof.txt"]);
  const clickCached = clicks[0];
  publications.length = 0;
  view.refresh(cx);
  assert.ok(scheduled.length > 0);
  refresh.resolve([newFile, ...filler]);
  await load;
  handlers.submit();
  clickCached();
  finish();
  view.render(cx);
  handlers.submit();

  assert.deepEqual(publications.filter(rows => rows.length), [["NewProof.txt"]]);
  assert.deepEqual(view.rows.map(({ file }) => file), [newFile]);
  assert.deepEqual(opened, ["OldProof.txt", "NewProof.txt"]);
});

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
  const FileSearchView = loadView({
    InputState: { new: () => input }, shared: () => null,
    createDirectoryAccess: () => access, collectLinuxFiles, matchFilenameBatches,
  });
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
  const FileSearchView = loadView({
    ...pickerElements(),
    InputState: { new: () => input }, shared: () => null, matchFilenameBatches,
  });
  const cx = { focus_handle() {} };
  const root = { key: "ssh-fixture", machine: "fixture" };
  const view = new FileSearchView("picker", () => root, cx);
  view.root = root;
  const opened = [];
  view.open = (file, target = view.root) => opened.push([file.name, target.key]);

  view.files = [{ name: "OldProof.txt", path: "/old", folder: "" }];
  view.refresh(cx);
  view.render(cx);
  view.files = [{ name: "NewProof.txt", path: "/new", folder: "" }];
  view.refresh(cx);
  handlers.submit();
  view.render(cx);
  handlers.submit();
  query = "other";
  handlers.submit();

  assert.deepEqual(opened, [["OldProof.txt", root.key], ["NewProof.txt", root.key]]);
});

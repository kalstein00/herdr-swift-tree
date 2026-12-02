import assert from "node:assert/strict";
import test from "node:test";
import { readRecentFiles, recordRecentFile } from "../mods/swifttree/recent-files.js";

test("restores last-opened order and isolates folders and machines", () => {
  let serialized;
  const read = () => serialized;
  const write = (_key, value) => { serialized = value; };
  const root = { folder: "/fixture", machine: "remote-a" };
  const alpha = "/fixture/Alpha/Proof.txt";
  const bravo = "/fixture/Bravo/Proof.txt";
  const outside = "/fixture-other/Proof.txt";
  recordRecentFile(root, alpha, read, write);
  recordRecentFile(root, bravo, read, write);
  recordRecentFile(root, outside, read, write);
  recordRecentFile(root, alpha, read, write);
  recordRecentFile({ ...root, machine: "remote-b" }, bravo, read, write);
  const restored = () => serialized;
  assert.deepEqual(readRecentFiles(root, restored).map(file => file.path), [alpha, bravo]);
  assert.deepEqual(readRecentFiles({ ...root, machine: "remote-b" }, restored).map(file => file.path), [bravo]);
  assert.deepEqual(readRecentFiles({ ...root, folder: "/fixture-other" }, restored), []);
  assert.deepEqual(readRecentFiles({ ...root, machine: null }, restored), []);
});

test("keeps the newly opened file when long paths fill the history budget", () => {
  let saved;
  const read = () => saved;
  const write = (_key, value) => { saved = value; };
  const root = { folder: "/fixture", machine: "remote" };
  const directory = root.folder + "/" + Array(15).fill("x".repeat(250)).join("/");
  for (let index = 0; index <= 64; index++) {
    recordRecentFile(root, directory + "/proof-" + index, read, write);
  }
  const latest = readRecentFiles(root, read);
  assert.equal(latest[0].name, "proof-64");
  assert.ok(latest.length < 64);
});

test("keeps differently cased paths distinct for case-sensitive Windows folders", () => {
  let saved;
  const read = () => saved;
  const write = (_key, value) => { saved = value; };
  const upper = { folder: "C:/fixture/Alpha", machine: null };
  const lower = { folder: "C:/fixture/alpha", machine: null };
  recordRecentFile(upper, upper.folder + "/Proof.txt", read, write);
  recordRecentFile(upper, upper.folder + "/proof.txt", read, write);
  assert.deepEqual(readRecentFiles(upper, read).map(file => file.name), ["proof.txt", "Proof.txt"]);
  assert.deepEqual(readRecentFiles(lower, read), []);
});

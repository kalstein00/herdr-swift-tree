import { folderPrefix } from "./tree-folders.js";

const storageKey = "swifttree-recent-files";
const maximumFiles = 64;
const maximumSnapshot = 240000;

function windowsRoot(root) {
  return !root.machine && !root.folder.startsWith("/");
}

function rootPrefix(root, windows) {
  const folder = windows ? root.folder.replaceAll("/", "\\") : root.folder;
  return folderPrefix(folder, windows ? "\\" : "/");
}

function rootKey(root, prefix) {
  return JSON.stringify([root.machine ?? null, prefix]);
}

function snapshot(read) {
  try {
    const saved = JSON.parse(read?.(storageKey) ?? "[]");
    return Array.isArray(saved) ? saved.filter(row => Array.isArray(row) && Array.isArray(row[1])) : [];
  } catch {
    return [];
  }
}

function relativeParts(relative) {
  if (typeof relative !== "string") return null;
  const parts = relative.split("/");
  return parts.every(part => part && part !== "." && part !== ".." && !part.includes("\0")) ? parts : null;
}

export function readRecentFiles(root, read) {
  if (!root?.folder) return [];
  const windows = windowsRoot(root);
  const separator = windows ? "\\" : "/";
  const prefix = rootPrefix(root, windows);
  const paths = snapshot(read).find(([key]) => key === rootKey(root, prefix))?.[1] ?? [];
  return paths.slice(0, maximumFiles).flatMap(relative => {
    const parts = relativeParts(relative);
    if (!parts || (windows && parts.some(part => /[\\:]/.test(part)))) return [];
    return [{ path: prefix + parts.join(separator), name: parts.at(-1), folder: parts.slice(0, -1).join("/") }];
  });
}

export function recordRecentFile(root, path, read, write) {
  if (!root?.folder) return;
  const windows = windowsRoot(root);
  const prefix = rootPrefix(root, windows);
  const absolute = windows ? path.replaceAll("/", "\\") : path;
  if (!absolute.startsWith(prefix)) return;
  const relative = windows ? absolute.slice(prefix.length).replaceAll("\\", "/") : absolute.slice(prefix.length);
  if (!relativeParts(relative)) return;
  const key = rootKey(root, prefix);
  const previous = snapshot(read);
  const files = previous.find(([id]) => id === key)?.[1] ?? [];
  const updated = [relative, ...files.filter(file => typeof file === "string" && file !== relative)].slice(0, maximumFiles);
  const entries = [[key, updated], ...previous.filter(([id]) => id !== key)];
  let encoded = JSON.stringify(entries);
  while (encoded.length > maximumSnapshot && entries.length > 1) {
    entries.pop();
    encoded = JSON.stringify(entries);
  }
  while (encoded.length > maximumSnapshot && updated.length > 1) {
    updated.pop();
    encoded = JSON.stringify(entries);
  }
  if (encoded.length > maximumSnapshot) return;
  try {
    write(storageKey, encoded);
  } catch {
    // The open preview stays available if the profile cannot save history.
  }
}

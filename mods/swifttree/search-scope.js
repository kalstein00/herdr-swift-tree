export function insideGitMetadata(folder, windows) {
  const names = windows ? folder.toLowerCase().split(/[\\/]/) : folder.split("/");
  return names.includes(".git");
}

const timestampPattern = "[0-9]".repeat(13);
const randomPattern = "[a-zA-Z0-9]".repeat(10);

export function searchScratchName(purpose) {
  const random = Math.random().toString(36).slice(2).padEnd(10, "0").slice(0, 10);
  return `.herdr-swifttree-${purpose}-${Date.now()}-${random}`;
}

export function ripgrepScope(windows, includeHidden = true) {
  const glob = windows ? "--iglob" : "--glob";
  const args = ["--no-config", "--no-require-git", "--follow", glob, "!.git", glob, "!**/.git/**",
    // The reserved spools can also be reached through aliases to the scratch parent.
    glob, `!.herdr-swifttree-content-${randomPattern}/`,
    glob, `!.herdr-swifttree-content-${timestampPattern}-${randomPattern}/`,
    glob, `!.herdr-swifttree-list-${timestampPattern}-${randomPattern}/`];
  if (includeHidden) args.push("--hidden");
  return args;
}

export function hasOnlyRipgrepLoops(stderr) {
  const lines = stderr?.trim().split(/\r?\n/) ?? [];
  return lines.length > 0 && lines.every(line => line.startsWith("rg: File system loop found: "));
}

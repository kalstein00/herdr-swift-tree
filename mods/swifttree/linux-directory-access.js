import { createLinuxFileListingAccess } from "./file-search.js";

export function createLinuxDirectoryAccess(exec, hc) {
  const access = createLinuxFileListingAccess(exec);
  let closed = false;
  return {
    ...access,
    exec,
    watch: exec,
    async machines() {
      if (closed) return null;
      const result = await hc(["machine", "ls", "--json"]);
      return result.code === 0 && !closed ? JSON.parse(result.stdout) : null;
    },
    search() {
      let cancelled = false;
      return {
        async exec(...args) {
          if (cancelled || closed) throw new Error("Search cancelled");
          const result = await exec(...args);
          if (cancelled || closed) throw new Error("Search cancelled");
          return result;
        },
        cancel() {
          cancelled = true;
        },
      };
    },
    close() {
      closed = true;
    },
  };
}

import { View, div, svg } from "gpui-kit";
import { Button, Editor, EditorState, h_flex, Input, InputState, Scrollbar, v_flex, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { appHome, checking, exec, focused, layout, nextCommand, openOverlay, pickFolder, props, run, setShared, shared, spaces, terminals, theme } from "herdr";
import { ContentSearchView } from "./content-search-view.js";
import { createDirectoryAccess } from "./directory-access.js";
import { FileSearchView, contentSearchRequest, filenameReturnTarget, filesVisible, revealFiles, searchSelectionKey } from "./file-search-view.js";
import { readLinuxDirectory } from "./linux-directory.js";
import { createLinuxPreview } from "./linux-preview.js";
import { recordRecentFile } from "./recent-files.js";
import { readLinuxMachineState, readLinuxWatch, reconcileLinuxWatch } from "./linux-watch.js";
import { flushSshFilenameDiagnostics, recordSshDiagnostic } from "./ssh-diagnostics.js";
import { SshDiagnosticsView } from "./ssh-diagnostics-view.js";
import { ancestorDirectoryIds, isOpenTreeFolder, makeEntry, openedTreeFolders, releaseEntry, retainEntry, setFolderListing, setFolderOpen } from "./tree-folders.js";
import { treeRows } from "./tree-rows.js";
import { readWindowsDirectory } from "./windows-directory.js";
import { createWindowsPreview, warmWindowsPreview } from "./windows-preview.js";
import { affectedWindowsFolders } from "./windows-watch.js";
import { connectWindowsWatcher, readWindowsWatch } from "./windows-watch-connection.js";

const messages = {
  loading: "Loading folder…",
  waiting: "Available after reconnecting",
  denied: "Access denied",
  missing: "Folder no longer exists",
  failed: "Could not read folder",
  empty: "Empty folder",
  cycle: "Circular link",
};

const rowHeight = 28;
const previewDividerHeight = 7;
const previewMinimumHeight = 96;
const treeMinimumHeight = 96; // Three rows and list padding.
const searchMinimumHeight = 204; // Search controls, scope, and a file and match row.
const previewRatioKey = "swifttree-preview-ratio";
const linuxClient = globalThis.process?.platform === "linux";

function savedPreviewRatio() {
  const ratio = shared(previewRatioKey);
  return typeof ratio === "number" && ratio > 0 && ratio < 1 ? ratio : 0.5;
}

function limitPreviewHeight(height, available, listMinimumHeight) {
  const scale = Math.min(1, available / (listMinimumHeight + previewMinimumHeight));
  return Math.max(previewMinimumHeight * scale, Math.min(height, available - listMinimumHeight * scale));
}

function previewCloseButton(id, colors, onClick) {
  return Button.new(id).size(24).flex_none().justify_center().items_center().rounded(5)
    .text_size(16).text_color(colors.muted).hover(style => style.bg(colors.hover))
    .on_click(onClick).child("×");
}

function activeSpace() {
  return spaces().find(space => space.active);
}

function hasVisibleAgent(node) {
  if (!node || node.hidden) return false;
  if (node.type === "block") return node.content?.agent != null;
  if (node.type === "stack") {
    const visible = node.children.filter(child => !child.hidden);
    return hasVisibleAgent(visible.find(child => child.id === node.active) ?? visible[0]);
  }
  return node.children?.some(hasVisibleAgent) ?? false;
}

function terminalLocation() {
  const focus = focused();
  if (!focus) return null;
  // With a visible Agent block, Herdr publishes that agent's cwd for the model pane.
  const agent = focus.pane !== null && hasVisibleAgent(layout()) ? focus.agent : null;
  const replacement = agent ? null : focus.shown;
  const address = agent ?? replacement ?? focus.terminal;
  if (!address) return null;
  let folder = focus.cwd;
  if (replacement) {
    // The focus snapshot's cwd belongs to the pane's own terminal.
    const shown = terminals().find(terminal => terminal.address === address);
    folder = shown?.foreground?.cwd || shown?.cwd;
  }
  if (!folder) return null;
  const separator = address.indexOf("/");
  return {
    folder,
    machine: separator < 0 ? null : address.slice(0, separator),
  };
}

function choiceKey(space) {
  return space ? JSON.stringify(["swifttree-root", space.machine ?? null, space.id]) : null;
}

function resolveRoot(space, chosenFolder) {
  const terminal = terminalLocation();
  const folder = terminal?.folder || space?.folder || chosenFolder;
  const machine = terminal ? terminal.machine : space?.machine ?? null;
  return { terminal, folder, machine, key: folder ? JSON.stringify([choiceKey(space), machine, folder]) : null };
}

function readDirectory(machine, folder, reason, access, ancestors) {
  return machine || linuxClient
    ? readLinuxDirectory(exec, appHome(), folder, machine, access, ancestors, linuxClient)
    : readWindowsDirectory(exec, appHome(), folder, reason, access, ancestors);
}

export default class SwiftTree extends View {
  init(viewProps, cx) {
    const config = props() ?? viewProps;
    if (config?.overlay && config.role === "ssh-diagnostics") {
      this.sshDiagnostics = new SshDiagnosticsView(config.overlay);
      return;
    }
    if (config?.overlay && !checking()) {
      this.fileSearch = new FileSearchView(config.overlay, () => {
        const space = activeSpace();
        const storageKey = choiceKey(space);
        const root = resolveRoot(space, storageKey && localStorage.getItem(storageKey));
        return root.key ? root : null;
      }, cx);
      return;
    }
    this.previewWarmup = config?.role === "preview-warmup";
    if (this.previewWarmup) {
      if (!checking()) {
        this.directoryAccess = createDirectoryAccess(cx, "warmup");
        if (!linuxClient) cx.spawn(warmWindowsPreview);
        this.listenForCommands(cx);
      }
      return;
    }
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.matchPreviewScroll = VirtualListScrollHandle.new();
    this.scope = null;
    this.windowsWatches = new Map();
    this.rootKey = null;
    this.root = null;
    this.selected = null;
    this.scrollEntry = null;
    this.recoveryAnchors = null;
    this.preview = null;
    this.lastPreview = null;
    this.previewRequest = null;
    this.previewEditor = null;
    this.previewSplitHeight = 0;
    this.previewDrag = null;
    this.contentSearchBySpace = new Map();
    if (!checking()) {
      this.directoryAccess = createDirectoryAccess(cx, "panel");
      this.previewAccess = linuxClient ? createLinuxPreview(exec, appHome()) : createWindowsPreview(cx);
      this.pathInput = InputState.new({ placeholder: "/path/to/folder" });
      this.pathInput.on("submit", (_event, cx) => this.submitRemotePath(this.scope, cx));
      this.listenForCommands(cx);
    }
  }

  listenForCommands(cx) {
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") {
          if (this.showingContentSearch && this.contentSearch) this.contentSearch.input.focus();
          else this.focus?.focus();
        }
        if (command === "search-content" && revealFiles()) setShared(contentSearchRequest, true);
        if (command === "search-filenames" && this.previewWarmup !== filesVisible()) {
          const returnTarget = this.showingContentSearch ? this.contentSearch?.focusTarget() : null;
          setShared(filenameReturnTarget, returnTarget ? { target: returnTarget, identity: this.contentSearchIdentity } : null);
          run("mod.open", { name: "swifttree" });
        }
      }
    });
  }

  showContentSearch(cx, target = "input") {
    const search = this.contentSearch;
    if (!search) return;
    this.showingContentSearch = true;
    cx.notify();
    cx.timer.after(0, () => {
      if (search !== this.contentSearch || !this.showingContentSearch) return;
      if (target === "results") search.listFocus.focus();
      else search.input.focus();
    });
  }

  close() {
    this.fileSearch?.close();
    this.fileSearch?.restoreFocus();
    this.directoryAccess?.close();
    this.previewAccess?.close?.();
  }

  syncRoot(cx) {
    if (checking()) return;
    const space = activeSpace();
    const spaceId = space?.id;
    if (spaceId !== this.contentSpaceId) {
      this.contentSpaceId = spaceId;
      this.contentSearchIdentity = Math.random().toString(36);
      this.contentSearch = this.contentSearchBySpace.get(spaceId);
      if (spaceId && !this.contentSearch) {
        cx.timer.after(0, cx => {
          if (this.contentSpaceId !== spaceId || this.contentSearch) return;
          this.contentSearch = new ContentSearchView(cx, spaceId,
            () => this.contentSpaceId === spaceId && this.root
              ? { folder: this.root.path, machine: this.root.machine, key: this.rootKey } : null,
            (file, match, searchRoot, cx) => {
              if (this.contentSpaceId === spaceId) this.openFile(file, cx, match, searchRoot);
            }, previous => {
              if (previous && this.contentSpaceId === spaceId && this.preview?.searchRoot === previous) {
                this.clearPreview();
              }
            }, this.directoryAccess);
          this.contentSearchBySpace.set(spaceId, this.contentSearch);
          cx.notify();
        });
      }
      if (!spaceId) this.showingContentSearch = false;
    }
    const storageKey = choiceKey(space);
    if (storageKey !== (this.scope?.storageKey ?? null)) {
      this.scope = storageKey ? {
        storageKey,
        machine: space.machine ?? null,
        folder: localStorage.getItem(storageKey),
        initialListing: null,
        formOpen: false,
        busy: false,
        error: "",
      } : null;
    }

    const { terminal, folder, machine, key } = resolveRoot(space, this.scope?.folder);
    if (this.rootKey === key) return;

    this.stopWindowsWatches();
    this.clearPreview();
    this.rootKey = key;
    this.root = null;
    this.selected = null;
    this.scrollEntry = null;
    this.recoveryAnchors = null;
    if (!folder) return;

    const pathSeparator = machine || linuxClient ? /\// : /[\\/]/;
    const name = folder.split(pathSeparator).filter(Boolean).at(-1) || folder;
    this.root = makeEntry(folder, name, true);
    this.root.machine = machine;
    if (machine) {
      this.root.remote = { offline: false, revision: 0, probe: null, folded: new Set() };
      this.startLinuxWatch(this.root, cx);
    } else if (!linuxClient) {
      this.syncWindowsWatches(this.root, cx);
    }
    const initialListing = !terminal && folder === this.scope?.folder ? this.scope.initialListing : null;
    if (this.scope) this.scope.initialListing = null;
    if (initialListing) {
      setFolderListing(this.root, initialListing, machine || linuxClient ? "/" : "\\");
    }
    if (!initialListing || !machine) {
      this.loadFolder(this.root, cx, "open");
    }
  }

  loadFolder(folder, cx, reason = "open", watchFingerprint) {
    const root = this.root;
    const remote = root.remote;
    if (remote?.offline && reason === "open") {
      folder.listing ??= { status: "waiting" };
      return Promise.resolve(null);
    }
    const revision = remote?.revision;
    const pending = folder.request;
    if (remote && reason !== "open" && pending) {
      // Let the current listing publish before rechecking the watch sample.
      return pending.done.then(() => {
        if (this.root !== root || revision !== remote.revision || !isOpenTreeFolder(folder, root)) return null;
        return this.loadFolder(folder, cx, reason, watchFingerprint);
      });
    }
    const ancestors = ancestorDirectoryIds(folder);
    const listing = folder.listing;
    // A link target can change independently of the listed folder's metadata.
    if (reason === "watch-start" && watchFingerprint && listing?.hasSymbolicLinks === false
      && listing.fingerprint === watchFingerprint && (listing.ancestors ?? "") === ancestors) {
      return Promise.resolve(true);
    }
    const request = {};
    const watch = this.windowsWatches.get(folder);
    if (watch?.readRetry) {
      watch.readRetry.cancel();
      watch.readRetry = null;
    }
    folder.request = request;
    folder.listing ??= { status: "loading" };
    const current = () => this.root === root && folder.request === request && isOpenTreeFolder(folder, root);
    request.done = new Promise(resolve => {
      cx.spawn(async cx => {
        const result = await readDirectory(root.machine, folder.path, reason, this.directoryAccess, ancestors);
        if (current() && remote && result.status === "failed") {
          await this.checkRemoteConnection(root, cx, reason === "recovery");
        }
        if (!current()) {
          if (folder.request === request) folder.request = null;
          resolve(null);
          return;
        }
        folder.request = null;
        if (revision !== remote?.revision) {
          resolve(false);
          return;
        }
        if (ancestorDirectoryIds(folder) !== ancestors) {
          this.loadFolder(folder, cx, reason).then(resolve);
          return;
        }
        if (root.machine && reason !== "open" && result.status === "failed") {
          resolve(false);
          return;
        }
        if (folder.link && !root.machine && !linuxClient && reason !== "open" && this.retryWindowsLinkRead(root, folder, result, cx)) {
          resolve(false);
          return;
        }
        if (reason === "recovery" && remote) this.rememberRecoveryAnchor(root);
        const previous = folder.listing;
        setFolderListing(folder, result.fingerprint ? { ...result, ancestors } : result, root.machine || linuxClient ? "/" : "\\");
        if (!root.machine && !linuxClient && this.windowsWatchScopeChanged(folder, previous)) this.syncWindowsWatches(root, cx);
        resolve(true);
        cx.notify();
      });
    });
    return request.done;
  }

  stopWindowsWatches() {
    for (const [folder, watch] of this.windowsWatches) this.retireWindowsWatch(folder, watch);
  }

  retireWindowsWatch(folder, watch) {
    this.windowsWatches.delete(folder);
    this.closeWatchSocket(watch);
    watch.retry?.cancel();
    watch.readRetry?.cancel();
  }

  windowsWatchScopeChanged(folder, previous) {
    if (folder.link && !this.windowsWatches.has(folder)) return true;
    if (!previous?.expanded?.size) return false;
    return previous.identity !== folder.listing?.identity || previous.expanded.size !== folder.listing?.expanded?.size;
  }

  syncWindowsWatches(root, cx) {
    const targets = new Map([[root, null]]);
    for (const folder of openedTreeFolders(root)) {
      if (folder.link) targets.set(folder, ancestorDirectoryIds(folder));
    }
    for (const [folder, watch] of this.windowsWatches) {
      if (!targets.has(folder) || targets.get(folder) !== watch.ancestors) this.retireWindowsWatch(folder, watch);
    }
    for (const [folder, ancestors] of targets) {
      if (this.windowsWatches.has(folder)) continue;
      const watch = { folder, ancestors, unavailable: false, readUnavailable: false };
      this.windowsWatches.set(folder, watch);
      this.startWindowsWatch(root, watch, cx);
    }
    this.updateWindowsWatchUnavailable(root, cx);
  }

  updateWindowsWatchUnavailable(root, cx) {
    const unavailable = [...this.windowsWatches.values()].some(watch => watch.unavailable || watch.readUnavailable);
    this.setWatchUnavailable(root, unavailable, cx);
  }

  retryWindowsLinkRead(root, folder, result, cx) {
    const watch = this.windowsWatches.get(folder);
    if (!watch) return false;
    const retry = result.status === "failed" || result.status === "denied";
    if (retry) {
      watch.readRetry = cx.timer.after(250, cx => {
        watch.readRetry = null;
        if (this.root === root && this.windowsWatches.get(folder) === watch) this.loadFolder(folder, cx, "recovery");
      });
    }
    if (watch.readUnavailable !== retry) {
      watch.readUnavailable = retry;
      this.updateWindowsWatchUnavailable(root, cx);
    }
    return retry && folder.listing?.status === "ready";
  }

  closeWatchSocket(watch) {
    const socket = watch?.socket;
    if (!socket) return;
    watch.socket = null;
    socket.close();
  }

  reloadWindowsFolders(scope, paths, cx) {
    const { reason, folders } = affectedWindowsFolders(scope, paths);
    for (const folder of folders) this.loadFolder(folder, cx, reason);
  }

  startWindowsWatch(root, watch, cx) {
    const { folder } = watch;
    const current = () => this.windowsWatches.get(folder) === watch && this.root === root;
    watch.retry = null;
    cx.spawn(async cx => {
      try {
        watch.socket = await connectWindowsWatcher(folder.path, current, cx, watch.ancestors);
        if (!current() || !watch.socket) return;
        for (const opened of openedTreeFolders(folder)) {
          this.loadFolder(opened, cx, watch.unavailable ? "recovery" : "watch-start");
        }
        watch.unavailable = false;
        this.updateWindowsWatchUnavailable(root, cx);
        await readWindowsWatch(watch.socket, paths => {
          if (current()) this.reloadWindowsFolders(folder, paths, cx);
        });
      } catch {
        // A broken connection always takes the same recovery path.
      } finally {
        this.closeWatchSocket(watch);
      }
      if (!current()) return;
      watch.unavailable = true;
      this.updateWindowsWatchUnavailable(root, cx);
      watch.retry = cx.timer.after(1500, cx => {
        if (current()) this.startWindowsWatch(root, watch, cx);
      });
    });
  }

  startLinuxWatch(root, cx) {
    const current = () => this.root === root;
    const remote = root.remote;
    cx.spawn(async cx => {
      const previous = new Map();
      let revision = remote.revision;
      while (current()) {
        try {
          if (revision !== remote.revision) {
            previous.clear();
            revision = remote.revision;
          }
          const result = await readLinuxWatch(this.directoryAccess.watch, root.machine, openedTreeFolders(root), previous, current);
          if (!current() || !result) return;
          if (revision !== remote.revision) continue;
          const { fingerprints, longPoll } = result;
          const failed = await reconcileLinuxWatch(fingerprints, previous, (folder, registered, fingerprint) => {
            if (!current() || revision !== remote.revision || !isOpenTreeFolder(folder, root)) return null;
            const reason = remote.offline || root.watchUnavailable ? "recovery" : registered ? "change" : "watch-start";
            return this.loadFolder(folder, cx, reason, fingerprint);
          });
          if (!current()) return;
          if (revision !== remote.revision) continue;
          const open = new Set(openedTreeFolders(root));
          for (const folder of previous.keys()) {
            if (!open.has(folder)) previous.delete(folder);
          }
          if (remote.offline && !failed && [...open].every(folder => previous.has(folder))) {
            this.finishRemoteRecovery(root, cx);
          }
          this.setWatchUnavailable(root, failed, cx);
          if (failed || !longPoll) await new Promise(resolve => cx.timer.after(failed ? 250 : 100, resolve));
        } catch (error) {
          if (!current()) return;
          if (error?.code === "invalid-sample") recordSshDiagnostic("watch_sample", "invalid-sample");
          previous.clear();
          const state = await this.checkRemoteConnection(root, cx);
          if (!current()) return;
          this.setWatchUnavailable(root, true, cx);
          if (remote.offline && state === "connected") await this.recoverWithoutRemoteWatch(root, cx);
          await new Promise(resolve => cx.timer.after(1500, resolve));
        }
      }
    });
  }

  async checkRemoteConnection(root, cx, recovering = false) {
    const remote = root.remote;
    const revision = remote.revision;
    remote.probe ??= readLinuxMachineState(this.directoryAccess.machines, root.machine).finally(() => { remote.probe = null; });
    const state = await remote.probe;
    if (state !== "offline" || this.root !== root || remote.revision !== revision) return state;
    if (remote.offline && !recovering) return state;
    remote.revision++;
    if (remote.offline) return state;
    remote.offline = true;
    recordSshDiagnostic("watch_state", "offline");
    for (const folder of openedTreeFolders(root)) {
      if (!folder.listing || folder.listing.status === "loading" || folder.listing.status === "failed") {
        folder.listing = { status: "waiting" };
      }
    }
    if (this.previewRequest?.machine === root.machine) {
      this.preview = this.lastPreview ?? { name: this.previewRequest.name, status: messages.waiting };
      this.previewRequest = null;
    }
    cx.notify();
    return state;
  }

  async recoverWithoutRemoteWatch(root, cx) {
    const revision = root.remote.revision;
    const current = () => this.root === root && revision === root.remote.revision;
    const refreshed = new Set();
    for (const folder of openedTreeFolders(root)) {
      if (!current()) return;
      if (!isOpenTreeFolder(folder, root)) continue;
      const applied = await this.loadFolder(folder, cx, "recovery");
      if (applied === false) return;
      if (applied === true) refreshed.add(folder);
    }
    if (current() && openedTreeFolders(root).every(folder => refreshed.has(folder))) {
      this.finishRemoteRecovery(root, cx);
    }
  }

  finishRemoteRecovery(root, cx) {
    root.remote.offline = false;
    recordSshDiagnostic("watch_state", "connected");
    const folded = [...root.remote.folded];
    root.remote.folded.clear();
    for (const folder of folded) {
      folder.listing = null;
      this.releaseTreeEntry(folder);
    }
    cx.notify();
  }

  rememberRecoveryAnchor(root) {
    if (this.recoveryAnchors || this.scrollEntry) return;
    const rows = treeRows(root);
    const offset = this.scroll.offset().y;
    const height = this.scroll.viewport_size().height;
    if (!height) return;
    const first = Math.floor(offset / rowHeight);
    const last = Math.min(rows.length - 1, Math.ceil((offset + height) / rowHeight) - 1);
    const center = Math.min(last, Math.floor((offset + height / 2) / rowHeight));
    const selected = rows.indexOf(this.selected);
    const entries = new Map();
    if (selected >= first && selected <= last) entries.set(this.selected, selected);
    const indices = [];
    for (let index = first; index <= last; index++) indices.push(index);
    indices.sort((a, b) => Math.abs(a - center) - Math.abs(b - center));
    for (const index of indices) {
      const entry = rows.rowAt(index)?.entry;
      if (entry) entries.set(retainEntry(entry), index);
    }
    this.recoveryAnchors = { entries, center };
  }

  setWatchUnavailable(root, unavailable, cx) {
    if (Boolean(root.watchUnavailable) === unavailable) return;
    root.watchUnavailable = unavailable;
    if (root.machine) recordSshDiagnostic("watch_state", unavailable ? "unavailable" : "recovered");
    cx.notify();
  }

  canChoose(scope) {
    if (!scope || this.scope !== scope || scope.folder) return false;
    const space = activeSpace();
    return choiceKey(space) === scope.storageKey && !space.folder && !terminalLocation();
  }

  openFolder(scope, cx) {
    if (!this.canChoose(scope) || scope.busy) return;
    if (!scope.machine) {
      this.chooseFolder(scope, null, cx);
      return;
    }
    scope.formOpen = true;
    scope.error = "";
    this.pathInput.set_value("");
    this.pathInput.focus();
    cx.notify();
  }

  submitRemotePath(scope, cx) {
    if (!this.canChoose(scope) || !scope.formOpen || scope.busy) return;
    const path = this.pathInput.value();
    if (!path.startsWith("/")) {
      scope.error = "Enter an absolute Linux folder path.";
      cx.notify();
      return;
    }
    this.chooseFolder(scope, path, cx);
  }

  chooseFolder(scope, remotePath, cx) {
    scope.busy = true;
    scope.error = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        const folder = remotePath ?? await pickFolder({ prompt: "Open folder" });
        if (!folder || !this.canChoose(scope)) return;

        const listing = await readDirectory(scope.machine, folder, "validate", this.directoryAccess);
        if (!this.canChoose(scope)) return;
        if (listing.status !== "ready") {
          scope.error = messages[listing.status];
          return;
        }

        try {
          localStorage.setItem(scope.storageKey, folder);
          await localStorage.flush();
        } catch {
          if (localStorage.getItem(scope.storageKey) === folder) localStorage.removeItem(scope.storageKey);
          scope.error = "Could not save folder";
          return;
        }
        scope.folder = folder;
        scope.initialListing = listing;
      } catch {
        scope.error = "Could not open folder";
      } finally {
        scope.busy = false;
        if (this.scope === scope) cx.notify();
      }
    });
  }

  toggle(folder, cx) {
    const remote = this.root.remote;
    setFolderOpen(folder, !folder.open, remote?.offline);
    if (remote?.offline) {
      if (folder.open) remote.folded.delete(folder);
      else if (folder.listing) remote.folded.add(folder);
    }
    if (folder.open) this.loadFolder(folder, cx);
    else if (!this.root.machine && !linuxClient) this.syncWindowsWatches(this.root, cx);
  }

  selectEntry(entry) {
    if (entry === this.selected) return;
    const previous = this.selected;
    this.selected = retainEntry(entry);
    this.releaseTreeEntry(previous);
    this.scrollEntry = null;
  }

  releaseTreeEntry(entry) {
    if (entry === this.selected || this.recoveryAnchors?.entries.has(entry) || this.root.remote?.folded.has(entry)) return;
    releaseEntry(entry);
  }

  openFile(entry, cx, match = null, searchRoot = null) {
    if (!this.preview && !match) this.scrollEntry = entry;
    const root = this.root;
    const machine = searchRoot ? searchRoot.machine : root.machine;
    if (!searchRoot && root.remote?.offline) {
      this.preview ??= { name: entry.name, status: messages.waiting };
      return;
    }
    this.previewAccess?.hide?.();
    const request = { name: entry.name, path: entry.path, machine, searchRoot, paged: !match,
      resourceRoot: searchRoot?.folder ?? root.path, status: "Loading preview…" };
    this.preview = request;
    this.previewRequest = request;
    this.previewEditor ??= EditorState.new({ readonly: true, line_numbers: false, folding: false, soft_wrap: true });
    cx.spawn(async cx => {
      const current = () => this.root === root && this.previewRequest === request;
      const result = request.paged
        ? await this.previewAccess.readPage(entry.path, machine, 0, null, current)
        : await this.previewAccess.read(entry.path, machine);
      const content = result?.text;
      if (current() && !searchRoot && root.remote && content == null) await this.checkRemoteConnection(root, cx);
      if (!current()) return;
      if (content == null || content.includes("\0")) {
        request.status = "Preview unavailable";
      } else {
        if (content === "") {
          request.status = "Empty file";
          this.lastPreview = request;
        } else {
          request.partial = result.partial;
          request.version = result.version;
          request.prefixHash = result.prefixHash;
          request.nextOffset = result.nextOffset;
          if (match) {
            let lines = content.split("\n");
            let startLine = 1;
            let expected = match.text;
            let displayedMatch = match;
            if (lines[match.line - 1]?.replace(/\r$/, "") !== match.text && result.partial) {
              let column = Math.max(0, match.start - 512);
              if (/[\uDC00-\uDFFF]/.test(match.text[column] ?? "")) column--;
              const context = await this.previewAccess.readMatch(
                { path: entry.path, line: match.line, column, version: result.version, machine }, current);
              if (!current()) return;
              if (context) {
                lines = context.lines;
                startLine = context.startLine;
                request.matchContext = true;
                expected = match.text.slice(column, column + context.columns)
                  .replace(/[\uD800-\uDBFF]$/, "").replace(/\r$/, "");
                displayedMatch = { ...match, start: match.start - column, end: match.end - column };
              }
            }
            const index = match.line - startLine;
            if (lines[index]?.replace(/\r$/, "") === expected) {
              request.match = displayedMatch;
              request.lines = lines;
              request.startLine = startLine;
              this.matchPreviewScroll.scroll_to_item(index, "center");
              request.status = null;
            } else {
              request.status = "Could not preview the match";
            }
          } else {
            this.previewEditor.set_value(content);
            this.previewEditor.set_selected_range({ start: 0, end: 0 });
            request.status = null;
          }
        }
      }
      if (request.status === null) this.lastPreview = request;
      if (request.status === null || request.status === "Empty file") {
        recordRecentFile({ machine, folder: request.resourceRoot }, entry.path, shared, setShared);
      }
      this.previewRequest = null;
      if (request.expandWhenReady && request.status === null) this.openExpandedPreview(request, cx);
      cx.notify();
    });
  }

  loadNextPreviewPage(preview, cx) {
    if (this.preview !== preview || preview.nextOffset == null || preview.pageLoading) return;
    const offset = preview.nextOffset;
    preview.pageLoading = true;
    const current = () => this.preview === preview;
    cx.spawn(async cx => {
      const page = await this.previewAccess.readPage(preview.path, preview.machine, offset, preview.version, current);
      preview.pageLoading = false;
      if (!current()) return;
      if (!page) {
        preview.nextOffset = null;
        preview.pageError = true;
      } else {
        const editor = this.previewEditor;
        const selection = editor.selected_range();
        const end = editor.value().length;
        editor.set_selected_range({ start: end, end });
        editor.replace(page.text);
        // The native editor reveals the selection when it changes. Keep a
        // collapsed caret at the previous boundary so the viewport stays there.
        editor.set_selected_range(selection.start === selection.end ? { start: end, end } : selection);
        preview.nextOffset = page.nextOffset;
        preview.partial = page.partial;
      }
      cx.notify();
    });
  }

  clearPreview() {
    this.finishPreviewResize();
    this.previewAccess?.hide?.();
    this.previewRequest = null;
    this.preview = null;
    this.lastPreview = null;
  }

  closePreview(cx) {
    this.clearPreview();
    this.focus.focus();
    cx.notify();
  }

  openExpandedPreview(preview, cx) {
    if (this.preview !== preview || preview.status !== null) return;
    const attempt = {};
    preview.expansionAttempt = attempt;
    const current = () => this.preview === preview && preview.expansionAttempt === attempt;
    preview.expansionError = false;
    cx.notify();
    cx.spawn(async cx => {
      if (await this.previewAccess.open(preview, current) || !current()) return;
      preview.expansionError = true;
      cx.notify();
    });
  }

  currentEntry(root, row) {
    const entry = row?.entry;
    if (entry && this.root === root && entry.parent.listing === row.listing && isOpenTreeFolder(entry.parent, root)) {
      return row.listing.retained.get(entry.index) ?? entry;
    }
  }

  handleKey(key, root, rows, cx) {
    const index = rows.indexOf(this.selected);
    const entry = this.currentEntry(root, rows.rowAt(index));
    if (key === "up" || key === "down" || key === "home" || key === "end") {
      const step = key === "down" || key === "home" ? 1 : -1;
      const edge = step > 0 ? 0 : rows.length - 1;
      const start = index < 0 || key === "home" || key === "end" ? edge : index + step;
      for (let next = start; next >= 0 && next < rows.length; next += step) {
        const selected = this.currentEntry(root, rows.rowAt(next));
        if (selected) {
          this.selectEntry(selected);
          this.scrollEntry = selected;
          break;
        }
      }
    } else if ((key === "right" || key === "enter") && entry?.directory && !entry.open) {
      this.toggle(entry, cx);
    } else if (key === "enter" && entry && !entry.directory) {
      this.openFile(entry, cx);
    } else if (key === "left" && entry?.directory && entry.open) {
      this.toggle(entry, cx);
    } else if (key === "left" && entry?.parent && entry.parent !== this.root) {
      this.selectEntry(entry.parent);
    } else {
      return;
    }
    cx.stop_propagation();
    cx.notify();
  }

  renderRow(row, colors) {
    const entry = row.entry;
    const selected = entry != null && this.selected === entry;
    const glyph = entry?.directory ? (entry.open ? "▾" : "▸") : "";
    return h_flex()
      .h(rowHeight).w_full().pl(8 + row.depth * 18).pr(8).gap(6).items_center().rounded(5)
      .when(selected, element => element.bg(colors.selection))
      .when(entry != null, element => element.cursor_pointer().hover(style => style.bg(colors.hover)))
      .child(div().w(13).flex_none().text_color(colors.muted).child(glyph))
      .child(div().flex_1().min_w(0).truncate()
        .text_color(entry ? colors.foreground : colors.muted).child(entry?.name ?? messages[row.status]));
  }

  renderChooser(scope, colors) {
    const box = v_flex().p(14).gap(8);
    if (!scope) return box;
    const button = (id, label, action) => Button.new(id).h(30).px(10).rounded(6)
      .border_1().border_color(colors.border).text_color(colors.foreground)
      .disabled(scope.busy).hover(style => style.bg(colors.hover)).on_click(action).child(label);
    if (scope.formOpen) {
      box.child(div().text_color(colors.muted).truncate().child(`Folder path on ${scope.machine}`))
        .child(Input.new(this.pathInput).h(34).w_full().px(9).rounded(6)
          .border_1().border_color(colors.input).text_color(colors.foreground))
        .child(h_flex().gap(8)
          .child(button("choose-remote-folder", "Open", (_event, cx) => this.submitRemotePath(scope, cx)))
          .child(button("cancel-remote-folder", "Cancel", (_event, cx) => {
            if (scope.busy || this.scope !== scope) return;
            scope.formOpen = false;
            scope.error = "";
            this.focus.focus();
            cx.notify();
          })));
    } else {
      box.child(h_flex().child(button("open-folder", "Open folder", (_event, cx) => this.openFolder(scope, cx))));
    }
    if (scope.error || scope.busy) {
      box.child(div().text_color(colors.muted).child(scope.error || "Checking folder…"));
    }
    return box;
  }

  finishPreviewResize() {
    const ratio = this.previewDrag?.ratio;
    this.previewDrag = null;
    // Herdr drains profile-wide shared writes during normal shutdown.
    if (ratio != null) setShared(previewRatioKey, ratio);
  }

  renderPreviewSplit(list, colors) {
    const split = v_flex().id("swifttree-preview-split").flex_1().min_h(0).w_full()
      .on_size_change(({ height }, cx) => {
        this.previewSplitHeight = height;
        if (this.preview) cx.notify();
      })
      .child(list);
    if (!this.preview) return split;

    const listMinimumHeight = this.showingContentSearch ? searchMinimumHeight : treeMinimumHeight;
    const available = Math.max(0, this.previewSplitHeight - previewDividerHeight);
    const ratio = this.previewDrag?.ratio ?? savedPreviewRatio();
    const height = limitPreviewHeight(ratio * available, available, listMinimumHeight);
    const divider = h_flex().id("resize-file-preview").h(previewDividerHeight).flex_none()
      .w_full().items_center().justify_center().border_b(1).border_color(colors.border)
      .cursor_row_resize().hover(style => style.bg(colors.hover))
      .child(div().w(32).h(2).rounded(1).bg(colors.border))
      .on_mouse_down("left", (event, cx) => {
        if (!event.local_position) return;
        this.finishPreviewResize();
        this.previewDrag = { offset: event.local_position.y, ratio: null };
        cx.stop_propagation();
      });
    return split.child(divider).child(this.renderPreview(colors, height))
      .on_window_mouse_move((event, cx) => {
        const drag = this.previewDrag;
        if (!drag) return;
        if (event.pressed_button !== "left") {
          this.finishPreviewResize();
          return;
        }
        const available = Math.max(0, event.bounds.height - previewDividerHeight);
        if (!available) return;
        const preferred = available - event.local_position.y + drag.offset;
        const next = limitPreviewHeight(preferred, available, listMinimumHeight);
        const current = limitPreviewHeight((drag.ratio ?? ratio) * available, available, listMinimumHeight);
        if (Math.abs(next - current) < 0.5) return;
        drag.ratio = next / available;
        cx.notify();
      })
      .on_window_mouse_up("left", () => this.finishPreviewResize());
  }

  renderPreview(colors, height) {
    const preview = this.preview;
    const content = preview.status
      ? div().p(10).text_color(colors.muted).child(preview.status)
      : preview.match ? this.renderMatchSource(preview, colors)
        : v_flex().id("inline-preview-scroll").flex_1().min_h(0).w_full()
          .on_scroll_wheel((event, cx) => {
            if (event.delta.y < 0) this.loadNextPreviewPage(preview, cx);
          })
          .child(Editor.new(this.previewEditor).flex_1().min_h(0).w_full());
    return v_flex().flex_none().h(height).min_h(0).w_full().overflow_hidden()
      .child(h_flex().h(32).flex_none().px(10).gap(8).items_center().border_b(1).border_color(colors.border)
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(colors.foreground).child(preview.name))
        .child(div().flex_none().text_color(colors.muted).child("Read-only"))
        .when(preview.status === null && !linuxClient, header => header.child(
          Button.new("expand-preview").h(24).px(8).flex_none().items_center().rounded(5)
            .border_1().border_color(colors.border).text_color(colors.foreground).text_size(12)
            .hover(style => style.bg(colors.hover)).on_click((_event, cx) => this.openExpandedPreview(preview, cx)).child("Expand")))
        .child(previewCloseButton("close-preview", colors, (_event, cx) => this.closePreview(cx))))
      .when(preview.partial && preview.status === null, panel => panel.child(
        div().flex_none().px(10).py(3).text_color(colors.muted)
          .child(preview.pageError ? "Could not read more. Reopen the file to try again."
            : preview.matchContext ? "Around the matching line" : "Showing the start of the file")))
      .when(preview.expansionError, panel => panel.child(
        div().flex_none().px(10).py(3).text_color(colors.muted).child("Expanded preview unavailable")))
      .child(content);
  }

  renderMatchSource(preview, colors) {
    const { lines, match, startLine } = preview;
    const list = v_virtual_list("swifttree-match-source", lines.length, 23, index => String(index),
      range => lines.slice(range.start, range.end).map((source, index) => {
        const line = range.start + index + startLine;
        const text = source.replace(/\r$/, "");
        const row = h_flex().id("match-source-line-" + line).h(23).w_full().px(8).gap(8)
          .items_center().overflow_hidden().text_color(colors.foreground)
          .child(div().flex_none().text_color(colors.muted).child(String(line)));
        if (line !== match.line) return row.child(div().truncate().child(text));
        return row.bg(colors.selected).child(h_flex().flex_1().min_w(0).items_center().overflow_hidden()
          .child(div().flex_shrink_1().min_w(0).truncate().child(text.slice(0, match.start)))
          .child(div().flex_none().max_w_full().truncate().font_semibold().text_color(colors.accent).child(text.slice(match.start, match.end)))
          .child(div().flex_shrink_1().min_w(0).truncate().child(text.slice(match.end))));
      })).flex_1().min_h(0).track_scroll(this.matchPreviewScroll);
    return v_flex().relative().flex_1().min_h(0).child(list)
      .child(Scrollbar.vertical("swifttree-match-source").absolute().inset_0());
  }

  render(cx) {
    if (this.sshDiagnostics) return this.sshDiagnostics.render();
    if (this.fileSearch) return this.fileSearch.render(cx);
    if (!checking()) flushSshFilenameDiagnostics();
    if (this.previewWarmup) return div();
    this.syncRoot(cx);
    if (this.contentSearch && shared(contentSearchRequest) && !this.contentSearchPending) {
      this.contentSearchPending = true;
      cx.timer.after(0, cx => {
        this.contentSearchPending = false;
        const target = shared(contentSearchRequest);
        if (!target) return;
        setShared(contentSearchRequest, null);
        if (target === true) this.showContentSearch(cx);
        else if (target.identity === this.contentSearchIdentity) this.showContentSearch(cx, target.target);
      });
    }
    const selection = shared(searchSelectionKey);
    if (selection && !this.searchSelectionPending) {
      this.searchSelectionPending = true;
      cx.timer.after(0, cx => {
        this.searchSelectionPending = false;
        this.syncRoot(cx);
        const pending = shared(searchSelectionKey);
        if (!pending) return;
        setShared(searchSelectionKey, null);
        if (!this.root || pending.root !== this.rootKey) return;
        this.showingContentSearch = false;
        this.openFile(pending, cx);
        cx.notify();
      });
    }
    const colors = theme();
    const root = this.root;
    const rows = treeRows(root);
    // The native list consumes a position during layout. Resolve selection
    // against the same row projection that is passed to that layout.
    let scrollIndex = rows.indexOf(this.scrollEntry);
    this.scrollEntry = null;
    if (this.recoveryAnchors) {
      const { entries, center } = this.recoveryAnchors;
      this.recoveryAnchors = null;
      // Center the row at the same distance from the surviving viewport anchor.
      if (scrollIndex < 0) {
        for (const [entry, index] of entries) {
          const updated = rows.indexOf(entry);
          if (updated < 0) continue;
          if (updated !== index) scrollIndex = Math.max(0, Math.min(rows.length - 1, updated + center - index));
          break;
        }
      }
      for (const entry of entries.keys()) this.releaseTreeEntry(entry);
    }
    if (scrollIndex >= 0) this.scroll.scroll_to_item(scrollIndex, "center");
    const visibleRows = new Map();

    const list = v_virtual_list("swifttree-rows", rows.length, rowHeight,
      index => rows.rowAt(index).key,
      range => {
        visibleRows.clear();
        const elements = [];
        for (let index = range.start; index < range.end; index++) {
          const row = rows.rowAt(index);
          visibleRows.set(row.key, row);
          elements.push(this.renderRow(row, colors));
        }
        return elements;
      })
      .flex_1().min_h(0).w_full().track_scroll(this.scroll)
      .on_item_click((key, cx) => {
        const row = visibleRows.get(key);
        const entry = this.currentEntry(root, row);
        if (!entry) return;
        const previousClick = this.treeClick;
        this.treeClick = { root, entry };
        this.focus.focus();
        this.selectEntry(entry);
        if (entry.directory) {
          this.toggle(entry, cx);
        } else if (this.treeClickCount === 2 && previousClick?.root === root && previousClick.entry === entry
            && this.preview?.path === entry.path && !this.preview.searchRoot) {
          const preview = this.preview;
          if (this.previewRequest === preview) preview.expandWhenReady = true;
          else this.openExpandedPreview(preview, cx);
        } else {
          this.openFile(entry, cx);
        }
        cx.notify();
      });

    const browser = this.showingContentSearch && this.contentSearch ? this.contentSearch.render(colors, this.preview != null) : root
      ? v_flex().relative().flex_1().min_h(0).p(6)
        .on_mouse_down("left", event => {
          this.treeClickCount = event.click_count;
        })
        .child(list)
        .child(Scrollbar.vertical("swifttree-rows").absolute().inset_0())
      : this.renderChooser(this.scope, colors);

    return v_flex().id("swifttree").size_full().min_h(0).rounded(10)
      .overflow_hidden().bg(colors.background).border_1().border_color(colors.border).text_size(13)
      .track_focus(this.focus).on_key_down((event, cx) => {
        if (!this.showingContentSearch && root && this.root === root) this.handleKey(event.keystroke, root, treeRows(root), cx);
      })
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(colors.border)
        .child(div().font_semibold().text_color(colors.foreground).child("SwiftTree"))
        .when(this.contentSearch, header => header
          .child(Button.new("show-tree").px(6).h(26).rounded(4)
            .when(!this.showingContentSearch, button => button.bg(colors.selected))
            .text_color(colors.foreground).on_click((_event, cx) => {
              this.showingContentSearch = false;
              this.focus.focus();
              cx.notify();
            }).child("Tree"))
          .child(Button.new("show-content-search").px(6).h(26).rounded(4)
            .when(this.showingContentSearch, button => button.bg(colors.selected))
            .text_color(colors.foreground).on_click((_event, cx) => this.showContentSearch(cx))
            .child("Search")))
        .child(div().flex_1().min_w(0).truncate().text_right().text_color(colors.muted)
          .child(this.showingContentSearch ? "" : this.root?.name ?? ""))
        .child(Button.new("open-ssh-diagnostics").size(26).flex_none().rounded(4)
          .items_center().justify_center().tooltip("SSH Diagnostics").accessibility_label("SSH Diagnostics")
          .hover(button => button.bg(colors.hover)).on_click(() => openOverlay({
            mod: "swifttree", kind: "dialog", frame: "none", width: 480, props: { role: "ssh-diagnostics" },
          })).child(svg("mods/swifttree/debug.svg").size(16).text_color(colors.foreground))))
      .when(root?.remote?.offline || root?.watchUnavailable, panel => panel.child(div().px(14).py(5)
        .text_color(colors.muted).child(root.remote?.offline ? "Disconnected · Showing last known contents" : "Live updates unavailable")))
      .child(this.renderPreviewSplit(browser, colors));
  }
}

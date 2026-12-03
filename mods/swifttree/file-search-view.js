import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { appHome, closeOverlay, exec, layout, run, setShared, shared, theme } from "herdr";
import { createDirectoryAccess } from "./directory-access.js";
import { collectLinuxFiles, collectLocalLinuxFiles, collectWindowsFiles, collectWindowsRipgrepFiles,
  matchFilenameBatches, matchingFiles, windowsGitSearchScope } from "./file-search.js";
import { resultLimit } from "./filename-matcher.js";
import { readRecentFiles } from "./recent-files.js";
import { readWindowsDirectory, windowsHelperPath } from "./windows-directory.js";

export const searchSelectionKey = "swifttree-file-search-selection";
export const contentSearchRequest = "swifttree-content-search-request";
export const filenameReturnTarget = "swifttree-filename-return-target";
const visibleRows = 9;
// Herdr shares module state across instances of the picker. Keep only the last
// complete SSH listing in memory, keyed by its space, machine and folder.
let lastLinuxFileList;

function filesPath(node) {
  if (node?.id === "files" && node.content?.mod === "swifttree") return [node];
  for (const child of node?.children ?? []) {
    const path = filesPath(child);
    if (path) return [node, ...path];
  }
  return null;
}

export function filesVisible() {
  const path = filesPath(layout());
  return Boolean(path?.every((node, index) => !node.hidden &&
    (node.type !== "stack" || node.active === path[index + 1].id)));
}

export function revealFiles() {
  const path = filesPath(layout());
  if (!path) return false;
  for (const [index, node] of path.entries()) {
    if (node.hidden) run("layout.show", { id: node.id });
    if (node.type === "stack" && node.active !== path[index + 1].id) {
      run("layout.select", { stack: node.id, child: path[index + 1].id });
    }
  }
  return true;
}

export class FileSearchView {
  constructor(id, resolveRoot, cx) {
    this.id = id;
    this.returnTarget = shared(filenameReturnTarget);
    if (this.returnTarget) setShared(filenameReturnTarget, null);
    this.resolveRoot = resolveRoot;
    this.input = InputState.new({ placeholder: "Search filenames…" });
    this.focus = cx.focus_handle();
    this.files = [];
    this.rows = [];
    this.resultGeneration = 0;
    this.cursor = 0;
    this.top = 0;
    this.input.on("change", (_event, cx) => {
      this.cursor = 0;
      this.top = 0;
      this.selectedPath = null;
      this.resetResults();
      this.refresh(cx);
      cx.notify();
    });
    this.input.on("submit", () => {
      const selection = this.renderedSelection;
      if (selection?.generation === this.resultGeneration && selection.query === this.input.value()) {
        this.open(selection.file, selection.root);
      }
    });
    this.input.focus();
  }

  refresh(cx) {
    const query = this.input.value();
    const recent = this.recent ?? [];
    if (!query.trim()) {
      this.setRows(recent.map(file => ({ file, hits: [] })));
      return;
    }
    if (this.matchJob) {
      // Partial pages only add files. Finish ranking the current snapshot so
      // results can appear during enumeration, then catch up to the latest page.
      this.matchPending = true;
      return;
    }
    const historyMatches = this.loading && recent.length
      ? new Map(matchingFiles(recent, query).map(row => [row.file.path, row]))
      : new Map();
    const recentRows = recent.flatMap(file => historyMatches.has(file.path) ? [historyMatches.get(file.path)] : []);
    if (!this.rows.length && recentRows.length) this.setRows(recentRows);
    const job = matchFilenameBatches(this.files, query);
    this.matchJob = job;
    const advance = (cx, notify) => {
      if (this.matchJob !== job) return;
      this.matchTimer = null;
      const step = job.next();
      if (!step.done) {
        this.matchTimer = cx.timer.after(1, cx => advance(cx, true));
        return;
      }
      this.matchJob = null;
      this.setRows(recentRows.length
        ? [...recentRows, ...step.value.filter(({ file }) => !historyMatches.has(file.path))].slice(0, resultLimit)
        : step.value);
      if (notify) cx.notify();
      if (this.matchPending) {
        this.matchPending = false;
        this.refresh(cx);
      }
    };
    advance(cx, false);
  }

  cancelMatching() {
    this.matchTimer?.cancel();
    this.matchTimer = null;
    this.matchJob = null;
    this.matchPending = false;
  }

  resetResults() {
    this.cancelMatching();
    this.resultGeneration++;
    this.rows = [];
  }

  setRows(rows) {
    this.rows = rows;
    if (this.selectedPath) {
      const selected = this.rows.findIndex(({ file }) => file.path === this.selectedPath);
      if (selected >= 0) this.cursor = selected;
    }
    this.cursor = Math.min(this.cursor, Math.max(0, this.rows.length - 1));
    this.top = Math.max(this.cursor - visibleRows + 1, Math.min(this.top, this.cursor));
  }

  close() {
    this.closed = true;
    this.root = null;
    this.cancelMatching();
    this.access?.close();
  }

  restoreFocus() {
    if (!this.opening && this.returnTarget) setShared(contentSearchRequest, this.returnTarget);
  }

  sync(cx) {
    if (this.closed) return;
    const root = this.resolveRoot();
    if (this.root?.key === root?.key) return;
    this.resetResults();
    this.access?.close();
    this.root = root;
    const cached = root?.machine && lastLinuxFileList?.key === root.key ? lastLinuxFileList.files : null;
    this.files = cached ?? [];
    this.recent = root ? readRecentFiles(root, shared) : [];
    this.selectedPath = null;
    this.failed = false;
    this.loading = Boolean(root);
    this.refresh(cx);
    if (!this.loading) return;
    const current = () => this.root === root && this.resolveRoot()?.key === root.key;
    cx.spawn(async cx => {
      let access;
      let finishSearch;
      let outcome = "cancelled";
      try {
        if (!current()) return;
        const showFiles = files => {
          this.files = files;
          this.refresh(cx);
          cx.notify();
        };
        if (!root.machine && globalThis.process?.platform === "linux") {
          await collectLocalLinuxFiles(exec, root.folder, current, showFiles);
          return;
        }
        access = createDirectoryAccess(cx);
        this.access = access;
        if (root.machine) {
          finishSearch = access.beginFilenameSearch?.();
          const files = await collectLinuxFiles(access, root.folder, root.machine, current, files => {
            if (!cached?.length) return showFiles(files);
            const paths = new Set(files.map(file => file.path));
            showFiles([...files, ...cached.filter(file => !paths.has(file.path))]);
          });
          if (!current()) return;
          lastLinuxFileList = { key: root.key, files };
          // A complete SSH list can remove entries from the retained cache.
          if (cached?.length) this.resetResults();
          showFiles(files);
          outcome = "ok";
        } else {
          const home = appHome();
          const helper = windowsHelperPath(home);
          const files = await collectWindowsRipgrepFiles(exec, helper, home, root.folder, current, showFiles);
          if (files === null && current()) {
            const readDirectory = (path, descendant) => readWindowsDirectory(exec, home, path,
              descendant ? "search-child" : "search", access, descendant ? root.folder : "");
            const readGitScope = folder => windowsGitSearchScope(exec, helper, home, folder, current);
            await collectWindowsFiles(root.folder, readDirectory, current, showFiles, readGitScope);
          }
        }
      } catch {
        if (current()) {
          this.failed = true;
          outcome = "search-failed";
        }
      } finally {
        finishSearch?.(current() ? outcome : "cancelled");
        if (current()) {
          this.loading = false;
          if (!this.failed) {
            this.cancelMatching();
            this.refresh(cx);
          }
          cx.notify();
        }
        if (root.machine) await access?.waitForSearchCleanup();
        access?.close();
        if (this.access === access) this.access = null;
      }
    });
  }

  open(file, root = this.root) {
    if (!file || !root || this.opening || root !== this.root || this.resolveRoot()?.key !== root.key) return;
    if (!revealFiles()) return;
    this.opening = true;
    const selection = { root: root.key, ...file };
    if (this.resolveRoot()?.key === selection.root) setShared(searchSelectionKey, selection);
    this.close();
    closeOverlay(this.id);
  }

  render(cx) {
    this.sync(cx);
    this.renderedSelection = null;
    const colors = theme();
    const panel = v_flex().id("swifttree-file-search").track_focus(this.focus)
      .w_full().rounded(9).border_1().border_color(colors.border).bg(colors.popover).p(10).gap(5)
      .on_key_down((event, cx) => {
        if (event.key === "escape") {
          cx.stop_propagation();
          this.close();
          closeOverlay(this.id);
        } else if (event.key === "up" || event.key === "down") {
          cx.stop_propagation();
          if (!this.rows.length) return;
          const next = this.cursor + (event.key === "up" ? -1 : 1);
          this.cursor = Math.max(0, Math.min(this.rows.length - 1, next));
          this.selectedPath = this.rows[this.cursor].file.path;
          this.top = Math.max(this.cursor - visibleRows + 1, Math.min(this.top, this.cursor));
          cx.notify();
        }
      })
      .child(Input.new(this.input).w_full().h(36).px(9).border_1().border_color(colors.input)
        .rounded(5).text_color(colors.foreground));
    if (!this.rows.length) {
      if (!this.input.value().trim()) return panel;
      const message = this.loading || this.matchJob ? "Searching filenames…" :
        this.failed ? "Could not read the file list" : "No matching files";
      return panel.child(div().px(9).py(5).text_color(colors.muted).child(message));
    }
    const root = this.root;
    const generation = this.resultGeneration;
    panel.children(this.rows.slice(this.top, this.top + visibleRows).map(({ file, hits }, index) =>
      h_flex().id("search-row-" + (this.top + index)).w_full().h(29).px(9).items_center().gap(9)
        .rounded(5).cursor_pointer().hover(row => row.bg(colors.hover))
        .when(this.top + index === this.cursor, row => row.bg(colors.selected))
        .on_click(() => {
          if (this.resultGeneration === generation) this.open(file, root);
        })
        .child(h_flex().max_w(330).overflow_hidden().flex_none().text_color(colors.foreground)
          .children([...file.name].map((letter, index) => div()
            .when(hits.includes(index), text => text.font_semibold().text_color(colors.accent))
            .child(letter === " " ? "\u00a0" : letter))))
        .child(div().min_w(0).truncate().text_color(colors.muted).child(file.folder || "."))));
    const selected = this.rows[this.cursor].file;
    this.renderedSelection = { file: selected, root, generation, query: this.input.value() };
    if (selected.name.length > 38 || selected.folder.length > 45) {
      const fullName = selected.folder ? selected.folder + "/" + selected.name : selected.name;
      panel.child(div().px(9).text_color(colors.muted).child(fullName));
    }
    return panel;
  }
}

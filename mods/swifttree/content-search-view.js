import { div } from "gpui-kit";
import { Button, h_flex, Input, InputState, Scrollbar, v_flex, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { appHome } from "herdr";
import { searchLocalContents, searchRemoteContents } from "./content-search.js";
import { readLinuxMachineState } from "./linux-watch.js";

async function searchFailure(root, error, readMachines) {
  const detail = error?.message || String(error);
  const machine = root.machine;
  if (machine && (detail.includes(machine + " is unreachable") ||
      detail.includes("lost the line to " + machine + " during the call") ||
      detail.includes("still connecting to " + machine))) {
    return machine + " · SSH disconnected";
  }
  if (/cannot (?:start|run) rg: (?:no such file or directory|program not found)/i.test(detail)) {
    return (machine ?? "Local") + " · ripgrep (rg) not found";
  }
  if (machine && await readLinuxMachineState(readMachines, machine) === "offline") {
    return machine + " · SSH disconnected";
  }
  return machine ? machine + " · Remote ripgrep search failed" : "Local ripgrep search failed · " + detail;
}

export class ContentSearchView {
  constructor(cx, spaceId, getRoot, open, changeRoot, access) {
    this.includeHidden = true;
    this.listId = "swifttree-content-results-" + spaceId;
    this.getRoot = getRoot;
    this.open = open;
    this.changeRoot = changeRoot;
    this.access = access;
    this.input = InputState.new({ placeholder: "Search file contents…" });
    this.listFocus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.rows = [];
    this.selected = -1;
    this.revision = 0;
    this.input.on("focus", () => { this.inputFocused = true; });
    this.input.on("blur", () => { this.inputFocused = false; });
    this.input.on("change", (_event, cx) => {
      this.selected = -1;
      this.rows = [];
      this.message = "";
      const revision = this.nextRevision();
      const root = this.searchRoot ?? this.getRoot();
      cx.notify();
      cx.timer.after(180, cx => {
        if (revision === this.revision) this.search(cx, root);
      });
    });
    this.input.on("submit", (_event, cx) => this.search(cx));
  }

  focusTarget() {
    if (this.listFocus.is_focused()) return "results";
    return this.inputFocused ? "input" : null;
  }

  nextRevision() {
    this.runningSearch?.cancel();
    this.runningSearch = null;
    return ++this.revision;
  }

  search(cx, root = this.searchRoot ?? this.getRoot()) {
    const revision = this.nextRevision();
    const query = this.input.value();
    if (query.trim() && root?.folder && this.searchRoot?.key !== root.key) {
      this.changeRoot(this.searchRoot);
      this.searchRoot = root;
    }
    this.rows = [];
    this.selected = -1;
    if (!query.trim() || !root?.folder) {
      this.message = !query.trim() ? "" : "Choose a folder to search";
      cx.notify();
      return;
    }
    this.message = "Searching file contents…";
    cx.notify();
    const search = this.access.search();
    this.runningSearch = search;
    cx.spawn(async cx => {
      const current = () => revision === this.revision;
      const publish = files => {
        if (!current()) return;
        this.setResults(files);
        cx.notify();
      };
      try {
        const wait = () => new Promise(resolve => cx.timer.after(80, resolve));
        const yieldWork = () => new Promise(resolve => cx.timer.after(1, resolve));
        const result = root.machine
          ? await searchRemoteContents(this.access, search, root, query, this.includeHidden, current, wait, publish, yieldWork)
          : await searchLocalContents(this.access, search, appHome(), root, query, this.includeHidden, current, wait, publish, yieldWork);
        if (!current() || !result) return;
        const { files, partial } = result;
        this.setResults(files);
        this.message = partial
          ? "Output limit reached · Showing partial results"
          : this.rows.length ? "" : "No matches found";
      } catch (error) {
        if (revision !== this.revision) return;
        const message = await searchFailure(root, error, this.access.machines);
        if (revision !== this.revision) return;
        this.message = message;
      } finally {
        if (this.runningSearch === search) this.runningSearch = null;
      }
      cx.notify();
    });
  }

  setResults(files) {
    const previous = this.rows[this.selected];
    const wasEmpty = !this.rows.length;
    this.rows = files.flatMap(file => [{ file }, ...file.matches.map(match => ({ file, match }))]);
    if (previous?.match) {
      const next = this.rows.findIndex(row => row.file.path === previous.file.path && row.match?.line === previous.match.line);
      if (next >= 0 && next !== this.selected) this.scroll.scroll_to_item(next, "center");
      this.selected = next;
    } else if (wasEmpty && this.rows.length) {
      this.scroll.scroll_to_item(0, "top");
    }
  }

  move(step, cx) {
    for (let index = this.selected < 0 && step < 0 ? this.rows.length - 1 : this.selected + step;
      index >= 0 && index < this.rows.length; index += step) {
      if (!this.rows[index].match) continue;
      this.selected = index;
      this.listFocus.focus();
      this.scroll.scroll_to_item(index, "center");
      cx.notify();
      return;
    }
  }

  activate(index, cx) {
    const row = this.rows[index];
    if (!row?.match || !this.searchRoot) return;
    this.selected = index;
    this.listFocus.focus();
    this.open(row.file, row.match, this.searchRoot, cx);
    cx.notify();
  }

  renderRow(row, index, colors) {
    const { file, match } = row;
    const element = h_flex().id("content-row-" + index).h(27).w_full().px(8).gap(7).items_center();
    if (!match) return element.font_medium().text_color(colors.foreground)
      .child(div().truncate().child(file.relative));
    return element.cursor_pointer().rounded(4).hover(style => style.bg(colors.hover))
      .when(index === this.selected, style => style.bg(colors.selected))
      .child(div().flex_none().text_color(colors.muted).child(String(match.line)))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().items_center()
        .child(div().flex_shrink_1().min_w(0).truncate().text_color(colors.muted).child(match.text.slice(0, match.start)))
        .child(div().flex_none().max_w_full().truncate().font_semibold()
          .text_color(colors.accent).child(match.text.slice(match.start, match.end)))
        .child(div().flex_shrink_1().min_w(0).truncate().text_color(colors.foreground).child(match.text.slice(match.end))));
  }

  render(colors, hasPreview) {
    const rows = this.rows;
    const list = v_virtual_list(this.listId, rows.length, 27, index => String(index),
      range => rows.slice(range.start, range.end)
        .map((row, index) => this.renderRow(row, range.start + index, colors)))
      .flex_1().min_h(0).track_scroll(this.scroll)
      .on_item_click((key, cx) => {
        if (rows === this.rows) this.activate(Number(key), cx);
      });
    return v_flex().id("swifttree-content-search").flex_1().min_h(0).p(8).gap(5)
      .on_key_down((event, cx) => {
        if (event.key !== "up" && event.key !== "down") return;
        cx.stop_propagation();
        this.move(event.key === "up" ? -1 : 1, cx);
      })
      .child(Input.new(this.input).w_full().h(34).px(8).rounded(5)
        .border_1().border_color(colors.input).text_color(colors.foreground))
      .when(this.searchRoot, panel => {
        const scope = (this.searchRoot.machine ?? "Local") + " · " + this.searchRoot.folder;
        const label = div().id("content-search-scope").px(8).text_size(12).text_color(colors.muted).child(scope);
        // Herdr renders string tooltips at their text's natural width.
        const tooltip = scope.replace(/(.{72})(?=.)/gu, "$1\n");
        return panel.child(hasPreview ? label.truncate().tooltip(tooltip) : label.whitespace_normal())
          .child(Button.new("content-current-folder").h(26).px(7).rounded(4)
            .border_1().border_color(colors.border).text_color(colors.foreground)
            .disabled(!this.input.value().trim() || !this.getRoot()?.folder)
            .on_click((_event, cx) => this.search(cx, this.getRoot())).child("Search Current Folder"));
      })
      .child(Button.new("content-include-hidden").h(26).px(7).rounded(4)
        .border_1().border_color(colors.border).text_color(colors.foreground)
        .when(this.includeHidden, button => button.bg(colors.selected))
        .on_click((_event, cx) => {
          this.includeHidden = !this.includeHidden;
          this.search(cx);
        }).child(this.includeHidden ? "Include Hidden Files ✓" : "Include Hidden Files"))
      .when(this.message, panel => panel.child(div().px(8).whitespace_normal()
        .text_color(colors.muted).child(this.message)))
      .child(v_flex().id("content-result-focus").relative().flex_1().min_h(0).track_focus(this.listFocus)
        .on_key_down((event, cx) => {
          if (event.key !== "enter") return;
          cx.stop_propagation();
          this.activate(this.selected, cx);
        })
        .child(list)
        .child(Scrollbar.vertical(this.listId).absolute().inset_0()));
  }
}

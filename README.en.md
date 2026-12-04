# herdr-swift-tree

[한국어](README.md)

SwiftTree is a Files mod for Herdr App on Windows. It lets you browse local NTFS folders and remote Linux folders over SSH, navigate large folders with the keyboard, see external changes in open folders, and preview text files in read-only mode.

## Installation and updates

- **Windows** requires the native Herdr App and PowerShell. SwiftTree was tested on Windows 11 x64 with Herdr App 0.1.18 and Herdr Core 0.1.22. The installer builds the Windows helper using the system's .NET Framework C# compiler. The helper uses Windows ICU. Expanded previews require the Microsoft Edge WebView2 Runtime. [Herdr App download](https://herdr.dev/download/) · [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)
- **SSH Linux** requires a remote machine configured in Herdr. Remote browsing uses `sh`, GNU `find`, `stat`, and `sleep`. Remote file previews use GNU `dd`, `sha256sum`, procps `ps`, and Linux `/proc`. Install SwiftTree once on Windows. [Herdr guide](https://herdr.dev/guide/)

1. Download and extract `SwiftTree-windows.zip` from the latest release. You can compare the SHA-256 from `Get-FileHash .\SwiftTree-windows.zip` with the value in the release notes. [Latest release](https://github.com/kalstein00/herdr-swift-tree/releases/latest)
2. With Herdr App open, run this command in PowerShell from the extracted folder containing `scripts`.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\install-swifttree.ps1
```

The installer clones the default layout and selects **Swifttree**. To update, extract the new ZIP and run the same command. Use `-HerdrApp` and `-AppHome` to specify a custom executable or profile location. If Windows blocks the downloaded script, verify the ZIP's SHA-256, select **Unblock** in the ZIP's properties, and extract it again.

If Herdr takes too long to answer the layout switch request, the installer keeps the installed files and shortcuts and checks the active layout again. If the installer cannot confirm the switch, wait for Herdr to respond, press `Ctrl+Shift+P`, and select **Layout: Swifttree**.

### Local Linux installation

Start Herdr App on a Linux desktop. Clone the repository or extract the source ZIP, then run the installer with Git, ripgrep (`rg`), and Python 3 available.

```sh
python3 scripts/install-swifttree-linux.py
```

Use `--herdr-app` or `--app-home` to select a different executable or profile. In a local space using the **Swifttree** layout, use `Ctrl+P` to find files by name and `Ctrl+Shift+F` to search contents. The selected file or matching line opens below the results in Files. Scroll to read up to the first 64 KiB. Selecting a match further into the file shows the lines around it.

After adding an SSH Linux machine to Herdr on Linux, use the same shortcuts in its remote space. The remote machine needs Herdr Core and `rg`. When the terminal changes folders, existing content results still open from the search root shown when the search began. Select **Search Current Folder** to search the new folder.

### Show the Files button

The message `SwiftTree is installed. Herdr reports that the Swifttree layout is active.` confirms installation and layout activation. The button in the upper-right corner follows Herdr's panel settings. To show it:

1. Press `Ctrl+Shift+P` in Herdr and run **Welcome**.
2. Select **Next** until you reach **Choose your panels**. Select **Not now** to skip adding a machine.
3. Enable **Files**, then select **Next** and **Done**. If you have no space, select **Open a space** on the last screen.

The **Files** button toggles the SwiftTree panel.

## Browse files

Open a local Windows or SSH Linux space and select **Files**. SwiftTree uses the active terminal's current directory as the browsing root. If that directory is unavailable, it uses the space folder or your previous selection. Use **Open folder** to choose a local folder or enter an absolute path on the SSH machine. New terminals keep Herdr's configured starting directory.

![Expanded docs and src folders below the Files button](docs/screenshots/file-tree.png)

Open **Files** and click a folder to reveal its files.

- Click a folder to expand it. With the tree focused, use `↑` and `↓` to select rows and `Home` or `End` to select the first or last visible tree entry. Use `→` or `Enter` to open a collapsed folder. Use `←` to collapse an open folder or move to its parent.
- Folders appear first, with numeric-aware name sorting within each type. Running `cd` or focusing another terminal pane updates the browsing root. UTF-8 names on SSH use the same sort order as local names.
- Open folders refresh automatically when entries are created, deleted, moved, or renamed. If Windows misses a filesystem notification, SwiftTree reads the open lists again. Healthy local watches avoid re-reading idle folders.
- **Empty folder**, **Access denied**, and **Folder no longer exists** describe the result of reading a folder. Collapse and reopen the folder to read it again.

On SSH, the first expansion reads both the folder and its watch baseline. The existing Herdr connection runs `sh`, GNU `stat`, and `sleep` to check metadata on open folders. SwiftTree refreshes folders when the metadata changes and checks symlink target types when watching starts. **Live updates unavailable** appears during a watch interruption. Open lists are checked again when watching resumes.

**Loading folder…** appears while the Windows worker starts for the first SSH read. **Disconnected · Showing last known contents** appears when SSH disconnects. You can still scroll loaded folders and read an open preview. An unopened folder shows **Available after reconnecting**. When the connection returns, SwiftTree re-reads open folders and retains selection and scroll position for entries that still exist. [SSH recovery verification](docs/verification/ssh-recovery.md)

![Files panel showing Keep.txt in the expanded Alpha folder during an SSH outage](docs/screenshots/ssh-disconnected.png)

During the outage, the expanded **Alpha** folder still shows **Keep.txt**.

![Files panel showing Fresh.txt and Keep.txt in Alpha after SSH reconnects](docs/screenshots/ssh-reconnected.png)

After reconnection, the same folder also shows the new **Fresh.txt**.

You can keep scrolling and navigating with the keyboard while Git checkout or Perforce sync runs. Open folders reflect the resulting changes. [Bulk file change verification](docs/verification/vcs-bulk.md)

Windows junctions and Linux symlinks to directories outside the root can be expanded and watched. Multiple links to the same directory can be expanded independently. A link back to a directory already visited in the current branch shows **Circular link** and stops that branch. [External link verification](docs/verification/external-links.md)

## Preview files

Click a file or select it and press `Enter` to open a read-only preview below the tree. The preview's **×** closes it and keeps the tree selection. Click the file again or press `Enter` to reopen it. Arrow keys move the selection. A partial inline preview shows **Showing the start of the file**.

![Read-only inline preview of garden.js with the Expand button](docs/screenshots/inline-preview.png)

Open a file to read it in the lower preview, then select **Expand** to open a larger view.

Drag the horizontal divider above the preview up to make the preview taller or down to make it shorter. SwiftTree remembers the last height ratio across workspaces and search results in the same Herdr profile, including after a window resize or an app restart.

Select **Expand** to open the current file from its first line in the center of the Herdr window. Local and SSH files can be read to the end, including files over 1 MiB. **Source** mode has line numbers and syntax highlighting for supported languages, with text selection and copying. Press `Ctrl+F` to search or `Ctrl+End` to jump to the end. Press `Esc` or select **×** to return to the previous inline preview position. Reopen the file from Files to load its current contents after a remote reconnect or a change during reading.

On Windows, the expanded preview uses the Files panel’s background and text colors for loading and file read errors. It reads the current Herdr **Theme** each time it opens.

![Expanded garden.js preview with line numbers and syntax highlighting](docs/screenshots/expanded-source.png)

The expanded preview shows source with line numbers and syntax highlighting.

For `.html` and `.htm` files, **Expand** opens the rendered page in **Document**. Select **Source** to read the HTML.

![Rendered garden.html with the Document and Source controls](docs/screenshots/expanded-html.png)

For `.md` and `.markdown` files, the expanded **Document** tab renders headings, lists, tables, code blocks, internal links, Mermaid diagrams, and math. **Source** opens the same file as read-only text. Inline previews show source text.

![Expanded Markdown preview with an outline on the left and rendered content on the right](docs/screenshots/expanded-markdown.png)

In Markdown **Document** view, select a heading in the outline to jump to that section.

Select a heading in the left outline to jump to it in the document. Documents without headings and the **Source** view use the full window width.

As you scroll the document, the outline highlights the last heading to pass the top of the document pane. If that heading is outside the outline's visible area, the outline scrolls just far enough to show it.

Drag the vertical divider to resize the outline, or use the left and right arrow keys while the divider has focus. SwiftTree remembers the width across Markdown files and Herdr restarts in the same profile. A narrow window reduces the outline width to leave room for the document, then hides the outline if space runs out. Widen the window to restore the saved width.

For long documents, SwiftTree resolves references across the entire file before showing the first section. Mermaid and math render when they are reached by scrolling or following a link. Expanded previews reuse the WebView2 instance prepared by Herdr. [Windows and SSH first-render verification](docs/verification/preview-performance.md)

## Search filenames

Press `Ctrl+P` in a local Windows or SSH Linux space using the SwiftTree layout. The picker searches under the current browsing root, including collapsed folders, and opens from a focused terminal or a closed Files panel.

Filename matches are ranked as exact, prefix, contiguous, and then ordered but non-contiguous matches. The starts of words separated by hyphens, periods, or changes in capitalization receive a higher score. For example, `trows` finds `tree-rows.js`. Double quotes require a contiguous match, as in `"rs"`. Matching is case-insensitive.

![Ctrl+P picker showing the garden query, matching filenames, and relative paths](docs/screenshots/filename-search.png)

Type `garden` in the `Ctrl+P` picker to see matching filenames and their relative paths.

Relative paths distinguish files with the same name. Type `server/con` to narrow by relative path. SwiftTree shows up to 512 top matches. Use the arrow keys and `Enter`, or click a result, to open its preview. `Esc` closes the picker and restores focus.

With no query, Ctrl+P shows files you recently opened on the same machine and browsing root, newest first. Opening a preview from the tree, filename search, or content search updates the order. Moving the selection leaves it as it was. While the file list is loading, you can type part of a name to reopen a recent file. Once the list is ready, query matches appear in relevance order. The same Herdr profile restores history for each root when it restarts.

With ripgrep 13 or newer on the machine being searched, filename and content search both include hidden files by default and apply `.gitignore`, `.ignore`, and `.rgignore`. Both skip `.git` entries. Directory symlinks and Windows junctions are searched using the path under the browsing root. Each branch stops at a link back to one of its ancestors. Two links to the same folder are available through their own paths.

When ripgrep is unavailable, filename search uses the platform's directory listing and applies Git ignore rules when Git is available. This fallback skips directory links. On SSH the server uses GNU `split` to send paged lists over the existing connection. Reopening the same SSH root uses the last completed list in memory while the refreshed pages arrive. Deletions and renames are reflected when the refresh completes. The cache lasts while Herdr is running.

## Search file contents

Press `Ctrl+Shift+F` in the SwiftTree layout to open **Search** in the Files panel. Ripgrep (`rg`) must be available to Herdr on the machine being searched. Pause typing or press `Enter` to run a case-insensitive literal search. Results show relative paths, line numbers, and matching excerpts grouped by file.

![Matches for soil grouped by file, with the selected result in the lower preview](docs/screenshots/content-search.png)

Search for `soil` with `Ctrl+Shift+F`, then select a matching line to open it in the lower preview.

Changing the query cancels the previous content search. Folder watches continue while the search runs.

Use the arrow keys and `Enter`, or click a result, to preview the read-only source and matching excerpt. Select **Tree** to return to browsing. Clear **Include Hidden Files** to skip hidden entries. Ignore rules apply in either setting. The default key for terminal and scrollback search is `Ctrl+Shift+G`. The installer reports conflicts with custom shortcuts.

During a local or SSH content search, you can open a matching line as soon as its file has been verified as text. The panel keeps that line selected as more results arrive.

When the panel says **Showing partial results**, narrow the query or select **Search Current Folder** to use a more specific folder.

The machine and search root appear below the search box. The first search uses the current browsing root. Subsequent searches use that search root. Changing terminals or running `cd` leaves existing results linked to the original files. Select **Search Current Folder** to run the same query from the active browsing root. Each space retains its query, results, selection, and scroll position while the Herdr window is open.

Matches beyond the start of a large file show **Around the matching line** in the inline preview. Markdown results open as source with Markdown syntax visible.

## SSH diagnostics

Click the debug icon at the right end of the Files header to open **SSH Diagnostics**. Hover over the icon to see its label. Recording is off by default. For a startup problem, select **Start Recording**, reopen Herdr, and open the affected SSH folder. Select **Stop Recording** after reproducing the issue. **Stopping recording…** stays visible until pending writes complete. The recording preference persists across restarts.

![SSH Diagnostics dialog with Start Recording and Copy Log](docs/screenshots/ssh-diagnostics.png)

Select **Start Recording** to begin recording and **Copy Log** to copy the log.

The log records Windows worker and persistent `hc connect` readiness, folder reads, and watch failures and recovery. `core_connect` uses the worker's connection-ready timestamp. File search records the overall outcome as `filename_search` and stage events as `filename_scan`, `filename_supplement`, `filename_fallback`, `filename_page`, and `filename_cleanup`. Results can appear during cleanup. Closing the picker records an active request as `cancelled`.

The Herdr profile holds the latest 512 events in `swifttree-ssh-diagnostics.jsonl`. Select **Copy Log** to copy it. The log excludes search queries, file and folder paths, machine names, file contents, and credentials.

## Return to the built-in Files panel

Press `Ctrl+Shift+P`, search for `layout`, and select **Layout: Herdr**. Use the **Files** button to open the built-in panel. To return to SwiftTree, select **Layout: Swifttree**.

## Verification and license

- The installer was checked on Windows NTFS and QEMU SSH Linux with ext4. The verification records cover installation, updates, returning to the built-in layout, large folders, filesystem changes, and SSH reconnection. [Release verification](docs/verification/release-candidate.md) · [Windows UI verification](docs/verification/windows-native-ui.md)
- SwiftTree is released under the MIT license. [License](LICENSE)

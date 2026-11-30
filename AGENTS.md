## Agent skills

### Herdr UI

For Herdr UI features and regressions, apply `kalstein-skills:ui-tdd` for RED/GREEN, E2E, and final evidence. For live verification, follow the [Windows Herdr UI verification procedure](docs/verification/windows-native-ui.md) and use `herdr-ui` when available. This project route takes precedence over the Agent Browser instructions in `ui-tdd` capability setup and `EVIDENCE.md`.

### VS Code Explorer reference

Use VS Code Explorer as the behavioral reference for SwiftTree file exploration. Before changing a user flow, inspect the corresponding [VS Code implementation](https://github.com/microsoft/vscode/tree/main/src/vs/workbench/contrib/files), including Remote - SSH when the flow involves SSH. Define the expected behavior from that reference and record any intentional differences required by Herdr or project constraints. Verify the expected behavior in Herdr.

### Issue tracker

Issues are tracked in `kalstein00/herdr-swift-tree` on GitHub. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

This repository uses a single-context layout. See `docs/agents/domain.md`.

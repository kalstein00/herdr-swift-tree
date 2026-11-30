import { div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { closeOverlay, theme } from "herdr";
import {
  readSshDiagnostics, setSshDiagnosticsEnabled, sshDiagnosticsFilename, sshDiagnosticsRecording,
  sshDiagnosticsStopping, sshDiagnosticsWriteFailed,
} from "./ssh-diagnostics.js";

export class SshDiagnosticsView {
  constructor(id) {
    this.id = id;
  }

  render() {
    const colors = theme();
    const enabled = Boolean(sshDiagnosticsRecording());
    const stopping = sshDiagnosticsStopping();
    const button = (id, label, action, disabled = false) => Button.new(id).h(32).px(11).rounded(5)
      .disabled(disabled)
      .border_1().border_color(colors.border).hover(style => style.bg(colors.hover))
      .text_color(colors.foreground).on_click(action).child(label);
    return v_flex().id("ssh-diagnostics-settings").w_full().p(18).gap(13).rounded(9)
      .border_1().border_color(colors.border).bg(colors.popover)
      .child(h_flex().justify_between().items_center().gap(12)
        .child(div().text_lg().font_semibold().text_color(colors.foreground).child("SSH Diagnostics"))
        .child(button("close-ssh-diagnostics", "Close", () => closeOverlay(this.id))))
      .child(div().text_color(colors.muted)
        .child("Record connection setup, folder reads, and file watching in one log."))
      .child(h_flex().justify_between().items_center().gap(12).py(8)
        .child(div().text_color(colors.foreground)
          .child(stopping ? "Stopping recording…" : enabled ? "Recording on" : "Recording off"))
        .child(button("toggle-ssh-diagnostics", enabled || stopping ? "Stop Recording" : "Start Recording", (_event, cx) => {
          setSshDiagnosticsEnabled(!enabled);
          this.message = null;
          cx.notify();
        }, stopping)))
      .child(div().text_color(colors.muted)
        .child("To diagnose startup issues, start recording and reopen Herdr."))
      .child(h_flex().justify_between().items_center().gap(12).border_t(1).border_color(colors.border).pt(12)
        .child(div().min_w(0).truncate().text_color(colors.muted).child(sshDiagnosticsFilename))
        .child(button("copy-ssh-diagnostics", "Copy Log", (_event, cx) => {
          cx.spawn(async cx => {
            try {
              const text = await readSshDiagnostics();
              if (text) cx.write_to_clipboard(text);
              this.message = text ? "Log copied." : "No log has been recorded yet.";
            } catch {
              this.message = "Could not read the log.";
            }
            cx.notify();
          });
        })))
      .when(this.message || sshDiagnosticsWriteFailed(), panel => panel.child(div().text_color(colors.muted)
        .child(sshDiagnosticsWriteFailed() ? "Could not save the SSH diagnostics log." : this.message)));
  }
}

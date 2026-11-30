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
        .child(div().text_lg().font_semibold().text_color(colors.foreground).child("SSH 진단 설정"))
        .child(button("close-ssh-diagnostics", "닫기", () => closeOverlay(this.id))))
      .child(div().text_color(colors.muted)
        .child("연결 준비·폴더 조회·변경 감시를 한 로그에 기록합니다."))
      .child(h_flex().justify_between().items_center().gap(12).py(8)
        .child(div().text_color(colors.foreground)
          .child(stopping ? "진단 기록 중지 중…" : enabled ? "진단 기록 켜짐" : "진단 기록 꺼짐"))
        .child(button("toggle-ssh-diagnostics", enabled || stopping ? "기록 끄기" : "기록 켜기", (_event, cx) => {
          setSshDiagnosticsEnabled(!enabled);
          this.message = null;
          cx.notify();
        }, stopping)))
      .child(div().text_color(colors.muted)
        .child("시작 문제는 기록을 켠 뒤 Herdr를 다시 열어 재현합니다."))
      .child(h_flex().justify_between().items_center().gap(12).border_t(1).border_color(colors.border).pt(12)
        .child(div().min_w(0).truncate().text_color(colors.muted).child(sshDiagnosticsFilename))
        .child(button("copy-ssh-diagnostics", "로그 복사", (_event, cx) => {
          cx.spawn(async cx => {
            try {
              const text = await readSshDiagnostics();
              if (text) cx.write_to_clipboard(text);
              this.message = text ? "로그를 복사했습니다." : "아직 기록된 로그가 없습니다.";
            } catch {
              this.message = "로그를 읽을 수 없습니다.";
            }
            cx.notify();
          });
        })))
      .when(this.message || sshDiagnosticsWriteFailed(), panel => panel.child(div().text_color(colors.muted)
        .child(sshDiagnosticsWriteFailed() ? "SSH 진단 로그를 저장하지 못했습니다." : this.message)));
  }
}

import { defaultKeymap } from "@codemirror/commands";
import { defaultHighlightStyle, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { functionEntries, supportsFunctionOutline } from "./function-outline.js";
import { connectOutlineSplitter } from "./outline-splitter.js";

const bridge = window.chrome.webview;
const filename = document.querySelector("#filename");
const status = document.querySelector("#state");
const sourceView = document.querySelector("#editor");
const documentView = document.querySelector("#document-view");
const documentOutline = document.querySelector("#document-outline");
const sourceOutline = document.querySelector("#source-outline");
const outlineSplitter = document.querySelector("#outline-splitter");
const viewMode = document.querySelector("#view-mode");
const showDocument = document.querySelector("#show-document");
const showSource = document.querySelector("#show-source");
const lineForm = document.querySelector("#go-to-line");
const lineNumber = document.querySelector("#line-number");
const lineMessage = document.querySelector("#line-message");
connectOutlineSplitter(document.querySelector("#views"), outlineSplitter);
const language = new Compartment();
const sourceUpdate = Annotation.define();
const editorTheme = EditorView.theme({}, { dark: matchMedia("(prefers-color-scheme: dark)").matches });

function editorState(text) {
  return EditorState.create({
    doc: text,
    extensions: [
      editorTheme,
      lineNumbers(),
      EditorView.lineWrapping,
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({ tabindex: "0" }),
      EditorState.changeFilter.of(transaction => transaction.annotation(sourceUpdate) === true),
      keymap.of([...searchKeymap.filter(binding => binding.key !== "Mod-g"), ...defaultKeymap]),
      search({ top: true }),
      syntaxHighlighting(defaultHighlightStyle),
      language.of([]),
    ],
  });
}

const editor = new EditorView({ parent: sourceView, state: editorState("") });
let current;
let pendingLine;
let lineFormOrigin;

function closeLineForm() {
  lineForm.hidden = true;
  pendingLine = undefined;
  lineFormOrigin = undefined;
}

function openLineForm() {
  if (!current) return;
  if (lineForm.hidden) lineFormOrigin = document.activeElement;
  pendingLine = undefined;
  lineNumber.value = "";
  lineNumber.removeAttribute("aria-invalid");
  lineMessage.textContent = "";
  lineForm.hidden = false;
  lineNumber.focus({ preventScroll: true });
}

function appendSourceParts() {
  if (!current.parts.length) return;
  let tail = current.parts.join("");
  current.parts.length = 0;
  const endsInCR = tail.endsWith("\r");
  if (current.sourceEndsInCR && tail.startsWith("\n")) tail = tail.slice(1);
  current.sourceEndsInCR = endsInCR;
  if (!tail) return;
  editor.dispatch({ changes: { from: editor.state.doc.length, insert: tail }, annotations: sourceUpdate.of(true) });
}

function goToLine(number) {
  appendSourceParts();
  const doc = editor.state.doc;
  if (number < 1 || number > doc.lines || (!current.complete && number === doc.lines)) {
    if (!current.complete && number >= 1) {
      pendingLine = number;
      lineMessage.textContent = "Loading line…";
      return;
    }
    pendingLine = undefined;
    lineNumber.setAttribute("aria-invalid", "true");
    lineMessage.textContent = current.complete
      ? `Enter a line from 1 to ${doc.lines}.`
      : "Enter a positive whole line number.";
    lineNumber.focus({ preventScroll: true });
    return;
  }
  closeLineForm();
  if (sourceView.hidden) setView(false);
  const position = doc.line(number).from;
  editor.dispatch({
    selection: { anchor: position },
    effects: EditorView.scrollIntoView(position, { y: "center", x: "start" }),
  });
  editor.focus();
}

lineForm.addEventListener("submit", event => {
  event.preventDefault();
  const value = lineNumber.value.trim();
  const number = Number(value);
  if (!/^\d+$/.test(value)) {
    pendingLine = undefined;
    lineNumber.setAttribute("aria-invalid", "true");
    lineMessage.textContent = "Enter a positive whole line number.";
    return;
  }
  lineNumber.removeAttribute("aria-invalid");
  goToLine(number);
});

lineNumber.addEventListener("input", () => {
  pendingLine = undefined;
  lineNumber.removeAttribute("aria-invalid");
  lineMessage.textContent = "";
});

function escapePreview() {
  if (!lineForm.hidden) {
    const origin = lineFormOrigin;
    closeLineForm();
    if (origin?.isConnected) origin.focus({ preventScroll: true });
  } else if (current) {
    bridge.postMessage(`close:${current.id}`);
  }
}

function syncSourceOutline() {
  sourceOutline.hidden = sourceView.hidden || !sourceOutline.firstElementChild;
  outlineSplitter.setAttribute("aria-controls", sourceOutline.hidden ? "document-outline" : "source-outline");
  outlineSplitter.setAttribute("aria-label", sourceOutline.hidden ? "Document outline width" : "Function outline width");
}

function setView(showRendered) {
  if (showRendered) closeLineForm();
  sourceView.hidden = showRendered;
  documentView.hidden = !showRendered;
  documentView.inert = !showRendered;
  current?.renderedMarkdown?.setVisible(showRendered);
  syncSourceOutline();
  showDocument.setAttribute("aria-pressed", showRendered);
  showSource.setAttribute("aria-pressed", !showRendered);
  if (showRendered) documentView.focus({ preventScroll: true });
  else editor.focus();
}

function resetDocument() {
  current?.renderedMarkdown?.dispose();
  documentView.replaceChildren();
  documentView.scrollTop = 0;
  sourceOutline.replaceChildren();
  syncSourceOutline();
}

function buildFunctionOutline(request) {
  const { outlineLanguage, outlineParser } = request;
  const source = editor.state.doc.toString();
  const parse = outlineParser.startParse(source);
  function advance() {
    if (current !== request) return;
    const until = performance.now() + 8;
    let tree;
    do {
      tree = parse.advance();
    } while (!tree && performance.now() < until);
    if (!tree) {
      requestAnimationFrame(advance);
      return;
    }
    const entries = functionEntries(tree, source, outlineLanguage);
    if (!entries.length) return;
    const list = document.createElement("ul");
    for (const { label, offset } of entries) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => {
        if (current !== request) return;
        list.querySelector('[aria-current="location"]')?.removeAttribute("aria-current");
        button.setAttribute("aria-current", "location");
        goToLine(editor.state.doc.lineAt(offset).number);
      });
      item.append(button);
      list.append(item);
    }
    sourceOutline.replaceChildren(list);
    syncSourceOutline();
  }
  requestAnimationFrame(advance);
}

function acknowledgeViewLayout(request) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (current === request) bridge.postMessage(`begun:${request.id}`);
  }));
}

showDocument.addEventListener("click", () => setView(true));
showSource.addEventListener("click", () => setView(false));

async function renderDocument(request) {
  try {
    if (request.markdown) {
      const { mountMarkdown } = await import("./markdown.js");
      if (current !== request) return;
      request.renderedMarkdown = mountMarkdown(documentView, documentOutline, editor.state.doc.toString());
      bridge.postMessage(`markdown:attached:${request.id}`);
    } else {
      const frame = document.createElement("iframe");
      frame.className = "html-preview";
      frame.title = "HTML document";
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
      frame.src = request.html;
      documentView.append(frame);
    }
    status.textContent = "Read-only";
  } catch {
    if (current !== request) return;
    viewMode.hidden = true;
    setView(false);
    status.textContent = "Document rendering unavailable";
  }
}

async function showLanguage(name, request) {
  const basename = name.toLowerCase();
  const aliases = new Map([[".bashrc", "file.sh"], [".profile", "file.sh"], [".bash_profile", "file.sh"],
    ["config.ru", "file.rb"], [".ts", "file.ts"], [".tsx", "file.tsx"], [".js", "file.js"]]);
  const knownName = aliases.get(basename) ?? basename.replace(/\.(erb|liquid)$/, "");
  const description = LanguageDescription.matchFilename(languages, knownName);
  if (!description) return;
  try {
    const support = await description.load();
    if (current !== request) return;
    editor.dispatch({ effects: language.reconfigure(support) });
    if (supportsFunctionOutline(description.name)) {
      request.outlineLanguage = description.name;
      request.outlineParser = support.language.parser;
      if (request.complete) buildFunctionOutline(request);
    }
  } catch {
    // The file remains available as plain text if a grammar fails to load.
  }
}

bridge.addEventListener("message", ({ data }) => {
  switch (data.action) {
    case "begin":
      closeLineForm();
      filename.textContent = data.name;
      status.textContent = "Reading file…";
      resetDocument();
      current = {
        id: data.id,
        markdown: data.markdown,
        html: data.html,
        documentShortcut: data.documentShortcut,
        sourceEndsInCR: data.text.endsWith("\r"),
        parts: [],
      };
      viewMode.hidden = !(current.markdown || current.html);
      sourceView.hidden = false;
      editor.setState(editorState(data.text));
      editor.scrollDOM.scrollTop = 0;
      editor.scrollDOM.scrollLeft = 0;
      editor.dispatch({ effects: EditorView.scrollIntoView(0, { y: "start", x: "start" }) });
      setView(!viewMode.hidden);
      acknowledgeViewLayout(current);
      void showLanguage(data.name, current);
      break;
    case "append":
      if (current?.id === data.id) {
        current.parts.push(data.text);
        if (pendingLine !== undefined) goToLine(pendingLine);
      }
      break;
    case "complete": {
      if (current?.id !== data.id) return;
      appendSourceParts();
      current.complete = true;
      if (current.outlineParser) buildFunctionOutline(current);
      if (pendingLine !== undefined) {
        const number = pendingLine;
        pendingLine = undefined;
        goToLine(number);
      }
      if (current.markdown || current.html) {
        status.textContent = "Rendering document…";
        void renderDocument(current);
      } else {
        status.textContent = "Read-only";
      }
      break;
    }
    case "clear":
      closeLineForm();
      resetDocument();
      current = null;
      filename.textContent = "";
      status.textContent = "Read-only";
      documentView.hidden = true;
      documentView.inert = true;
      viewMode.hidden = true;
      sourceView.hidden = false;
      editor.setState(editorState(""));
      break;
    case "escape":
      if (current?.id === data.id) escapePreview();
      break;
  }
});

window.addEventListener("keydown", event => {
  const go = event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === "g";
  if (event.key !== "Escape" && !go) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (go) openLineForm();
  else escapePreview();
}, true);
window.addEventListener("message", event => {
  if (documentView.hidden || !current?.documentShortcut || event.data !== current.documentShortcut) return;
  const frame = documentView.querySelector("iframe");
  if (frame && frame === document.activeElement && event.source === frame.contentWindow
      && event.origin === new URL(current.html).origin) openLineForm();
});
bridge.postMessage("ready");

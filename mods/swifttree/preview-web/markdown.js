import CherryEngine from "cherry-markdown/dist/cherry-markdown.engine.core.esm.js";
import MermaidPlugin from "cherry-markdown/dist/addons/cherry-code-block-mermaid-plugin.esm.js";
import DOMPurify from "dompurify";

const dark = matchMedia("(prefers-color-scheme: dark)").matches;
let mermaidRuntime;
let diagramSequence = 0;

function loadMermaid() {
  return mermaidRuntime ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      theme: dark ? "dark" : "default",
    });
    return mermaid;
  });
}

class DeferredMermaid {
  static TYPE = MermaidPlugin.TYPE;

  constructor(placeholder) {
    this.placeholder = placeholder;
  }

  render(source, sign, engine, { mermaidConfig }) {
    return this.placeholder({ type: "diagram", source, sign, engine, mermaidConfig });
  }
}

function followDocumentLink(article, event) {
  const link = event.target.closest("a[href^='#']");
  if (!link) return;
  event.preventDefault();
  const fragment = link.getAttribute("href").slice(1);
  let decoded = fragment;
  let target;
  if (fragment) {
    try {
      decoded = decodeURIComponent(fragment);
    } catch {
      // Malformed percent escapes still allow an exact ID match.
    }
    const cherryFragment = fragment.replace(/%[a-f\d]{2}/gi, escape => escape.toUpperCase());
    for (const id of [fragment, decoded, cherryFragment, `safe_${cherryFragment}`, `safe_${decoded}`]) {
      target = article.querySelector(`#${CSS.escape(id)}`);
      if (target) break;
    }
  }
  if (!target && (!decoded || decoded.toLowerCase() === "top")) target = article.parentElement;
  if (target) {
    if (target !== article.parentElement) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    if (target === article.parentElement) target.scrollTop = 0;
    else target.scrollIntoView({ block: "start" });
  }
}

function buildOutline(article, jobs) {
  const list = document.createElement("ul");
  const entries = Array.from(article.querySelectorAll("h1, h2, h3, h4, h5, h6"), heading => {
    const item = list.appendChild(document.createElement("li"));
    const button = item.appendChild(document.createElement("button"));
    button.type = "button";
    button.style.setProperty("--level", Number(heading.tagName[1]) - 1);
    const label = heading.cloneNode(true);
    for (const node of label.querySelectorAll("img, [data-preview-work]")) {
      node.replaceWith(node.alt ?? jobs.get(node.dataset.previewWork)?.source ?? node.textContent);
    }
    button.textContent = label.textContent.trim() || heading.tagName;
    button.addEventListener("click", () => {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "start", inline: "nearest" });
    });
    return { heading, button };
  });
  return { list, entries };
}

function trackOutlinePosition(viewport, outline, article, entries) {
  let active;
  let frame = 0;

  function update() {
    frame = 0;
    const top = viewport.getBoundingClientRect().top + 1;
    let first = 0;
    let end = entries.length;
    // The headings are in document order. Find the last one above the reading edge.
    while (first < end) {
      const middle = Math.floor((first + end) / 2);
      if (entries[middle].heading.getBoundingClientRect().top <= top) first = middle + 1;
      else end = middle;
    }
    const next = entries[first - 1]?.button;
    if (next !== active) {
      active?.removeAttribute("aria-current");
      active = next;
      active?.setAttribute("aria-current", "location");
    }
    if (!active) return;
    const row = active.getBoundingClientRect();
    const pane = outline.getBoundingClientRect();
    if (row.top < pane.top) outline.scrollTop += row.top - pane.top;
    else if (row.bottom > pane.bottom) outline.scrollTop += row.bottom - pane.bottom;
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  const layout = new ResizeObserver(schedule);
  return function setTracking(visible) {
    layout.disconnect();
    viewport.removeEventListener("scroll", schedule);
    cancelAnimationFrame(frame);
    frame = 0;
    if (visible && entries.length) {
      layout.observe(article);
      layout.observe(viewport);
      viewport.addEventListener("scroll", schedule, { passive: true });
      schedule();
    }
  };
}

export function mountMarkdown(viewport, outline, source) {
  const article = document.createElement("article");
  article.className = `cherry cherry-markdown ${dark ? "theme__dark" : "theme__default"}`;
  const jobs = new Map();
  const renderId = crypto.randomUUID();
  let nextJob = 0;
  function placeholder(job) {
    const id = `${renderId}-${++nextJob}`;
    jobs.set(id, job);
    const format = job.type === "diagram" ? "diagram" : job.displayMode ? "math-block" : "math-inline";
    return `<span class="preview-${format}" data-preview-work="${id}">…</span>`;
  }

  // Cherry otherwise uses mermaidAPI.render, which bypasses Mermaid's shared render queue.
  const mermaidAPI = {
    initialize() {},
    async render(pluginId, source, canvas) {
      const mermaid = await loadMermaid();
      if (!article.isConnected) throw new Error("The document was closed");
      return mermaid.render(`${pluginId}-${++diagramSequence}`, source, canvas);
    },
  };
  let diagram;

  async function renderNode(node, job) {
    try {
      if (job.type === "math") {
        const { default: katex } = await import("katex");
        if (!node.isConnected) return;
        katex.render(job.source, node, { displayMode: job.displayMode, throwOnError: false, trust: false });
        return;
      }
      await loadMermaid();
      if (!node.isConnected) return;
      diagram ??= new MermaidPlugin({ mermaidAPI, mermaidCanvasAppendDom: article });
      const display = html => {
        if (!node.isConnected) return;
        if (html) node.innerHTML = html;
        else node.textContent = job.source;
      };
      const cached = diagram.render(job.source, job.sign, job.engine, {
        mermaidConfig: job.mermaidConfig,
        showSourceToolbar: false,
        updateCache: display,
        fallback: () => "",
      });
      if (cached) display(cached);
    } catch {
      if (node.isConnected) node.textContent = job.source;
    }
  }

  const engine = new CherryEngine({
    externals: {
      katex: {
        renderToString(text, { displayMode = false }) {
          return placeholder({ type: "math", source: text, displayMode });
        },
      },
    },
    engine: {
      syntax: {
        header: { anchorStyle: "none" },
        codeBlock: {
          copyCode: false,
          mermaid: { src: "", svg2img: true, showSourceToolbar: false },
          customRenderer: { mermaid: new DeferredMermaid(placeholder) },
        },
        mathBlock: { engine: "katex", src: "", css: "" },
        inlineMath: { engine: "katex", src: "" },
      },
    },
  });
  // Cherry resolves cross-references and fenced blocks once using the complete file.
  engine.$cherry.wrapperDom = article;
  const body = DOMPurify.sanitize(engine.makeHtml(source), {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ["style", "form"],
  });
  for (const link of body.querySelectorAll("a[href]")) {
    if (!link.getAttribute("href").startsWith("#")) link.removeAttribute("href");
    link.removeAttribute("target");
  }
  let section = document.createElement("section");
  while (body.firstChild) {
    const child = body.firstChild;
    if (/^H[1-6]$/.test(child.nodeName) && section.childElementCount) {
      article.append(section);
      section = document.createElement("section");
    }
    section.append(child);
  }
  article.append(section);
  article.addEventListener("click", event => followDocumentLink(article, event));
  viewport.append(article);
  const { list, entries } = buildOutline(article, jobs);
  outline.replaceChildren(list);
  const setTracking = trackOutlinePosition(viewport, outline, article, entries);

  const pending = new Map();
  for (const node of article.querySelectorAll("[data-preview-work]")) {
    const job = jobs.get(node.dataset.previewWork);
    if (job) pending.set(node, job);
  }
  jobs.clear();

  const observer = new IntersectionObserver(entries => {
    const visible = entries.filter(entry => entry.intersectionRatio > 0);
    if (!visible.length) return;
    // Let the ordinary content reach the compositor before loading rich blocks.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (viewport.hidden || !article.isConnected) return;
      for (const { target } of visible) {
        const job = pending.get(target);
        if (!job) continue;
        const bounds = target.getBoundingClientRect();
        const view = viewport.getBoundingClientRect();
        if (bounds.bottom <= view.top || bounds.top >= view.bottom) continue;
        pending.delete(target);
        observer.unobserve(target);
        void renderNode(target, job);
      }
    }));
  }, { root: viewport, threshold: Number.EPSILON });

  function setVisible(visible) {
    outline.hidden = !visible || entries.length === 0;
    setTracking(visible);
    observer.disconnect();
    if (visible) {
      for (const node of pending.keys()) observer.observe(node);
    }
  }
  setVisible(!viewport.hidden);
  return {
    setVisible,
    dispose() {
      observer.disconnect();
      setTracking(false);
      outline.hidden = true;
      outline.replaceChildren();
    },
  };
}

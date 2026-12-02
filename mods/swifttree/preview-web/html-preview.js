import DOMPurify from "dompurify";

export function mountHtml(viewport, source) {
  // Keep document structure and text. The preview does not load resources,
  // apply file-provided styles, navigate, or mount interactive controls.
  const content = DOMPurify.sanitize(source, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      "a", "abbr", "article", "aside", "b", "blockquote", "br", "caption", "cite",
      "code", "dd", "del", "div", "dl", "dt", "em", "figcaption", "figure", "footer",
      "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "kbd", "li", "main",
      "mark", "nav", "ol", "p", "pre", "q", "s", "samp", "section", "small", "span",
      "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead",
      "time", "tr", "u", "ul", "var", "wbr",
    ],
    ALLOWED_ATTR: ["colspan", "dir", "lang", "reversed", "rowspan", "scope", "start", "value"],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
  const article = document.createElement("article");
  article.className = "html-preview";
  article.append(content);
  viewport.append(article);
}

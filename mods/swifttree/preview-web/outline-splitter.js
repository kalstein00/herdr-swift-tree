const widthKey = "swifttree.expandedMarkdownOutlineWidth";
const defaultWidth = 204;
const minimumOutline = 132;
const minimumDocument = 340;
const dividerWidth = 8;

function readPreferredWidth() {
  try {
    const stored = Number(localStorage.getItem(widthKey));
    if (Number.isSafeInteger(stored) && stored >= minimumOutline) return stored;
  } catch {
    // The preview can still resize if profile storage is unavailable.
  }
  return defaultWidth;
}

export function connectOutlineSplitter(views, splitter) {
  let preferred = readPreferredWidth();
  let drag;
  let displayed;
  let maximum;
  views.style.setProperty("--outline-divider", `${dividerWidth}px`);
  splitter.setAttribute("aria-valuemin", minimumOutline);

  function clamp(width) {
    return Math.min(maximum, Math.max(minimumOutline, width));
  }

  function layout() {
    maximum = views.clientWidth - minimumDocument - dividerWidth;
    const fits = maximum >= minimumOutline;
    views.classList.toggle("outline-fits", fits);
    if (!fits) return;
    displayed = clamp(drag?.width ?? preferred);
    views.style.setProperty("--outline-width", `${displayed}px`);
    splitter.setAttribute("aria-valuemax", maximum);
    splitter.setAttribute("aria-valuenow", displayed);
  }

  function save(width) {
    preferred = width;
    try {
      localStorage.setItem(widthKey, String(width));
    } catch {
      // Keep the chosen width in this viewer for the rest of the session.
    }
  }

  splitter.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag) return;
    splitter.focus({ preventScroll: true });
    splitter.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, startX: event.clientX, startWidth: displayed };
    event.preventDefault();
  });
  splitter.addEventListener("pointermove", event => {
    if (drag?.pointerId !== event.pointerId || maximum < minimumOutline) return;
    const width = clamp(Math.round(drag.startWidth + event.clientX - drag.startX));
    drag.width = width === drag.startWidth ? undefined : width;
    layout();
  });
  function endDrag(event) {
    if (drag?.pointerId !== event.pointerId) return;
    const { width } = drag;
    drag = undefined;
    if (event.type === "pointerup" && width !== undefined && maximum >= minimumOutline) {
      save(clamp(width));
    }
    layout();
  }
  splitter.addEventListener("pointerup", endDrag);
  splitter.addEventListener("pointercancel", endDrag);
  splitter.addEventListener("lostpointercapture", endDrag);

  splitter.addEventListener("keydown", event => {
    if (drag) return;
    const widths = { ArrowLeft: displayed - 16, ArrowRight: displayed + 16, Home: minimumOutline, End: maximum };
    if (!Object.hasOwn(widths, event.key)) return;
    event.preventDefault();
    const width = clamp(widths[event.key]);
    if (width !== displayed) {
      save(width);
      layout();
    }
  });

  new ResizeObserver(layout).observe(views);
  layout();
}

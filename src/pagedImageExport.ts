import { toBlob } from "html-to-image";
import JSZip from "jszip";

export interface PagedImageExportOptions {
  source: HTMLElement;
  title: string;
  filenamePrefix: string;
  width?: number;
  height?: number;
  overlap?: number;
  pixelRatio?: number;
}

interface ExportBackground {
  color: string;
  image: string;
  position: string;
  size: string;
  repeat: string;
  attachment: string;
  origin: string;
  clip: string;
}

const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 1920;
const DEFAULT_OVERLAP = 120;
const DEFAULT_PIXEL_RATIO = 1;
const ZIP_DOWNLOAD_THRESHOLD = 6;
const FALLBACK_BACKGROUND = "#f8f4e8";
const WARMUP_STEP_DELAY_MS = 180;
const PAGE_RENDER_DELAY_MS = 260;
const STABLE_LAYOUT_CHECKS = 1;
const EXPORT_FONT_FAMILY = "SiyuanHdExportFont";
const SYSTEM_FONT_STACK = "\"Microsoft YaHei\", \"PingFang SC\", \"Segoe UI\", Arial, sans-serif";
const FONT_CANDIDATES = ["汉仪空山楷.ttf", "cmunbi.ttf"];
const UNSUPPORTED_COLOR_FUNCTION_RE = /\b(oklch|oklab|color-mix|lab|lch)\(/i;

let exportFontStackPromise: Promise<string> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isVisibleColor(value: string): boolean {
  return Boolean(value && value !== "transparent" && value !== "rgba(0, 0, 0, 0)");
}

function isUnsupportedColorValue(value: string): boolean {
  return UNSUPPORTED_COLOR_FUNCTION_RE.test(value);
}

function safeColor(value: string, fallback: string): string {
  return value && !isUnsupportedColorValue(value) ? value : fallback;
}

function resolveExportBackground(source: HTMLElement): ExportBackground {
  let color = "";
  let image = "none";
  let position = "0% 0%";
  let size = "auto";
  let repeat = "repeat";
  let attachment = "scroll";
  let origin = "padding-box";
  let clip = "border-box";

  // SiYuan themes often put the page background on a parent of .protyle-wysiwyg.
  // Walk upward so exported pages keep that visual layer instead of turning transparent.
  let node: HTMLElement | null = source;
  while (node) {
    const style = window.getComputedStyle(node);
    if (image === "none" && style.backgroundImage && style.backgroundImage !== "none") {
      image = style.backgroundImage;
      position = style.backgroundPosition;
      size = style.backgroundSize;
      repeat = style.backgroundRepeat;
      attachment = style.backgroundAttachment;
      origin = style.backgroundOrigin;
      clip = style.backgroundClip;
    }
    if (!color && isVisibleColor(style.backgroundColor)) {
      color = style.backgroundColor;
    }
    if (color && image !== "none") break;
    node = node.parentElement;
  }

  const bodyStyle = window.getComputedStyle(document.body);
  const documentStyle = window.getComputedStyle(document.documentElement);
  if (!color && isVisibleColor(bodyStyle.backgroundColor)) color = bodyStyle.backgroundColor;
  if (!color && isVisibleColor(documentStyle.backgroundColor)) color = documentStyle.backgroundColor;

  return {
    color: safeColor(color, FALLBACK_BACKGROUND),
    image: isUnsupportedColorValue(image) ? "none" : image,
    position,
    size,
    repeat,
    attachment,
    origin,
    clip
  };
}

function waitForFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function waitForLayout(): Promise<void> {
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }
  await waitForFrame();
  await waitForFrame();
}

async function waitForStableLayout(element: HTMLElement): Promise<void> {
  let lastHeight = -1;
  let stableCount = 0;

  while (stableCount < STABLE_LAYOUT_CHECKS) {
    await waitForLayout();
    await sleep(PAGE_RENDER_DELAY_MS);
    const currentHeight = element.scrollHeight;
    if (currentHeight === lastHeight) {
      stableCount += 1;
    } else {
      stableCount = 0;
      lastHeight = currentHeight;
    }
  }
}

function getFontUrls(filename: string): string[] {
  const encoded = encodeURIComponent(filename);
  return Array.from(new Set([
    `./fonts/${encoded}`,
    `fonts/${encoded}`,
    `/plugins/siyuan-hd-image-export/fonts/${encoded}`,
    `plugins/siyuan-hd-image-export/fonts/${encoded}`,
    `/plugins/${filename}`,
    `/plugins/${encoded}`,
    `plugins/${filename}`,
    `plugins/${encoded}`,
    `../${filename}`,
    `../${encoded}`,
    `../plugins/${filename}`,
    `../plugins/${encoded}`
  ]));
}

async function tryLoadFont(filename: string): Promise<boolean> {
  if (!("FontFace" in window) || !document.fonts) return false;

  for (const url of getFontUrls(filename)) {
    try {
      const face = new FontFace(EXPORT_FONT_FAMILY, `url("${url}")`);
      const loaded = await face.load();
      document.fonts.add(loaded);
      console.info(`[siyuan-hd-image-export] export font loaded: ${filename} from ${url}`);
      return true;
    } catch (error) {
      console.debug(`[siyuan-hd-image-export] export font failed: ${filename} from ${url}`, error);
    }
  }

  return false;
}

async function resolveExportFontStack(): Promise<string> {
  if (!exportFontStackPromise) {
    exportFontStackPromise = (async () => {
      for (const filename of FONT_CANDIDATES) {
        if (await tryLoadFont(filename)) {
          await document.fonts.ready;
          return `"${EXPORT_FONT_FAMILY}", ${SYSTEM_FONT_STACK}`;
        }
      }
      console.info("[siyuan-hd-image-export] local export font unavailable, using system font stack.");
      return SYSTEM_FONT_STACK;
    })();
  }

  return exportFontStackPromise;
}

function findScrollableAncestor(source: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = source.parentElement;
  while (node && node !== document.body) {
    const style = window.getComputedStyle(node);
    const canScroll = /(auto|scroll|overlay)/.test(`${style.overflowY} ${style.overflow}`);
    if (canScroll && node.scrollHeight > node.clientHeight + 8) {
      return node;
    }
    node = node.parentElement;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

async function warmUpSourceRendering(source: HTMLElement): Promise<void> {
  const scrollContainer = findScrollableAncestor(source);
  if (!scrollContainer) {
    await waitForLayout();
    return;
  }

  const originalScrollTop = scrollContainer.scrollTop;
  const maxScrollTop = Math.max(scrollContainer.scrollHeight - scrollContainer.clientHeight, 0);
  const step = Math.max(Math.floor(scrollContainer.clientHeight * 0.75), 240);

  // SiYuan virtualizes or lazily paints some off-screen blocks. Touching each
  // viewport before cloning makes those blocks materialize in the source DOM.
  for (let top = 0; top < maxScrollTop; top += step) {
    scrollContainer.scrollTop = top;
    await waitForFrame();
    await sleep(WARMUP_STEP_DELAY_MS);
  }
  scrollContainer.scrollTop = maxScrollTop;
  await waitForLayout();
  await sleep(WARMUP_STEP_DELAY_MS);
  scrollContainer.scrollTop = originalScrollTop;
  await waitForLayout();
  await sleep(WARMUP_STEP_DELAY_MS);
}

async function waitForImages(root: HTMLElement): Promise<void> {
  const images = Array.from(root.querySelectorAll("img"));
  await Promise.all(images.map((image) => {
    if (image.complete) return Promise.resolve();
    return new Promise<void>((resolve) => {
      image.addEventListener("load", () => resolve(), { once: true });
      image.addEventListener("error", () => resolve(), { once: true });
    });
  }));
}

function createExportRoot(width: number): HTMLElement {
  const root = document.createElement("div");
  root.className = "siyuan-hd-export-root";
  root.style.cssText = `
    position: fixed;
    left: 50%;
    top: 50%;
    width: ${width}px;
    pointer-events: none;
    opacity: 1;
    z-index: 2147483647;
    transform: translate3d(-50%, -50%, 0) scale(0.28);
    transform-origin: center center;
    visibility: visible;
    background: transparent;
    box-shadow: 0 18px 80px rgba(0, 0, 0, 0.24);
  `;
  document.body.appendChild(root);
  return root;
}

function disableLazyPaint(root: HTMLElement): void {
  const nodes = [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))];
  nodes.forEach((node) => {
    node.style.contentVisibility = "visible";
    node.style.contain = "none";
    node.style.containIntrinsicSize = "auto";
  });
}

function fallbackColorForProperty(property: string): string {
  if (property.includes("background")) return "transparent";
  if (property.includes("border")) return "rgba(128, 128, 128, 0.22)";
  if (property.includes("outline")) return "transparent";
  if (property.includes("shadow")) return "none";
  if (property === "caret-color") return "transparent";
  return "#222222";
}

function stripUnsupportedColorFunctions(root: HTMLElement): void {
  const colorProperties = [
    "color",
    "background-color",
    "background-image",
    "border-color",
    "border-top-color",
    "border-right-color",
    "border-bottom-color",
    "border-left-color",
    "outline-color",
    "text-decoration-color",
    "caret-color",
    "box-shadow",
    "text-shadow",
    "fill",
    "stroke"
  ];

  [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))].forEach((node) => {
    const computed = window.getComputedStyle(node);
    colorProperties.forEach((property) => {
      const value = computed.getPropertyValue(property);
      if (!value || !isUnsupportedColorValue(value)) return;
      node.style.setProperty(property, fallbackColorForProperty(property), "important");
    });
  });
}

function sanitizeClone(clone: HTMLElement): void {
  const removeSelectors = [
    ".protyle-gutters",
    ".protyle-icons",
    ".protyle-attr",
    ".protyle-action",
    ".protyle-util",
    ".protyle-hint",
    ".b3-tooltips",
    ".block__icons",
    ".layout-tab-bar",
    ".protyle-breadcrumb",
    ".protyle-scroll",
    ".fn__none",
    "[data-node-id] > .protyle-action",
    "[contenteditable] .protyle-cursor"
  ];

  clone.querySelectorAll(removeSelectors.join(",")).forEach((node) => node.remove());
  clone.querySelectorAll("[contenteditable]").forEach((node) => {
    node.removeAttribute("contenteditable");
    node.removeAttribute("spellcheck");
  });
  clone.querySelectorAll(".protyle-wysiwyg--select").forEach((node) => {
    node.classList.remove("protyle-wysiwyg--select");
  });
  disableLazyPaint(clone);
  stripUnsupportedColorFunctions(clone);
}

function applyPageBackground(shell: HTMLElement, background: ExportBackground): void {
  shell.style.backgroundColor = background.color;
  shell.style.backgroundImage = background.image;
  shell.style.backgroundPosition = background.position;
  shell.style.backgroundSize = background.size;
  shell.style.backgroundRepeat = background.repeat;
  shell.style.backgroundAttachment = background.attachment;
  shell.style.backgroundOrigin = background.origin;
  shell.style.backgroundClip = background.clip;
}

function createPageShell(
  width: number,
  height: number,
  title: string,
  page: number,
  total: number,
  background: ExportBackground
): HTMLElement {
  const shell = document.createElement("section");
  shell.className = "siyuan-hd-page";
  shell.style.width = `${width}px`;
  shell.style.height = `${height}px`;
  applyPageBackground(shell, background);
  shell.innerHTML = `
    <header class="siyuan-hd-page__header">
      <div>
        <div class="siyuan-hd-page__kicker">SiYuan Note</div>
        <h1></h1>
      </div>
      <div class="siyuan-hd-page__number">${page} / ${total}</div>
    </header>
    <main class="siyuan-hd-page__viewport">
      <div class="siyuan-hd-page__flow"></div>
    </main>
  `;
  shell.querySelector("h1")!.textContent = title || "SiYuan Note";
  return shell;
}

function getViewport(page: HTMLElement): HTMLElement {
  return page.querySelector(".siyuan-hd-page__viewport") as HTMLElement;
}

function getFlow(page: HTMLElement): HTMLElement {
  return page.querySelector(".siyuan-hd-page__flow") as HTMLElement;
}

function injectPageStyle(root: HTMLElement, fontStack: string): void {
  const style = document.createElement("style");
  style.textContent = `
    .siyuan-hd-page {
      --b3-theme-background: #f8f4e8;
      --b3-theme-surface: #ffffff;
      --b3-theme-on-background: #222222;
      --b3-theme-on-surface: #222222;
      --b3-theme-on-surface-light: #777777;
      --b3-theme-primary: #3575f0;
      --b3-border-color: rgba(128, 128, 128, 0.22);
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      padding: 52px 72px 38px;
      background-color: var(--b3-theme-background, #f8f4e8);
      color: var(--b3-theme-on-background, #222);
      font-family: ${fontStack};
      font-synthesis: none;
      text-rendering: geometricPrecision;
      -webkit-font-smoothing: antialiased;
    }
    .siyuan-hd-page__header {
      flex: 0 0 auto;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 32px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--b3-border-color, rgba(128, 128, 128, 0.22));
    }
    .siyuan-hd-page__header > div:first-child {
      min-width: 0;
      flex: 1 1 auto;
    }
    .siyuan-hd-page__kicker {
      display: block;
      margin: 0 0 8px;
      color: var(--b3-theme-primary, #3575f0);
      font-size: 18px;
      line-height: 1.1;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .siyuan-hd-page h1 {
      max-width: 1040px;
      margin: 0;
      font-size: 38px;
      line-height: 1.2;
      font-weight: 700;
    }
    .siyuan-hd-page__number {
      padding-top: 28px;
      color: var(--b3-theme-on-surface-light, #777);
      font-size: 22px;
      font-weight: 700;
      white-space: nowrap;
    }
    .siyuan-hd-page__viewport {
      position: relative;
      flex: 1 1 auto;
      overflow: hidden;
      padding: 28px 0 0;
      scrollbar-width: none;
    }
    .siyuan-hd-page__viewport::-webkit-scrollbar {
      display: none;
    }
    .siyuan-hd-page__flow {
      width: 100%;
      font-size: 24px;
      line-height: 1.78;
      font-family: ${fontStack};
      word-break: normal;
      overflow-wrap: break-word;
      content-visibility: visible !important;
      contain: none !important;
    }
    .siyuan-hd-page__flow * {
      font-family: inherit !important;
      content-visibility: visible !important;
      contain: none !important;
      contain-intrinsic-size: auto !important;
    }
    .siyuan-hd-page__flow img,
    .siyuan-hd-page__flow video {
      max-width: 100%;
      height: auto;
    }
`;
  root.appendChild(style);
}

function getVisibleContentHeight(viewport: HTMLElement): number {
  const style = window.getComputedStyle(viewport);
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
  return Math.max(viewport.clientHeight - paddingTop - paddingBottom, 1);
}

function makeOffsets(contentHeight: number, visibleHeight: number, overlap: number): number[] {
  if (contentHeight <= visibleHeight) return [0];

  const step = Math.max(visibleHeight - overlap, 1);
  const offsets = [0];
  while (offsets[offsets.length - 1] + visibleHeight < contentHeight) {
    offsets.push(Math.round(offsets[offsets.length - 1] + step));
  }
  return offsets;
}

function cleanupStaleExportRoots(activeRoot?: HTMLElement): void {
  document.querySelectorAll(".siyuan-hd-export-root").forEach((node) => {
    if (node === activeRoot) return;
    node.remove();
  });
}

function cleanupCaptureArtifacts(): void {
  document.querySelectorAll(".siyuan-hd-export-temp").forEach((node) => {
    node.remove();
  });
}

function downloadBlob(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function zipFilename(filenamePrefix: string): string {
  return `${filenamePrefix || "siyuan-note"}.zip`;
}

async function captureFullPageAsBlob(
  page: HTMLElement,
  width: number,
  height: number,
  pixelRatio: number,
  backgroundColor: string
): Promise<Blob> {
  const blob = await toBlob(page, {
    pixelRatio,
    cacheBust: true,
    backgroundColor,
    width,
    height,
    style: {
      width: `${width}px`,
      height: `${height}px`
    }
  });
  cleanupCaptureArtifacts();
  if (!blob) throw new Error("Failed to capture page image.");
  return blob;
}
function padIndex(index: number): string {
  return String(index).padStart(2, "0");
}

async function createCapturePage(
  page: HTMLElement,
  width: number,
  height: number,
  offset: number,
  pageNumber: number,
  totalPages: number
): Promise<void> {
  const pageNumberElement = page.querySelector(".siyuan-hd-page__number");
  if (pageNumberElement) pageNumberElement.textContent = `${pageNumber} / ${totalPages}`;
  page.style.width = `${width}px`;
  page.style.height = `${height}px`;
  const flow = getFlow(page);
  flow.style.marginTop = `-${offset}px`;
  stripUnsupportedColorFunctions(page);
  await waitForImages(page);
  await waitForStableLayout(page);
}

export async function exportPagedImages(options: PagedImageExportOptions): Promise<number> {
  const width = options.width ?? DEFAULT_WIDTH;
  const height = options.height ?? DEFAULT_HEIGHT;
  const overlap = options.overlap ?? DEFAULT_OVERLAP;
  const pixelRatio = options.pixelRatio ?? DEFAULT_PIXEL_RATIO;
  const background = resolveExportBackground(options.source);
  cleanupStaleExportRoots();
  const root = createExportRoot(width);

  try {
    await warmUpSourceRendering(options.source);
    const fontStack = await resolveExportFontStack();
    await waitForLayout();
    injectPageStyle(root, fontStack);
    const sourceClone = options.source.cloneNode(true) as HTMLElement;
    sanitizeClone(sourceClone);

    const measurePage = createPageShell(width, height, options.title, 1, 1, background);
    root.appendChild(measurePage);
    measurePage.style.visibility = "visible";
    getFlow(measurePage).appendChild(sourceClone);
    await waitForImages(measurePage);
    await waitForStableLayout(measurePage);

    const visibleHeight = getVisibleContentHeight(getViewport(measurePage));
    const contentHeight = getFlow(measurePage).scrollHeight;
    const offsets = makeOffsets(contentHeight, visibleHeight, overlap);

    const shouldZip = offsets.length > ZIP_DOWNLOAD_THRESHOLD;
    const zip = shouldZip ? new JSZip() : null;

    for (let i = 0; i < offsets.length; i += 1) {
      await createCapturePage(
        measurePage,
        width,
        height,
        offsets[i],
        i + 1,
        offsets.length
      );
      const blob = await captureFullPageAsBlob(measurePage, width, height, pixelRatio, background.color);
      const filename = `${options.filenamePrefix}-${padIndex(i + 1)}.png`;
      if (zip) {
        zip.file(filename, blob);
      } else {
        downloadBlob(blob, filename);
      }
      await waitForFrame();
    }

    if (zip) {
      const zipBlob = await zip.generateAsync({
        type: "blob",
        compression: "STORE",
        streamFiles: true
      });
      downloadBlob(zipBlob, zipFilename(options.filenamePrefix));
    }

    return offsets.length;  } finally {
    root.remove();
    cleanupStaleExportRoots();
    cleanupCaptureArtifacts();
  }
}








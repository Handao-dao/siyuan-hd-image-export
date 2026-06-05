import { Menu, Plugin, showMessage } from "siyuan";
import { exportPagedImages } from "./pagedImageExport";

const HD_EXPORT_ICON = `
<symbol id="iconHdImageExport" viewBox="0 0 32 32">
  <path d="M7 4h18a2 2 0 0 1 2 2v20a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v16.8l5.2-5.2a2 2 0 0 1 2.8 0l2.1 2.1 4.3-5.1a2 2 0 0 1 3 .1L25 15.4V6H7Zm18 20v-7.4l-2.1-2.5-4.2 5a2 2 0 0 1-3 .1l-2.1-2.1L7 25.7v.3h18ZM11.5 13a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z"/>
</symbol>`;

function findActiveProtyle(): HTMLElement | null {
  const selectors = [
    ".layout__wnd--active .protyle:not(.fn__none)",
    ".layout__wnd--active .protyle",
    ".protyle:not(.fn__none)"
  ];
  for (const selector of selectors) {
    const protyle = document.querySelector(selector);
    if (protyle instanceof HTMLElement && protyle.querySelector(".protyle-wysiwyg")) {
      return protyle;
    }
  }
  return null;
}

function getDocumentTitle(protyle: HTMLElement): string {
  const titleInput = protyle.querySelector(".protyle-title__input");
  const title = titleInput instanceof HTMLElement ? titleInput.textContent?.trim() : "";
  if (title) return title;

  const firstHeading = protyle.querySelector(".protyle-wysiwyg h1, .protyle-wysiwyg [data-subtype='h1']");
  const heading = firstHeading instanceof HTMLElement ? firstHeading.textContent?.trim() : "";
  return heading || "siyuan-note";
}

function getDocumentContent(protyle: HTMLElement): HTMLElement | null {
  const wysiwyg = protyle.querySelector(".protyle-wysiwyg");
  return wysiwyg instanceof HTMLElement ? wysiwyg : null;
}

function safeFilename(value: string): string {
  return value
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "siyuan-note";
}

export default class HdImageExportPlugin extends Plugin {
  private topBarElement?: HTMLElement;
  private statusBarElement?: HTMLElement;
  private exporting = false;
  private contentMenuEventBindThis = this.addContentMenuItem.bind(this);
  private blockIconEventBindThis = this.addBlockIconMenuItem.bind(this);

  onload() {
    this.addIcons(HD_EXPORT_ICON);

    this.addCommand({
      langKey: "exportHdImages",
      langText: "高清分段导出图片",
      hotkey: "",
      callback: () => {
        void this.exportCurrentDocument();
      }
    });

    this.protyleSlash = [
      {
        filter: ["高清分段导出图片", "导出图片", "hd image export"],
        html: "<div class='b3-list-item__first'>高清分段导出图片</div>",
        id: "siyuan-hd-image-export",
        callback: () => {
          void this.exportCurrentDocument();
        }
      }
    ];

    this.eventBus.on("open-menu-content", this.contentMenuEventBindThis);
    this.eventBus.on("click-blockicon", this.blockIconEventBindThis);
  }

  onLayoutReady() {
    // Top bar entries need the SiYuan layout to be ready; registering here
    // follows the official plugin sample and avoids silent missing buttons.
    this.topBarElement = this.addTopBar({
      icon: "iconHdImageExport",
      title: "高清分段导出图片",
      position: "right",
      callback: (event: MouseEvent) => {
        const menu = new Menu("siyuan-hd-image-export-menu");
        menu.addItem({
          icon: "iconHdImageExport",
          label: "高清分段导出当前文档",
          click: () => {
            void this.exportCurrentDocument();
          }
        });
        const rect = this.topBarElement?.getBoundingClientRect();
        menu.open({
          x: rect?.left ?? event.clientX,
          y: rect?.bottom ?? event.clientY,
          isLeft: true
        });
      }
    });

    this.statusBarElement = this.addStatusBar({
      element: this.createStatusBarButton(),
      position: "right"
    });

    showMessage("高清分段图片导出已加载：可点击底部“高清导出”或正文右键使用", 5000);
  }

  onunload() {
    this.eventBus.off("open-menu-content", this.contentMenuEventBindThis);
    this.eventBus.off("click-blockicon", this.blockIconEventBindThis);
    this.topBarElement?.remove();
    this.statusBarElement?.remove();
  }

  private addContentMenuItem({ detail }: any) {
    detail.menu.addItem({
      icon: "iconHdImageExport",
      label: "高清分段导出当前文档",
      click: () => {
        void this.exportCurrentDocument();
      }
    });
  }

  private addBlockIconMenuItem({ detail }: any) {
    detail.menu.addItem({
      icon: "iconHdImageExport",
      label: "高清分段导出当前文档",
      click: () => {
        void this.exportCurrentDocument();
      }
    });
  }

  private createStatusBarButton(): HTMLElement {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "高清导出";
    button.title = "高清分段导出当前文档";
    button.className = "toolbar__item";
    button.style.padding = "0 8px";
    button.style.fontSize = "12px";
    button.style.cursor = "pointer";
    button.addEventListener("click", () => {
      void this.exportCurrentDocument();
    });
    return button;
  }

  private async exportCurrentDocument(): Promise<void> {
    if (this.exporting) {
      showMessage("正在导出，请稍候");
      return;
    }

    const protyle = findActiveProtyle();
    const content = protyle ? getDocumentContent(protyle) : null;
    if (!protyle || !content) {
      showMessage("未找到当前文档，请先打开一个文档后再导出");
      return;
    }

    this.exporting = true;
    this.topBarElement?.classList.add("b3-menu__item--disabled");

    try {
      const title = getDocumentTitle(protyle);
      showMessage("开始高清分段导出图片");
      const count = await exportPagedImages({
        source: content,
        title,
        filenamePrefix: safeFilename(title),
        width: 1440,
        height: 1920,
        overlap: 120,
        pixelRatio: 1
      });
      showMessage(`已导出 ${count} 张图片`);
    } catch (error) {
      console.error(error);
      const message = error instanceof Error ? error.message : String(error);
      showMessage(`导出失败：${message || "请确认图片已加载完成，或缩小文档后重试"}`, 7000, "error");
    } finally {
      this.exporting = false;
      this.topBarElement?.classList.remove("b3-menu__item--disabled");
    }
  }
}

import { getString } from "../utils/locale";
import { getPref } from "../utils/prefs";
import {
  ApiError,
  AttachMode,
  createTask,
  downloadArtifactBytes,
  downloadArtifactText,
  getTask,
  MODE_TO_ARTIFACT_KEY,
  normalizeServerUrl,
  OcrMode,
  PdfTranslationMode,
  TaskRecord,
  TranslationMode,
} from "./apiClient";

const POLL_INTERVAL_MS = 1500;
const MAX_POLL_DURATION_MS = 2 * 60 * 60 * 1000; // 2 hours for long books
const MAX_CONSECUTIVE_POLL_ERRORS = 5;
const MAX_NOTE_MARKDOWN_CHARS = 25000;
const HBTRANS_TITLE_PREFIX = "[HBTrans";

export interface PluginPrefsSnapshot {
  serverUrl: string;
  apiToken: string;
  defaultMode: PdfTranslationMode;
  targetLang: string;
  skipReferences: boolean;
  ocrMode: OcrMode;
  attachMode: AttachMode;
  linkDir: string;
  autoOpen: boolean;
  autoTag: string;
  attachNote: boolean;
}

interface TranslationTarget {
  attachment: Zotero.Item;
  parentItem?: Zotero.Item;
  displayTitle: string;
  filePath: string;
}

const VALID_PDF_MODES: readonly PdfTranslationMode[] = [
  "fixed",
  "reflow_bilingual",
  "bilingual_side",
  "reflow_translated",
];

const VALID_OCR_MODES: readonly OcrMode[] = ["auto", "ocr", "txt"];
const VALID_ATTACH_MODES: readonly AttachMode[] = ["import", "link"];

export function getPluginPrefs(): PluginPrefsSnapshot {
  const rawMode = String(getPref("defaultMode") || "fixed");
  const defaultMode: PdfTranslationMode = VALID_PDF_MODES.includes(
    rawMode as PdfTranslationMode,
  )
    ? (rawMode as PdfTranslationMode)
    : "fixed";

  const rawOcr = String(getPref("ocrMode") || "auto");
  const ocrMode: OcrMode = VALID_OCR_MODES.includes(rawOcr as OcrMode)
    ? (rawOcr as OcrMode)
    : "auto";

  const rawAttach = String(getPref("attachMode") || "import");
  const attachMode: AttachMode = VALID_ATTACH_MODES.includes(
    rawAttach as AttachMode,
  )
    ? (rawAttach as AttachMode)
    : "import";

  return {
    serverUrl: normalizeServerUrl(String(getPref("serverUrl") || "")),
    apiToken: String(getPref("apiToken") || "").trim(),
    defaultMode,
    targetLang:
      String(getPref("targetLang") || "简体中文").trim() || "简体中文",
    skipReferences: Boolean(getPref("skipReferences") ?? true),
    ocrMode,
    attachMode,
    linkDir: String(getPref("linkDir") || "").trim(),
    autoOpen: Boolean(getPref("autoOpen") ?? true),
    autoTag: String(getPref("autoTag") ?? "HBTrans已翻译").trim(),
    attachNote: Boolean(getPref("attachNote") ?? false),
  };
}

function getModeShortLabel(mode: PdfTranslationMode): string {
  switch (mode) {
    case "fixed":
      return getString("mode-fixed-short");
    case "reflow_bilingual":
      return getString("mode-reflow-bilingual-short");
    case "bilingual_side":
      return getString("mode-bilingual-side-short");
    case "reflow_translated":
      return getString("mode-reflow-translated-short");
  }
}

function isHBTransOutputAttachment(att: Zotero.Item): boolean {
  const title = String(att.getField("title") || "");
  if (title.startsWith(HBTRANS_TITLE_PREFIX)) {
    return true;
  }
  const path = att.attachmentPath || "";
  return /_HBTrans_[a-z_]+\.pdf$/i.test(path);
}

function truncateTitle(title: string, maxLen = 42): string {
  const clean = title.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function sanitizeFileStem(name: string): string {
  const withoutExt = name.replace(/\.pdf$/i, "");
  const noCtrl = Array.from(withoutExt)
    .map((ch) => (ch.charCodeAt(0) < 32 ? "_" : ch))
    .join("");
  const cleaned = noCtrl
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "translated").slice(0, 96);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatErrorMessage(err: unknown, serverUrl: string): string {
  if (err instanceof ApiError) {
    if (err.code === "offline") {
      return getString("err-offline", { args: { url: serverUrl } });
    }
    if (err.code === "unauthorized") {
      return getString("err-unauthorized");
    }
    return getString("err-server", {
      args: {
        status: err.status ?? 0,
        detail: err.detail || err.message,
      },
    });
  }
  return err instanceof Error ? err.message : String(err);
}

function formatTaskStage(task: TaskRecord): string {
  const progress = Math.max(0, Math.min(100, Math.round(task.progress || 0)));
  switch (task.status) {
    case "queued":
      return getString("status-queued", { args: { progress } });
    case "parsing":
      return getString("status-parsing", { args: { progress } });
    case "glossary":
      return getString("status-glossary", { args: { progress } });
    case "translating":
      return getString("status-translating", { args: { progress } });
    case "rendering":
      return getString("status-rendering", { args: { progress } });
    case "completed":
      return getString("status-completed");
    case "cancelled":
      return getString("status-cancelled");
    case "failed":
      return getString("status-failed", {
        args: { error: task.error || "Unknown error" },
      });
  }
}

async function resolvePdfAttachmentForRegularItem(
  item: Zotero.Item,
): Promise<Zotero.Item | null> {
  const bestAttachments = await item.getBestAttachments();
  const bestPdfs = bestAttachments.filter((att) => att.isPDFAttachment());

  const originalBest = bestPdfs.find((att) => !isHBTransOutputAttachment(att));
  if (originalBest) {
    return originalBest;
  }

  // Fallback: inspect all child attachments in case getBestAttachments picked an HBTrans PDF first
  const childIDs = item.getAttachments();
  if (childIDs.length > 0) {
    const allChildren = Zotero.Items.get(childIDs).filter((att) =>
      att.isPDFAttachment(),
    );
    const originalChild = allChildren.find(
      (att) => !isHBTransOutputAttachment(att),
    );
    if (originalChild) {
      return originalChild;
    }
    if (allChildren.length > 0) {
      return allChildren[0];
    }
  }

  return bestPdfs[0] || null;
}

async function resolveTargets(
  items: Zotero.Item[],
): Promise<{ targets: TranslationTarget[]; missingFiles: string[] }> {
  const targets: TranslationTarget[] = [];
  const missingFiles: string[] = [];
  const seenAttachmentIds = new Set<number>();

  for (const item of items) {
    let attachment: Zotero.Item | null;
    let parentItem: Zotero.Item | undefined;

    if (item.isAttachment()) {
      if (!item.isPDFAttachment()) {
        continue;
      }
      attachment = item;
      parentItem = item.parentItem;
    } else if (item.isRegularItem()) {
      attachment = await resolvePdfAttachmentForRegularItem(item);
      parentItem = item;
    } else {
      continue;
    }

    if (!attachment || seenAttachmentIds.has(attachment.id)) {
      continue;
    }
    seenAttachmentIds.add(attachment.id);

    const filePath = await attachment.getFilePathAsync();
    if (!filePath) {
      missingFiles.push(String(attachment.getField("title") || attachment.key));
      continue;
    }

    const exists = await IOUtils.exists(filePath);
    if (!exists) {
      missingFiles.push(filePath);
      continue;
    }

    const parentTitle = parentItem
      ? String(parentItem.getField("title") || "").trim()
      : "";
    const attachmentTitle = String(attachment.getField("title") || "").trim();
    const displayTitle =
      parentTitle || attachmentTitle || PathUtils.filename(filePath);

    targets.push({
      attachment,
      parentItem,
      displayTitle,
      filePath,
    });
  }

  return { targets, missingFiles };
}

async function moveFileSafe(srcPath: string, destPath: string): Promise<void> {
  try {
    await IOUtils.move(srcPath, destPath);
  } catch {
    // Fallback for cross-drive moves on Windows (e.g., C:\Temp -> D:\Papers)
    await IOUtils.copy(srcPath, destPath);
    await IOUtils.remove(srcPath, { ignoreAbsent: true });
  }
}

async function getUniqueFilePath(
  dir: string,
  stem: string,
  ext: string,
): Promise<string> {
  let candidate = PathUtils.join(dir, `${stem}${ext}`);
  if (!(await IOUtils.exists(candidate))) {
    return candidate;
  }
  for (let i = 1; i <= 999; i++) {
    candidate = PathUtils.join(dir, `${stem}_${i}${ext}`);
    if (!(await IOUtils.exists(candidate))) {
      return candidate;
    }
  }
  return PathUtils.join(dir, `${stem}_${Date.now()}${ext}`);
}

function buildSummaryNoteHtml(
  displayTitle: string,
  mode: PdfTranslationMode,
  task: TaskRecord,
  markdownText: string | null,
): string {
  const modeLabel = getModeShortLabel(mode);
  const elapsed =
    typeof task.elapsed_sec === "number"
      ? `${task.elapsed_sec.toFixed(1)}s`
      : "-";

  const sections: string[] = [];
  sections.push(
    `<h2>${escapeHtml(getString("note-title"))} — ${escapeHtml(displayTitle)}</h2>`,
  );
  sections.push(
    `<p>` +
      `<strong>${escapeHtml(getString("note-meta-mode"))}:</strong> ${escapeHtml(modeLabel)} (${escapeHtml(mode)}) | ` +
      `<strong>${escapeHtml(getString("note-meta-lang"))}:</strong> ${escapeHtml(task.target_lang || "")} | ` +
      `<strong>${escapeHtml(getString("note-meta-elapsed"))}:</strong> ${escapeHtml(elapsed)}` +
      `</p>`,
  );

  const glossaryEntries = Object.entries(task.glossary || {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  if (glossaryEntries.length > 0) {
    sections.push(
      `<h3>${escapeHtml(
        getString("note-glossary-heading", {
          args: { count: glossaryEntries.length },
        }),
      )}</h3>`,
    );
    const rows = glossaryEntries
      .map(
        ([src, dst]) =>
          `<tr><td>${escapeHtml(src)}</td><td>${escapeHtml(dst)}</td></tr>`,
      )
      .join("");
    sections.push(
      `<table><thead><tr><th>${escapeHtml(getString("note-glossary-source"))}</th><th>${escapeHtml(getString("note-glossary-target"))}</th></tr></thead><tbody>${rows}</tbody></table>`,
    );
  }

  if (markdownText && markdownText.trim()) {
    const trimmed =
      markdownText.length > MAX_NOTE_MARKDOWN_CHARS
        ? `${markdownText.slice(0, MAX_NOTE_MARKDOWN_CHARS)}\n\n... [truncated]`
        : markdownText;
    sections.push(`<h3>${escapeHtml(getString("note-markdown-heading"))}</h3>`);
    const paragraphs = trimmed
      .split(/\r?\n\r?\n+/)
      .map((block) => block.trim())
      .filter(Boolean)
      .map((block) => `<p>${escapeHtml(block).replace(/\r?\n/g, "<br/>")}</p>`)
      .join("");
    sections.push(paragraphs);
  }

  return `<div data-schema-version="9">${sections.join("\n")}</div>`;
}

async function attachSummaryNote(
  target: TranslationTarget,
  mode: PdfTranslationMode,
  task: TaskRecord,
  prefs: PluginPrefsSnapshot,
): Promise<void> {
  let markdownText: string | null = null;
  const mdKey = task.artifacts?.["markdown_translated"]
    ? "markdown_translated"
    : task.artifacts?.["markdown_bilingual"]
      ? "markdown_bilingual"
      : null;

  if (mdKey) {
    try {
      markdownText = await downloadArtifactText(
        prefs.serverUrl,
        prefs.apiToken,
        task.task_id,
        mdKey,
      );
    } catch (err) {
      ztoolkit.log("Failed to download markdown artifact for note:", err);
    }
  }

  const hasGlossary = Object.keys(task.glossary || {}).length > 0;
  if (!hasGlossary && !markdownText) {
    return;
  }

  const note = new Zotero.Item("note");
  note.libraryID = (target.parentItem ?? target.attachment).libraryID;
  if (target.parentItem) {
    note.parentItemID = target.parentItem.id;
  } else {
    note.setCollections(target.attachment.getCollections());
  }
  note.setNote(
    buildSummaryNoteHtml(target.displayTitle, mode, task, markdownText),
  );
  await note.saveTx();
}

async function pollTaskUntilTerminal(
  prefs: PluginPrefsSnapshot,
  taskId: string,
  onProgress: (task: TaskRecord) => void,
): Promise<TaskRecord> {
  const startTime = Date.now();
  let consecutiveErrors = 0;

  while (addon.data.alive) {
    if (Date.now() - startTime > MAX_POLL_DURATION_MS) {
      throw new Error(getString("err-timeout"));
    }

    await Zotero.Promise.delay(POLL_INTERVAL_MS);
    if (!addon.data.alive) {
      throw new Error(getString("status-cancelled"));
    }

    let task: TaskRecord;
    try {
      task = await getTask(prefs.serverUrl, prefs.apiToken, taskId);
      consecutiveErrors = 0;
    } catch (err) {
      // Do not retry auth errors; retry transient network hiccups up to limit
      if (err instanceof ApiError && err.code === "unauthorized") {
        throw err;
      }
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        throw err;
      }
      continue;
    }

    onProgress(task);

    if (
      task.status === "completed" ||
      task.status === "failed" ||
      task.status === "cancelled"
    ) {
      return task;
    }
  }

  throw new Error(getString("status-cancelled"));
}

async function translateSingleTarget(
  target: TranslationTarget,
  mode: PdfTranslationMode,
  prefs: PluginPrefsSnapshot,
  onUpdate: (statusText: string, progress: number) => void,
): Promise<Zotero.Item> {
  onUpdate(getString("status-uploading"), 5);

  const fileBytes = await IOUtils.read(target.filePath);
  const originalFilename = PathUtils.filename(target.filePath);
  const modes: TranslationMode[] = prefs.attachNote
    ? [mode, "markdown"]
    : [mode];

  const created = await createTask(prefs.serverUrl, prefs.apiToken, {
    filename: originalFilename,
    fileBytes,
    modes,
    targetLang: prefs.targetLang,
    skipReferences: prefs.skipReferences,
    ocrMode: prefs.ocrMode,
    autoGlossary: true,
    sourceMeta: {
      itemKey: target.parentItem?.key || target.attachment.key,
      attachmentKey: target.attachment.key,
      title: target.displayTitle,
      mode,
    },
  });

  onUpdate(formatTaskStage(created), Math.max(8, created.progress || 8));

  const finalTask = await pollTaskUntilTerminal(
    prefs,
    created.task_id,
    (task) => {
      const pct = Math.max(10, Math.min(95, Math.round(task.progress || 10)));
      onUpdate(formatTaskStage(task), pct);
    },
  );

  if (finalTask.status === "cancelled") {
    throw new Error(getString("status-cancelled"));
  }
  if (finalTask.status === "failed") {
    throw new Error(finalTask.error || "Translation failed on server");
  }

  const artifactKey = MODE_TO_ARTIFACT_KEY[mode];
  if (!finalTask.artifacts || !finalTask.artifacts[artifactKey]) {
    throw new Error(
      getString("err-missing-artifact", { args: { artifact: artifactKey } }),
    );
  }

  onUpdate(getString("status-downloading"), 96);

  const pdfBytes = await downloadArtifactBytes(
    prefs.serverUrl,
    prefs.apiToken,
    finalTask.task_id,
    artifactKey,
  );

  const fileStem = `${sanitizeFileStem(originalFilename)}_HBTrans_${mode}`;
  const modeShort = getModeShortLabel(mode);
  const attachmentTitle = `[HBTrans·${modeShort}] ${target.displayTitle}`;

  const tempDir = PathUtils.join(
    Zotero.getTempDirectory().path,
    "hbtrans",
    finalTask.task_id,
  );
  await IOUtils.makeDirectory(tempDir, {
    ignoreExisting: true,
    createAncestors: true,
  });
  const tempPdfPath = PathUtils.join(tempDir, `${fileStem}.pdf`);

  let newAttachment: Zotero.Item;
  try {
    await IOUtils.write(tempPdfPath, pdfBytes);

    if (prefs.attachMode === "link") {
      const destDir =
        prefs.linkDir ||
        PathUtils.parent(target.filePath) ||
        PathUtils.join(
          Zotero.getZoteroDirectory().path,
          "hbtrans-translations",
        );
      await IOUtils.makeDirectory(destDir, {
        ignoreExisting: true,
        createAncestors: true,
      });
      const destPath = await getUniqueFilePath(destDir, fileStem, ".pdf");
      await moveFileSafe(tempPdfPath, destPath);

      const linkOpts: Parameters<typeof Zotero.Attachments.linkFromFile>[0] = {
        file: destPath,
        title: attachmentTitle,
        contentType: "application/pdf",
      };
      if (target.parentItem) {
        linkOpts.parentItemID = target.parentItem.id;
      } else {
        linkOpts.collections = target.attachment.getCollections();
      }
      newAttachment = await Zotero.Attachments.linkFromFile(linkOpts);
    } else {
      const importOpts: Parameters<
        typeof Zotero.Attachments.importFromFile
      >[0] = {
        file: tempPdfPath,
        title: attachmentTitle,
        contentType: "application/pdf",
      };
      if (target.parentItem) {
        importOpts.parentItemID = target.parentItem.id;
      } else {
        importOpts.libraryID = target.attachment.libraryID;
        importOpts.collections = target.attachment.getCollections();
      }
      newAttachment = await Zotero.Attachments.importFromFile(importOpts);
    }
  } finally {
    await IOUtils.remove(tempDir, {
      recursive: true,
      ignoreAbsent: true,
    }).catch(() => undefined);
  }

  if (prefs.autoTag) {
    try {
      const tagTarget = target.parentItem ?? newAttachment;
      tagTarget.addTag(prefs.autoTag, 0);
      await tagTarget.saveTx();
    } catch (err) {
      ztoolkit.log("Failed to add autoTag:", err);
    }
  }

  if (prefs.attachNote) {
    try {
      await attachSummaryNote(target, mode, finalTask, prefs);
    } catch (err) {
      ztoolkit.log("Failed to attach summary note:", err);
    }
  }

  return newAttachment;
}

export async function translateItems(
  items: Zotero.Item[],
  requestedMode?: PdfTranslationMode,
): Promise<void> {
  const prefs = getPluginPrefs();
  const mode = requestedMode || prefs.defaultMode;
  const modeShort = getModeShortLabel(mode);

  const selectedItems =
    items && items.length > 0
      ? items
      : Zotero.getActiveZoteroPane()?.getSelectedItems() || [];

  const { targets, missingFiles } = await resolveTargets(selectedItems);

  if (targets.length === 0) {
    const errText =
      missingFiles.length > 0
        ? getString("err-file-missing", { args: { path: missingFiles[0] } })
        : getString("err-no-pdf");
    new ztoolkit.ProgressWindow(getString("progress-header"), {
      closeOnClick: true,
      closeTime: 8000,
    })
      .createLine({
        text: errText,
        type: "fail",
        progress: 100,
      })
      .show();
    return;
  }

  const popupWin = new ztoolkit.ProgressWindow(getString("progress-header"), {
    closeOnClick: true,
    closeTime: -1,
  });

  targets.forEach((target) => {
    popupWin.createLine({
      text: `[${modeShort}] ${truncateTitle(target.displayTitle)} — ${getString("status-queued", { args: { progress: 0 } })}`,
      type: "default",
      progress: 0,
    });
  });
  popupWin.show();

  let succeeded = 0;
  let failed = 0;
  let openedFirst = false;

  for (let idx = 0; idx < targets.length; idx++) {
    const target = targets[idx];
    const shortTitle = truncateTitle(target.displayTitle);

    try {
      const newAttachment = await translateSingleTarget(
        target,
        mode,
        prefs,
        (statusText, progress) => {
          popupWin.changeLine({
            idx,
            text: `[${modeShort}] ${shortTitle} — ${statusText}`,
            progress,
          });
        },
      );

      succeeded += 1;
      popupWin.changeLine({
        idx,
        type: "success",
        text: `[${modeShort}] ${shortTitle} — ${getString("status-completed")}`,
        progress: 100,
      });

      if (prefs.autoOpen && !openedFirst) {
        openedFirst = true;
        try {
          await Zotero.Reader.open(newAttachment.id);
        } catch (openErr) {
          ztoolkit.log("Failed to auto-open translated PDF:", openErr);
        }
      }
    } catch (err) {
      failed += 1;
      const errText = formatErrorMessage(err, prefs.serverUrl);
      ztoolkit.log(`Translation failed for ${target.displayTitle}:`, err);
      popupWin.changeLine({
        idx,
        type: "fail",
        text: `[${modeShort}] ${shortTitle} — ${getString("status-failed", { args: { error: errText } })}`,
        progress: 100,
      });
    }
  }

  if (targets.length > 1) {
    const summary =
      failed === 0
        ? getString("progress-batch-done", {
            args: { success: succeeded, total: targets.length },
          })
        : getString("progress-batch-partial", {
            args: { success: succeeded, total: targets.length, failed },
          });
    popupWin.changeHeadline(summary);
  }

  popupWin.startCloseTimer(failed > 0 ? 15000 : 8000);
}

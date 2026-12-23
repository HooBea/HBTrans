import { config } from "../../package.json";
import { getString } from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import { isWindowAlive } from "../utils/window";
import { ApiError, normalizeServerUrl, testConnection } from "./apiClient";

const ID_PREFIX = `zotero-prefpane-${config.addonRef}`;

function el<T extends Element = HTMLElement>(
  doc: Document,
  suffix: string,
): T | null {
  return doc.querySelector<T>(`#${ID_PREFIX}-${suffix}`);
}

export function registerPrefsScripts(win: Window): void {
  addon.data.prefs = { window: win };
  bindPrefEvents(win);
  syncLinkDirVisibility(win.document);
}

function syncLinkDirVisibility(doc: Document): void {
  const attachModeEl = el<XULMenuListElement>(doc, "attachMode");
  const linkDirLabel = el<HTMLElement>(doc, "linkDirLabel");
  const linkDirRow = el<HTMLElement>(doc, "linkDirRow");

  const currentMode = attachModeEl?.value || getPref("attachMode") || "import";
  const showLinkDir = currentMode === "link";
  const display = showLinkDir ? "" : "none";

  if (linkDirLabel) {
    linkDirLabel.style.display = display;
  }
  if (linkDirRow) {
    linkDirRow.style.display = showLinkDir ? "flex" : "none";
  }
}

function setStatusText(
  doc: Document,
  text: string,
  tone: "neutral" | "success" | "warning" | "error",
): void {
  const statusEl = el<HTMLElement>(doc, "connectionStatus");
  if (!statusEl) return;

  statusEl.textContent = text;
  switch (tone) {
    case "success":
      statusEl.style.color = "#15803d";
      break;
    case "warning":
      statusEl.style.color = "#b45309";
      break;
    case "error":
      statusEl.style.color = "#dc2626";
      break;
    default:
      statusEl.style.color = "";
      break;
  }
}

function formatApiError(err: unknown, serverUrl: string): string {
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

function syncVisibility(doc: Document): void {
  const serverUrlInput = el<HTMLInputElement>(doc, "serverUrl");
  const apiTokenInput = el<HTMLInputElement>(doc, "apiToken");
  if (serverUrlInput) {
    serverUrlInput.value = normalizeServerUrl(
      String(getPref("serverUrl") || serverUrlInput.value || ""),
    );
  }
  if (apiTokenInput && !apiTokenInput.value) {
    apiTokenInput.value = String(getPref("apiToken") || "");
  }
}

function bindPrefEvents(win: Window): void {
  const doc = win.document;

  // Zotero core already writes `preference`-bound inputs on every keystroke;
  // normalize the URL on commit so a stored value never loses its scheme and
  // the translation flow cannot silently fall back to the 127.0.0.1 default.
  const serverUrlInput = el<HTMLInputElement>(doc, "serverUrl");
  if (serverUrlInput) {
    serverUrlInput.addEventListener("change", () => {
      const value = normalizeServerUrl(serverUrlInput.value);
      serverUrlInput.value = value;
      setPref("serverUrl", value);
    });
  }

  const apiTokenInput = el<HTMLInputElement>(doc, "apiToken");
  if (apiTokenInput) {
    apiTokenInput.addEventListener("change", () => {
      apiTokenInput.value = apiTokenInput.value.trim();
      setPref("apiToken", apiTokenInput.value);
    });
  }
  syncVisibility(doc);

  const toggleBtn = el<HTMLButtonElement>(doc, "toggleToken");
  if (toggleBtn && apiTokenInput) {
    toggleBtn.addEventListener("click", () => {
      const showing = apiTokenInput.type === "text";
      apiTokenInput.type = showing ? "password" : "text";
      toggleBtn.textContent = showing
        ? getString("pref-token-show-label")
        : getString("pref-token-hide-label");
    });
  }

  const attachModeEl = el<XULMenuListElement>(doc, "attachMode");
  if (attachModeEl) {
    attachModeEl.addEventListener("command", () => {
      syncLinkDirVisibility(doc);
    });
  }

  const browseBtn = el<HTMLButtonElement>(doc, "browseLinkDir");
  const linkDirInput = el<HTMLInputElement>(doc, "linkDir");
  if (browseBtn && linkDirInput) {
    browseBtn.addEventListener("click", async () => {
      try {
        const selected = await new ztoolkit.FilePicker(
          getString("folder-picker-title"),
          "folder",
        ).open();
        if (selected && typeof selected === "string" && isWindowAlive(win)) {
          linkDirInput.value = selected;
          setPref("linkDir", selected);
        }
      } catch (err) {
        ztoolkit.log("Failed to pick link folder:", err);
      }
    });
  }

  const testBtn = el<HTMLButtonElement>(doc, "testConnection");
  if (testBtn) {
    testBtn.addEventListener("click", () => {
      void handleTestConnection(win, testBtn);
    });
  }
}

async function handleTestConnection(
  win: Window,
  testBtn: HTMLButtonElement,
): Promise<void> {
  const doc = win.document;
  const serverUrlInput = el<HTMLInputElement>(doc, "serverUrl");
  const apiTokenInput = el<HTMLInputElement>(doc, "apiToken");

  // Prefer the value currently in the input, but fall back to the persisted
  // preference if the field is empty (e.g. the pane has not synced yet).
  const typedUrl = (serverUrlInput?.value || "").trim();
  const rawUrl = typedUrl || String(getPref("serverUrl") || "");
  const serverUrl = normalizeServerUrl(rawUrl);
  const typedToken = (apiTokenInput?.value || "").trim();
  const apiToken = typedToken || String(getPref("apiToken") || "").trim();

  // Persist what the user is testing so the translation flow uses the same
  // endpoint instead of silently falling back to 127.0.0.1.
  setPref("serverUrl", serverUrl);
  if (serverUrlInput) {
    serverUrlInput.value = serverUrl;
  }
  if (apiToken) {
    setPref("apiToken", apiToken);
  }

  testBtn.disabled = true;
  setStatusText(
    doc,
    getString("test-conn-testing", { args: { url: serverUrl } }),
    "neutral",
  );

  try {
    const result = await testConnection(serverUrl, apiToken);
    if (!isWindowAlive(win)) return;

    const { health, authStatus } = result;
    const gpuLabel =
      health.gpu_available && health.gpu_name
        ? health.gpu_name
        : getString("test-conn-gpu-cpu");
    const modelLabel = result.config?.model || health.default_model || "-";

    let authLabel: string;
    let tone: "success" | "warning" = "success";
    switch (authStatus) {
      case "ok":
        authLabel = getString("test-conn-auth-ok");
        break;
      case "missing":
        authLabel = getString("test-conn-auth-missing");
        tone = "warning";
        break;
      case "invalid":
        authLabel = getString("test-conn-auth-failed");
        tone = "warning";
        break;
      default:
        authLabel = getString("test-conn-auth-none");
        break;
    }

    const message = getString("test-conn-ok", {
      args: {
        version: health.version || "1.0.0",
        gpu: gpuLabel,
        model: modelLabel,
        running: health.queue_running ?? 0,
        pending: health.queue_pending ?? 0,
        auth: authLabel,
      },
    });
    setStatusText(doc, message, tone);
  } catch (err) {
    if (!isWindowAlive(win)) return;
    const errText = formatApiError(err, serverUrl);
    setStatusText(
      doc,
      getString("test-conn-failed", { args: { error: errText } }),
      "error",
    );
  } finally {
    if (isWindowAlive(win)) {
      testBtn.disabled = false;
    }
  }
}

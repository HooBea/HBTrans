import { assert } from "chai";
import { config } from "../package.json";

describe("HBTrans Zotero Plugin", function () {
  it("should initialize Zotero.HBTrans cleanly", function () {
    const plugin = Zotero[config.addonInstance];
    assert.isDefined(plugin, "Zotero.HBTrans should be defined");
    assert.isTrue(plugin.data.initialized, "Plugin should be initialized");
    assert.isTrue(plugin.data.alive, "Plugin should be alive");
    assert.equal(plugin.data.config.addonID, "hbtrans@hbtrans.app");
    assert.equal(plugin.data.config.addonRef, "hbtrans");
    assert.equal(plugin.data.config.prefsPrefix, "extensions.zotero.hbtrans");
  });

  it("should expose all default preferences", function () {
    const prefix = config.prefsPrefix;
    assert.equal(
      Zotero.Prefs.get(`${prefix}.serverUrl`, true),
      "http://127.0.0.1:18765",
    );
    assert.equal(Zotero.Prefs.get(`${prefix}.apiToken`, true), "");
    assert.equal(Zotero.Prefs.get(`${prefix}.defaultMode`, true), "fixed");
    assert.equal(Zotero.Prefs.get(`${prefix}.targetLang`, true), "简体中文");
    assert.equal(Zotero.Prefs.get(`${prefix}.skipReferences`, true), true);
    assert.equal(Zotero.Prefs.get(`${prefix}.ocrMode`, true), "auto");
    assert.equal(Zotero.Prefs.get(`${prefix}.attachMode`, true), "import");
    assert.equal(Zotero.Prefs.get(`${prefix}.linkDir`, true), "");
    assert.equal(Zotero.Prefs.get(`${prefix}.autoOpen`, true), true);
    assert.equal(Zotero.Prefs.get(`${prefix}.autoTag`, true), "HBTrans已翻译");
    assert.equal(Zotero.Prefs.get(`${prefix}.attachNote`, true), false);

    const plugin = Zotero[config.addonInstance];
    const snapshot = plugin.api.getPluginPrefs();
    assert.equal(snapshot.serverUrl, "http://127.0.0.1:18765");
    assert.equal(snapshot.defaultMode, "fixed");
    assert.equal(snapshot.ocrMode, "auto");
    assert.equal(snapshot.attachMode, "import");
  });

  it("should register item context menu without error", function () {
    const plugin = Zotero[config.addonInstance];
    assert.isArray(plugin.data.registeredMenuIDs);
    assert.isAbove(
      plugin.data.registeredMenuIDs.length,
      0,
      "At least one menu should be registered",
    );
    assert.isTrue(
      plugin.data.registeredMenuIDs.some((id: string) =>
        id.endsWith(`${config.addonRef}-itemmenu-translate`),
      ),
      `Expected registeredMenuIDs (${JSON.stringify(plugin.data.registeredMenuIDs)}) to contain hbtrans-itemmenu-translate`,
    );
  });

  it("should preserve submenu <menupopup> after Fluent localization and expand all 6 items", async function () {
    this.timeout(15000);
    const win = Zotero.getMainWindow();
    const doc = win.document;
    const zp = win.ZoteroPane;

    const item = new Zotero.Item("journalArticle");
    item.setField("title", "HBTrans Submenu Regression Paper");
    await item.saveTx();

    try {
      await zp.selectItem(item.id);
      await Zotero.Promise.delay(200);
      await zp.buildItemContextMenu();

      const itemMenu = doc.getElementById("zotero-itemmenu") as XUL.MenuPopup;
      itemMenu.openPopupAtScreen(200, 200, true);
      await Zotero.Promise.delay(350);

      const hbMenu = Array.from(
        itemMenu.querySelectorAll(".zotero-custom-menu-item"),
      ).find(
        (el) =>
          el.tagName.toLowerCase() === "menu" &&
          el.getAttribute("data-l10n-id") === `${config.addonRef}-menu-root`,
      ) as XUL.Menu | undefined;
      assert.isDefined(hbMenu, "HBTrans <menu> element must exist in itemmenu");
      assert.isFalse(hbMenu!.hidden, "HBTrans submenu must be visible");
      assert.isNotEmpty(
        hbMenu!.getAttribute("label"),
        "HBTrans submenu must have a localized label",
      );

      const subPopup = hbMenu!.querySelector(
        ":scope > menupopup",
      ) as XUL.MenuPopup | null;
      assert.isNotNull(
        subPopup,
        "Submenu <menupopup> must NOT be clobbered by Fluent textContent",
      );

      subPopup!.openPopup(hbMenu!, "end_before", 0, 0, false, false);
      await Zotero.Promise.delay(400);

      const children = Array.from(subPopup!.children) as HTMLElement[];
      assert.equal(
        children.length,
        6,
        "Submenu must populate 5 menu items + 1 separator",
      );
      const menuItems = children.filter(
        (el) => el.tagName.toLowerCase() === "menuitem",
      );
      assert.equal(menuItems.length, 5, "Submenu must have 5 menuitem entries");
      for (const mi of menuItems) {
        assert.isNotEmpty(
          mi.getAttribute("label"),
          `Menu item ${mi.dataset?.l10nId} must have a localized label`,
        );
      }

      itemMenu.hidePopup();
    } finally {
      await item.eraseTx();
    }
  });

  it("should register preference pane and load locale strings", function () {
    const plugin = Zotero[config.addonInstance];
    assert.isDefined(plugin.data.locale?.current);
    const titleMsg = plugin.data.locale.current.formatMessagesSync([
      { id: `${config.addonRef}-prefs-title` },
    ])[0];
    assert.equal(titleMsg?.value, "HBTrans");
  });

  it("should normalize server URLs and build multipart payloads", function () {
    const plugin = Zotero[config.addonInstance];
    assert.equal(
      plugin.api.normalizeServerUrl("https://gpu.example.com///"),
      "https://gpu.example.com",
    );
    assert.equal(plugin.api.normalizeServerUrl("  "), "http://127.0.0.1:18765");
    assert.equal(plugin.api.MODE_TO_ARTIFACT_KEY.fixed, "fixed_translated_pdf");
    assert.equal(
      plugin.api.MODE_TO_ARTIFACT_KEY.reflow_bilingual,
      "reflow_bilingual_pdf",
    );
    assert.equal(
      plugin.api.MODE_TO_ARTIFACT_KEY.bilingual_side,
      "bilingual_side_pdf",
    );
    assert.equal(
      plugin.api.MODE_TO_ARTIFACT_KEY.reflow_translated,
      "reflow_translated_pdf",
    );

    const payload = plugin.api.buildMultipartBody(
      {
        modes: JSON.stringify(["fixed"]),
        source_client: "zotero",
      },
      {
        fieldName: "file",
        filename: "论文测试.pdf",
        contentType: "application/pdf",
        data: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      },
    );
    assert.match(payload.contentType, /^multipart\/form-data; boundary=/);
    assert.isAbove(payload.body.byteLength, 40);

    // Verify cross-realm ArrayBuffer conversion (e.g. XHR response from main window/chrome realm)
    const MainWinArrayBuffer = (
      Zotero.getMainWindow() as unknown as {
        ArrayBuffer: typeof ArrayBuffer;
        Uint8Array: typeof Uint8Array;
      }
    ).ArrayBuffer;
    const MainWinUint8Array = (
      Zotero.getMainWindow() as unknown as {
        Uint8Array: typeof Uint8Array;
      }
    ).Uint8Array;
    const crossRealmBuf = new MainWinArrayBuffer(4);
    new MainWinUint8Array(crossRealmBuf).set([0x25, 0x50, 0x44, 0x46]);
    const converted = plugin.api.toUint8Array(crossRealmBuf);
    assert.isNotNull(converted);
    assert.equal(converted!.byteLength, 4);
    assert.deepEqual(Array.from(converted!), [0x25, 0x50, 0x44, 0x46]);
  });
});

import { getLocaleID } from "../utils/locale";
import { PdfTranslationMode } from "./apiClient";
import { getPluginPrefs, translateItems } from "./translateManager";

const ITEM_MENU_ID_SUFFIX = "itemmenu-translate";

function hasTranslatableCandidate(items?: Zotero.Item[]): boolean {
  if (!items || items.length === 0) {
    return false;
  }
  return items.some((item) => item.isRegularItem() || item.isPDFAttachment());
}

function triggerTranslate(
  items: Zotero.Item[] | undefined,
  mode?: PdfTranslationMode,
): void {
  const targetItems =
    items && items.length > 0
      ? items
      : Zotero.getActiveZoteroPane()?.getSelectedItems() || [];
  void translateItems(targetItems, mode);
}

export function registerMenus(): string[] {
  unregisterMenus();

  const ref = addon.data.config.addonRef;
  const menuID = `${ref}-${ITEM_MENU_ID_SUFFIX}`;
  const iconURI = `chrome://${ref}/content/icons/favicon@0.5x.png`;

  const registered = Zotero.MenuManager.registerMenu({
    menuID,
    pluginID: addon.data.config.addonID,
    target: "main/library/item",
    menus: [
      {
        menuType: "submenu",
        l10nID: getLocaleID("menu-root"),
        icon: iconURI,
        onShowing: (_event, context) => {
          context.setVisible(hasTranslatableCandidate(context.items));
        },
        menus: [
          {
            menuType: "menuitem",
            l10nID: getLocaleID("menu-mode-fixed"),
            onCommand: (_event, context) =>
              triggerTranslate(context.items, "fixed"),
          },
          {
            menuType: "menuitem",
            l10nID: getLocaleID("menu-mode-reflow-bilingual"),
            onCommand: (_event, context) =>
              triggerTranslate(context.items, "reflow_bilingual"),
          },
          {
            menuType: "menuitem",
            l10nID: getLocaleID("menu-mode-bilingual-side"),
            onCommand: (_event, context) =>
              triggerTranslate(context.items, "bilingual_side"),
          },
          {
            menuType: "menuitem",
            l10nID: getLocaleID("menu-mode-reflow-translated"),
            onCommand: (_event, context) =>
              triggerTranslate(context.items, "reflow_translated"),
          },
          {
            menuType: "separator",
          },
          {
            menuType: "menuitem",
            l10nID: getLocaleID("menu-quick-default"),
            onCommand: (_event, context) =>
              triggerTranslate(context.items, getPluginPrefs().defaultMode),
          },
        ],
      },
    ],
  });

  if (registered) {
    addon.data.registeredMenuIDs.push(registered);
  } else {
    ztoolkit.log("Failed to register HBTrans item menu:", menuID);
  }

  return [...addon.data.registeredMenuIDs];
}

export function unregisterMenus(): void {
  const ids = addon.data.registeredMenuIDs.splice(0);
  for (const menuID of ids) {
    try {
      Zotero.MenuManager.unregisterMenu(menuID);
    } catch (err) {
      ztoolkit.log("Failed to unregister menu:", menuID, err);
    }
  }
}

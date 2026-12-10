import { config } from "../package.json";
import hooks from "./hooks";
import {
  buildMultipartBody,
  cancelTask,
  createTask,
  downloadArtifactBytes,
  downloadArtifactText,
  getTask,
  MODE_TO_ARTIFACT_KEY,
  normalizeServerUrl,
  testConnection,
  toUint8Array,
} from "./modules/apiClient";
import { getPluginPrefs, translateItems } from "./modules/translateManager";
import { createZToolkit } from "./utils/ztoolkit";

class Addon {
  public data: {
    alive: boolean;
    config: typeof config;
    env: "development" | "production";
    initialized: boolean;
    ztoolkit: ZToolkit;
    locale?: {
      current: any;
    };
    prefs?: {
      window: Window;
    };
    registeredMenuIDs: string[];
  };
  public hooks: typeof hooks;
  public api: {
    translateItems: typeof translateItems;
    testConnection: typeof testConnection;
    createTask: typeof createTask;
    getTask: typeof getTask;
    cancelTask: typeof cancelTask;
    downloadArtifactBytes: typeof downloadArtifactBytes;
    downloadArtifactText: typeof downloadArtifactText;
    getPluginPrefs: typeof getPluginPrefs;
    normalizeServerUrl: typeof normalizeServerUrl;
    buildMultipartBody: typeof buildMultipartBody;
    toUint8Array: typeof toUint8Array;
    MODE_TO_ARTIFACT_KEY: typeof MODE_TO_ARTIFACT_KEY;
  };

  constructor() {
    this.data = {
      alive: true,
      config,
      env: __env__,
      initialized: false,
      ztoolkit: createZToolkit(),
      registeredMenuIDs: [],
    };
    this.hooks = hooks;
    this.api = {
      translateItems,
      testConnection,
      createTask,
      getTask,
      cancelTask,
      downloadArtifactBytes,
      downloadArtifactText,
      getPluginPrefs,
      normalizeServerUrl,
      buildMultipartBody,
      toUint8Array,
      MODE_TO_ARTIFACT_KEY,
    };
  }
}

export default Addon;

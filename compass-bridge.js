(() => {
  "use strict";

  const SETTINGS_REQUEST_EVENT = "mma-compass-settings-request";
  const SETTINGS_RESPONSE_EVENT = "mma-compass-settings-response";
  const SETTINGS_READY_EVENT = "mma-compass-settings-ready";
  const SETTINGS_UPDATE_EVENT = "mma-compass-settings-update";
  const COMPASS_FEATURE_KEY = "mma-feature-compass-enabled";

  /** 機能のON／OFFを拡張ストレージから読む（未設定ならON）。 */
  async function getCompassSettings() {
    const stored = await chrome.storage.local.get([COMPASS_FEATURE_KEY]);
    return { featureEnabled: stored[COMPASS_FEATURE_KEY] !== false };
  }

  function sendCompassSettings(eventName) {
    getCompassSettings()
      .then((settings) => {
        document.dispatchEvent(
          new CustomEvent(eventName, { detail: settings })
        );
      })
      .catch(() => {
        // 読み込みに失敗した場合は、表示しないOFFのままにする。
      });
  }

  /** MAIN worldからの要求に応じ、現在の設定を返す。 */
  function handleSettingsRequest() {
    sendCompassSettings(SETTINGS_RESPONSE_EVENT);
  }

  /** 管理画面の変更を、開いているMap Making Appへ即時反映する。 */
  function handleStoredSettingsChange(changes, areaName) {
    if (areaName !== "local" || !Object.hasOwn(changes, COMPASS_FEATURE_KEY)) {
      return;
    }

    sendCompassSettings(SETTINGS_UPDATE_EVENT);
  }

  document.addEventListener(SETTINGS_REQUEST_EVENT, handleSettingsRequest);
  chrome.storage.onChanged.addListener(handleStoredSettingsChange);
  document.dispatchEvent(new CustomEvent(SETTINGS_READY_EVENT));
})();

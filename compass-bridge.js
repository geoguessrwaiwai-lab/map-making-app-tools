(() => {
  "use strict";

  const SETTINGS_REQUEST_EVENT = "mma-compass-settings-request";
  const SETTINGS_RESPONSE_EVENT = "mma-compass-settings-response";
  const SETTINGS_READY_EVENT = "mma-compass-settings-ready";
  const SETTINGS_UPDATE_EVENT = "mma-compass-settings-update";
  const SETTINGS_SAVE_EVENT = "mma-compass-settings-save";
  const COMPASS_FEATURE_KEY = "mma-feature-compass-enabled";
  // Classic／Modern／Bothの選択。マップに依らず全体で1つだけ保存する。
  const COMPASS_MODE_KEY = "mma-compass-mode";
  const COMPASS_MODES = ["classic", "modern", "both"];

  /** 機能のON／OFF（未設定ならON）と表示モードを拡張ストレージから読む。 */
  async function getCompassSettings() {
    const stored = await chrome.storage.local.get([
      COMPASS_FEATURE_KEY,
      COMPASS_MODE_KEY,
    ]);
    return {
      featureEnabled: stored[COMPASS_FEATURE_KEY] !== false,
      mode: stored[COMPASS_MODE_KEY],
    };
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

  /** 画面右上のスイッチで選ばれた表示モードを保存する。 */
  function handleSettingsSave(event) {
    const mode = event.detail?.mode;
    if (!COMPASS_MODES.includes(mode)) {
      return;
    }

    chrome.storage.local.set({ [COMPASS_MODE_KEY]: mode }).catch(() => {
      // 保存に失敗しても、開いている画面の表示はそのまま使える。
    });
  }

  /** 管理画面や他のタブでの変更を、開いているMap Making Appへ即時反映する。 */
  function handleStoredSettingsChange(changes, areaName) {
    if (
      areaName !== "local" ||
      (!Object.hasOwn(changes, COMPASS_FEATURE_KEY) &&
        !Object.hasOwn(changes, COMPASS_MODE_KEY))
    ) {
      return;
    }

    sendCompassSettings(SETTINGS_UPDATE_EVENT);
  }

  document.addEventListener(SETTINGS_REQUEST_EVENT, handleSettingsRequest);
  document.addEventListener(SETTINGS_SAVE_EVENT, handleSettingsSave);
  chrome.storage.onChanged.addListener(handleStoredSettingsChange);
  document.dispatchEvent(new CustomEvent(SETTINGS_READY_EVENT));
})();

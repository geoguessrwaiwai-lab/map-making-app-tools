(() => {
  "use strict";

  const TARGET_PATH = /^\/maps\/\d+\/?$/;
  const PANORAMA_SELECTOR = ".location-preview__panorama";
  const SETTINGS_REQUEST_EVENT = "mma-compass-settings-request";
  const SETTINGS_RESPONSE_EVENT = "mma-compass-settings-response";
  const SETTINGS_READY_EVENT = "mma-compass-settings-ready";
  const SETTINGS_UPDATE_EVENT = "mma-compass-settings-update";
  const SETTINGS_SAVE_EVENT = "mma-compass-settings-save";
  // Classic: Map Making App本来の円形コンパスだけ、Modern: テキスト方位磁石だけ、Both: 両方。
  const MODES = [
    { value: "classic", label: "Classic" },
    { value: "modern", label: "Modern" },
    { value: "both", label: "Both" },
  ];
  const DEFAULT_MODE = "both";
  // Modernのときに円形コンパスを隠すため、`<html>`へモードを伝える属性。
  const MODE_ATTRIBUTE = "data-mma-compass-mode";
  const CONTROL_CLASS = "mma-compass-control";
  // 「ぽちぽちモード」のトグルの左隣へ並べる。
  const POCHIPOCHI_CONTROL_SELECTOR = ".mma-pochipochi-control";
  const CONTROL_EDGE_PX = 14;
  const CONTROL_GAP_PX = 8;
  const COMPASS_CLASS = "mma-compass";
  // パノラマの配置が`static`の場合だけ付け、上部中央へ重ねる基準にする。
  const HOST_CLASS = "mma-compass-host";
  // 1度あたりの横幅。45度ごとに方位文字を置き、文字の左右に目盛りを4本ずつ並べる。
  const PX_PER_DEGREE = 2.4;
  const TICKS_PER_SIDE = 4;
  const TICK_SPACING_DEGREES = 45 / 10.25;
  // 方位文字の左右は、文字と重ならないよう目盛りの間隔を空ける。
  const TICK_LABEL_GAP_DEGREES = 45 / 6.25;
  // 中央からこの角度以内の方位文字を、近いほど大きく表示する。
  const LABEL_GROW_RANGE_DEGREES = 63;
  const LABEL_MAX_SCALE = 1.41;
  // どの向きでも左右に半周ぶん見えるよう、0〜360度の前後へ半周ずつ余分に並べる。
  const STRIP_START_DEGREES = -180;
  const STRIP_END_DEGREES = 540;
  // パノラマが無い間は、毎フレームではなくこの間隔で再確認する。
  const IDLE_POLL_MS = 500;
  // パノラマのオブジェクトが見つからない場合に、探し直す間隔。
  const PANORAMA_SEARCH_INTERVAL_MS = 1000;
  const CARDINALS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

  let compassFeatureEnabled = false;
  let compassMode = DEFAULT_MODE;
  let control = null;
  let controlRight = null;
  let compass = null;
  let strip = null;
  let labels = [];
  let hostPanorama = null;
  let panoramaSource = null;
  let panoramaSourceLocation = null;
  let lastPanoramaSearchAt = 0;
  let renderedHeading = null;
  let frameRequest = 0;
  let idleTimer = 0;

  /** Map Making Appが公開しているエディターをMAIN worldから取得する。 */
  function getMapEditor() {
    return typeof editor === "undefined" ? null : editor;
  }

  function normalizeHeading(heading) {
    return ((heading % 360) + 360) % 360;
  }

  function readPovHeading(candidate) {
    try {
      const heading = candidate?.getPov?.()?.heading;
      return Number.isFinite(heading) ? heading : null;
    } catch {
      return null;
    }
  }

  /**
   * エディターが保持しているStreet Viewパノラマ（`getPov`を持つオブジェクト）を探す。
   * ドラッグ中の向きを毎フレーム読むため、保存用の値より先にこちらを使う。
   */
  function findPanoramaSource(mapEditor) {
    const owners = [mapEditor?.currentLocation, mapEditor];
    for (const owner of owners) {
      if (!owner || typeof owner !== "object") {
        continue;
      }
      for (const value of Object.values(owner)) {
        if (
          value &&
          typeof value === "object" &&
          typeof value.getPov === "function"
        ) {
          return value;
        }
      }
    }
    return null;
  }

  /** 表示中のロケーションの向きを度数で返す。開いていなければnull。 */
  function readCurrentHeading() {
    const mapEditor = getMapEditor();
    const openedLocation = mapEditor?.currentLocation;
    if (!openedLocation) {
      return null;
    }

    // ロケーションが切り替わったら、作り直された可能性があるため探し直す。
    if (panoramaSourceLocation !== openedLocation) {
      panoramaSourceLocation = openedLocation;
      panoramaSource = null;
      lastPanoramaSearchAt = 0;
    }

    let heading = readPovHeading(panoramaSource);
    if (heading == null) {
      const now = Date.now();
      if (now - lastPanoramaSearchAt >= PANORAMA_SEARCH_INTERVAL_MS) {
        lastPanoramaSearchAt = now;
        panoramaSource = findPanoramaSource(mapEditor);
        heading = readPovHeading(panoramaSource);
      }
    }
    if (heading == null) {
      // パノラマを参照できない場合は、Map Making Appが保存に使う現在の向きを使う。
      const stored = openedLocation.updatedProps?.heading;
      heading = Number.isFinite(stored) ? stored : null;
    }

    return heading == null ? null : normalizeHeading(heading);
  }

  /** 45度ごとの方位文字と、その左右へ並ぶ目盛りを1区間ぶん作る。 */
  function createSegment(cardinalDegrees) {
    const center = (cardinalDegrees - STRIP_START_DEGREES) * PX_PER_DEGREE;
    const nodes = [];
    for (let index = 0; index < TICKS_PER_SIDE; index += 1) {
      const offset =
        (TICK_LABEL_GAP_DEGREES + index * TICK_SPACING_DEGREES) * PX_PER_DEGREE;
      for (const side of [-1, 1]) {
        const tick = document.createElement("span");
        tick.className = "mma-compass__tick";
        tick.style.left = `${center + side * offset}px`;
        nodes.push(tick);
      }
    }

    const label = document.createElement("span");
    label.className = "mma-compass__label";
    label.textContent = CARDINALS[normalizeHeading(cardinalDegrees) / 45];
    label.style.left = `${center}px`;
    labels.push({ element: label, degrees: cardinalDegrees });
    nodes.push(label);
    return nodes;
  }

  function createCompass() {
    const root = document.createElement("div");
    root.className = COMPASS_CLASS;
    root.setAttribute("aria-hidden", "true");

    // 外枠の内側に、目盛りを切り抜いて中央を明るくする帯を置く。
    const scale = document.createElement("div");
    scale.className = "mma-compass__scale";

    strip = document.createElement("div");
    strip.className = "mma-compass__strip";
    labels = [];
    for (
      let degrees = STRIP_START_DEGREES;
      degrees <= STRIP_END_DEGREES;
      degrees += 45
    ) {
      strip.append(...createSegment(degrees));
    }

    const topIndicator = document.createElement("span");
    topIndicator.className =
      "mma-compass__indicator mma-compass__indicator--top";
    const bottomIndicator = document.createElement("span");
    bottomIndicator.className =
      "mma-compass__indicator mma-compass__indicator--bottom";

    scale.append(strip);
    root.append(scale, topIndicator, bottomIndicator);
    return root;
  }

  function mountCompass(panorama) {
    if (compass?.parentElement === panorama) {
      return;
    }

    unmountCompass();
    compass = createCompass();
    if (getComputedStyle(panorama).position === "static") {
      panorama.classList.add(HOST_CLASS);
      hostPanorama = panorama;
    }
    panorama.append(compass);
  }

  function unmountCompass() {
    compass?.remove();
    hostPanorama?.classList.remove(HOST_CLASS);
    compass = null;
    strip = null;
    labels = [];
    hostPanorama = null;
    renderedHeading = null;
  }

  /** 中央に近い方位文字ほど大きくし、いま向いている方位を目立たせる。 */
  function labelScale(distanceDegrees) {
    const closeness = Math.max(
      0,
      1 - distanceDegrees / LABEL_GROW_RANGE_DEGREES
    );
    return 1 + (LABEL_MAX_SCALE - 1) * closeness;
  }

  function renderHeading(heading) {
    if (
      renderedHeading !== null &&
      Math.abs(renderedHeading - heading) < 0.05
    ) {
      return;
    }

    renderedHeading = heading;
    const offset = (heading - STRIP_START_DEGREES) * PX_PER_DEGREE;
    strip.style.transform = `translateX(${-offset}px)`;

    for (const label of labels) {
      const distance = Math.abs(label.degrees - heading);
      label.element.style.transform = `translateX(-50%) scale(${labelScale(distance).toFixed(3)})`;
    }
  }

  function isMode(value) {
    return MODES.some((mode) => mode.value === value);
  }

  /** 選択中のモードをボタンと`<html>`の属性へ反映する。 */
  function applyMode() {
    if (compassFeatureEnabled) {
      document.documentElement.setAttribute(MODE_ATTRIBUTE, compassMode);
    } else {
      document.documentElement.removeAttribute(MODE_ATTRIBUTE);
    }
    for (const button of control?.querySelectorAll("button") ?? []) {
      const selected = button.dataset.mode === compassMode;
      button.setAttribute("aria-checked", String(selected));
    }
  }

  function selectMode(mode) {
    if (!isMode(mode) || mode === compassMode) {
      return;
    }

    compassMode = mode;
    applyMode();
    document.dispatchEvent(
      new CustomEvent(SETTINGS_SAVE_EVENT, { detail: { mode } })
    );
    update();
  }

  /** Classic／Modern／Bothを切り替えるスイッチを画面右上へ追加する。 */
  function mountControl() {
    if (control) {
      return;
    }

    control = document.createElement("div");
    control.className = CONTROL_CLASS;
    control.setAttribute("role", "radiogroup");
    control.setAttribute("aria-label", "コンパス");

    const label = document.createElement("span");
    label.className = "mma-compass-control__label";
    label.textContent = "コンパス";

    const options = document.createElement("span");
    options.className = "mma-compass-control__options";
    for (const mode of MODES) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mma-compass-control__option";
      button.setAttribute("role", "radio");
      button.dataset.mode = mode.value;
      button.textContent = mode.label;
      button.addEventListener("click", () => selectMode(mode.value));
      options.append(button);
    }

    control.append(label, options);
    document.body.append(control);
    controlRight = null;
    applyMode();
  }

  function unmountControl() {
    control?.remove();
    control = null;
    controlRight = null;
  }

  /** ぽちぽちモードのトグルが表示されていれば、その左隣へ寄せる。 */
  function positionControl() {
    const pochipochi = document.querySelector(POCHIPOCHI_CONTROL_SELECTOR);
    const rect = pochipochi?.getBoundingClientRect();
    const right =
      rect && rect.width > 0
        ? Math.round(
            document.documentElement.clientWidth - rect.left + CONTROL_GAP_PX
          )
        : CONTROL_EDGE_PX;
    if (right !== controlRight) {
      controlRight = right;
      control.style.right = `${right}px`;
    }
  }

  function cancelScheduledUpdate() {
    if (frameRequest) {
      cancelAnimationFrame(frameRequest);
      frameRequest = 0;
    }
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = 0;
    }
  }

  /** 表示中は毎フレーム、パノラマが無い間は間隔を空けて向きを確認する。 */
  function scheduleUpdate(active) {
    cancelScheduledUpdate();
    if (!compassFeatureEnabled) {
      return;
    }
    if (active) {
      frameRequest = requestAnimationFrame(update);
    } else {
      idleTimer = setTimeout(update, IDLE_POLL_MS);
    }
  }

  function update() {
    frameRequest = 0;
    idleTimer = 0;
    if (!compassFeatureEnabled) {
      unmountCompass();
      unmountControl();
      return;
    }

    if (!TARGET_PATH.test(location.pathname)) {
      unmountCompass();
      unmountControl();
      scheduleUpdate(false);
      return;
    }

    mountControl();
    positionControl();

    // Classicではテキスト方位磁石を出さない。
    const panorama =
      compassMode === "classic"
        ? null
        : document.querySelector(PANORAMA_SELECTOR);
    const heading = panorama ? readCurrentHeading() : null;
    if (!panorama || heading == null) {
      unmountCompass();
      panoramaSource = null;
      panoramaSourceLocation = null;
      scheduleUpdate(false);
      return;
    }

    mountCompass(panorama);
    renderHeading(heading);
    scheduleUpdate(true);
  }

  function requestStoredSetting() {
    document.dispatchEvent(new CustomEvent(SETTINGS_REQUEST_EVENT));
  }

  function handleStoredSetting(event) {
    const { featureEnabled, mode } = event.detail || {};
    if (typeof featureEnabled !== "boolean") {
      return;
    }

    compassFeatureEnabled = featureEnabled;
    compassMode = isMode(mode) ? mode : DEFAULT_MODE;
    applyMode();
    if (compassFeatureEnabled) {
      update();
    } else {
      cancelScheduledUpdate();
      unmountCompass();
      unmountControl();
    }
  }

  document.addEventListener(SETTINGS_RESPONSE_EVENT, handleStoredSetting);
  document.addEventListener(SETTINGS_UPDATE_EVENT, handleStoredSetting);
  document.addEventListener(SETTINGS_READY_EVENT, requestStoredSetting);
  requestStoredSetting();
})();

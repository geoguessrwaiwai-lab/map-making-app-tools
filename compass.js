(() => {
  "use strict";

  const TARGET_PATH = /^\/maps\/\d+\/?$/;
  const PANORAMA_SELECTOR = ".location-preview__panorama";
  const SETTINGS_REQUEST_EVENT = "mma-compass-settings-request";
  const SETTINGS_RESPONSE_EVENT = "mma-compass-settings-response";
  const SETTINGS_READY_EVENT = "mma-compass-settings-ready";
  const SETTINGS_UPDATE_EVENT = "mma-compass-settings-update";
  const SETTINGS_SAVE_EVENT = "mma-compass-settings-save";
  // Map Making App本来の円形コンパス（Classic方位磁石）。右クリックでModern方位磁石の表示を切り替える。
  const NATIVE_COMPASS_SELECTOR = ".compass-control__button";
  const COMPASS_CLASS = "mma-compass";
  const MENU_CLASS = "mma-compass-menu";
  // メニューを画面端から離す余白。
  const MENU_MARGIN_PX = 8;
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
  // 設定が届く前の右クリックで、保存済みの値を上書きしないようにする。
  let settingsResolved = false;
  let menu = null;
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

  /** 右クリックで切り替えた表示を、拡張機能の設定と同じ値として保存する。 */
  function setFeatureEnabled(enabled) {
    compassFeatureEnabled = enabled;
    document.dispatchEvent(
      new CustomEvent(SETTINGS_SAVE_EVENT, {
        detail: { featureEnabled: enabled },
      })
    );
    if (enabled) {
      update();
    } else {
      cancelScheduledUpdate();
      unmountCompass();
    }
  }

  /**
   * Modern方位磁石はマウス操作を透過させているため、右クリックの位置が
   * その範囲内かどうかで判定する（パノラマのドラッグを妨げないため）。
   */
  function isInsideCompass(event) {
    const rect = compass?.getBoundingClientRect();
    return Boolean(
      rect &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom
    );
  }

  function closeMenu() {
    if (!menu) {
      return;
    }

    menu.remove();
    menu = null;
    document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    document.removeEventListener("keydown", handleMenuKeyDown, true);
    window.removeEventListener("wheel", closeMenu, true);
    window.removeEventListener("resize", closeMenu);
    window.removeEventListener("blur", closeMenu);
  }

  function handleOutsidePointerDown(event) {
    if (!menu?.contains(event.target)) {
      closeMenu();
    }
  }

  function handleMenuKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
    }
  }

  /**
   * 右クリックした位置に、表示を切り替える1項目だけのメニューを出す。
   * いきなり消えて驚かないよう、メニューで選んだときだけ切り替える。
   */
  function openMenu(x, y, enable) {
    closeMenu();

    menu = document.createElement("div");
    menu.className = MENU_CLASS;
    menu.setAttribute("role", "menu");

    const item = document.createElement("button");
    item.type = "button";
    item.className = "mma-compass-menu__item";
    item.setAttribute("role", "menuitem");

    const label = document.createElement("span");
    label.textContent = enable
      ? "Modern方位磁石を表示"
      : "Modern方位磁石を隠す";
    item.append(label);
    if (!enable) {
      const hint = document.createElement("small");
      hint.className = "mma-compass-menu__hint";
      hint.textContent = "Classic方位磁石を右クリックで再表示できます";
      item.append(hint);
    }
    item.addEventListener("click", () => {
      closeMenu();
      setFeatureEnabled(enable);
    });
    menu.append(item);

    // 全画面表示中は、全画面の要素の中に置かないと見えない。
    (document.fullscreenElement ?? document.body).append(menu);
    const rect = menu.getBoundingClientRect();
    const left = Math.min(
      x,
      document.documentElement.clientWidth - rect.width - MENU_MARGIN_PX
    );
    const top = Math.min(
      y,
      document.documentElement.clientHeight - rect.height - MENU_MARGIN_PX
    );
    menu.style.left = `${Math.max(MENU_MARGIN_PX, left)}px`;
    menu.style.top = `${Math.max(MENU_MARGIN_PX, top)}px`;

    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    document.addEventListener("keydown", handleMenuKeyDown, true);
    window.addEventListener("wheel", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("blur", closeMenu);
    item.focus({ preventScroll: true });
  }

  /** Modern方位磁石・Classic方位磁石の右クリックで、表示を切り替えるメニューを出す。 */
  function handleContextMenu(event) {
    if (!settingsResolved || !TARGET_PATH.test(location.pathname)) {
      return;
    }

    const onNativeCompass =
      event.target instanceof Element &&
      event.target.closest(NATIVE_COMPASS_SELECTOR);
    if (onNativeCompass) {
      event.preventDefault();
      openMenu(event.clientX, event.clientY, !compassFeatureEnabled);
      return;
    }

    if (compassFeatureEnabled && isInsideCompass(event)) {
      event.preventDefault();
      openMenu(event.clientX, event.clientY, false);
      return;
    }

    closeMenu();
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
      return;
    }

    const panorama = TARGET_PATH.test(location.pathname)
      ? document.querySelector(PANORAMA_SELECTOR)
      : null;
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
    const { featureEnabled } = event.detail || {};
    if (typeof featureEnabled !== "boolean") {
      return;
    }

    settingsResolved = true;
    compassFeatureEnabled = featureEnabled;
    if (compassFeatureEnabled) {
      update();
    } else {
      cancelScheduledUpdate();
      unmountCompass();
    }
  }

  document.addEventListener("contextmenu", handleContextMenu, true);
  document.addEventListener(SETTINGS_RESPONSE_EVENT, handleStoredSetting);
  document.addEventListener(SETTINGS_UPDATE_EVENT, handleStoredSetting);
  document.addEventListener(SETTINGS_READY_EVENT, requestStoredSetting);
  requestStoredSetting();
})();

(() => {
  const MAX_ZOOM = 8;
  const BUTTON_STEP = 1.25;
  const DRAG_THRESHOLD = 4;

  // Per player: zoom level, plus the point of the video (0..1) shown at the player's centre.
  // Storing a relative point keeps the view correct when the player is resized.
  const states = new WeakMap();
  let activePlayer = null;
  let drag = null;
  let suppressClick = false;

  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const getVideo = (player) =>
    player.querySelector("video.html5-main-video") || player.querySelector("video");

  function getState(player) {
    let state = states.get(player);
    if (!state) {
      state = { zoom: 1, cx: 0.5, cy: 0.5, level: null };
      states.set(player, state);
      addControls(player, state);
      new ResizeObserver(() => render(player)).observe(player);
    }
    return state;
  }

  function playerFrom(event) {
    const player = event.target instanceof Element && event.target.closest(".html5-video-player");
    if (!player || !getVideo(player) || player.closest("ytd-video-preview")) return null;
    return player;
  }

  // Player and unscaled video box, with the video positioned relative to the player.
  function measure(player, video) {
    const p = player.getBoundingClientRect();
    const parent = (video.offsetParent || player).getBoundingClientRect();
    return {
      p,
      x: parent.left - p.left + video.offsetLeft,
      y: parent.top - p.top + video.offsetTop,
      w: video.offsetWidth,
      h: video.offsetHeight,
    };
  }

  // Keep the video covering the player; centre any axis where it is still smaller.
  function clampCentre(centre, playerSize, scaledSize) {
    const half = playerSize / 2 / scaledSize;
    return half >= 0.5 ? 0.5 : clamp(centre, half, 1 - half);
  }

  function render(player) {
    const state = states.get(player);
    const video = getVideo(player);
    if (!state || !video) return;

    const zoomed = state.zoom > 1;
    player.classList.toggle("vz-zoomed", zoomed);
    state.level.textContent = `${Math.round(state.zoom * 100)}%`;

    if (!zoomed) {
      state.cx = state.cy = 0.5;
      video.style.removeProperty("transform");
      video.style.removeProperty("transform-origin");
      return;
    }

    const m = measure(player, video);
    if (!m.w || !m.h) return;
    const w = m.w * state.zoom;
    const h = m.h * state.zoom;
    state.cx = clampCentre(state.cx, m.p.width, w);
    state.cy = clampCentre(state.cy, m.p.height, h);
    const tx = m.p.width / 2 - m.x - state.cx * w;
    const ty = m.p.height / 2 - m.y - state.cy * h;
    video.style.setProperty("transform-origin", "0 0", "important");
    video.style.setProperty(
      "transform",
      `translate(${tx}px, ${ty}px) scale(${state.zoom})`,
      "important"
    );
  }

  // Zoom while keeping the point under (clientX, clientY) fixed. Defaults to the centre.
  function zoomTo(player, zoom, clientX, clientY) {
    const state = getState(player);
    const video = getVideo(player);
    if (!video) return;
    const m = measure(player, video);
    const next = clamp(zoom, 1, MAX_ZOOM);
    const snapped = next < 1.01 ? 1 : next;
    if (clientX !== undefined && m.w && m.h) {
      const dx = clientX - (m.p.left + m.p.width / 2);
      const dy = clientY - (m.p.top + m.p.height / 2);
      state.cx += dx / (m.w * state.zoom) - dx / (m.w * snapped);
      state.cy += dy / (m.h * state.zoom) - dy / (m.h * snapped);
    }
    state.zoom = snapped;
    render(player);
  }

  function addControls(player, state) {
    const bar = document.createElement("div");
    bar.className = "vz-bar";
    const add = (text, label, action) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.addEventListener("click", () => {
        action();
        button.blur(); // give keyboard shortcuts back to YouTube
      });
      bar.append(button);
      return button;
    };
    add("−", "Zoom out (Alt + -)", () => zoomTo(player, state.zoom / BUTTON_STEP));
    state.level = add("100%", "Reset zoom (Alt + 0)", () => zoomTo(player, 1));
    state.level.classList.add("vz-level");
    add("+", "Zoom in (Alt + =)", () => zoomTo(player, state.zoom * BUTTON_STEP));
    // Stop YouTube treating these clicks as play/pause or fullscreen.
    for (const type of ["pointerdown", "mousedown", "click", "dblclick"]) {
      bar.addEventListener(type, (e) => e.stopPropagation());
    }
    player.append(bar);
  }

  const swallow = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  document.addEventListener(
    "pointerover",
    (e) => {
      const player = playerFrom(e);
      if (player) {
        activePlayer = player;
        getState(player);
      }
    },
    true
  );

  // Alt + scroll, or trackpad pinch (which browsers report as ctrl + wheel).
  document.addEventListener(
    "wheel",
    (e) => {
      if (!e.altKey && !e.ctrlKey) return;
      const player = playerFrom(e);
      if (!player) return;
      swallow(e);
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 100 : 1;
      const delta = clamp((e.deltaY || e.deltaX) * unit, -100, 100);
      const speed = e.ctrlKey && Math.abs(delta) < 50 ? 0.01 : 0.002;
      zoomTo(player, getState(player).zoom * Math.exp(-delta * speed), e.clientX, e.clientY);
    },
    { capture: true, passive: false }
  );

  // Drag to pan. The press is hidden from YouTube so it does not trigger hold-for-2x.
  function onDown(e) {
    if (e.button !== 0 || !(e.target instanceof HTMLVideoElement)) return;
    const player = playerFrom(e);
    if (!player || getState(player).zoom <= 1) return;
    swallow(e);
    if (e.type === "pointerdown") {
      suppressClick = false;
      drag = { player, x: e.clientX, y: e.clientY, moved: false };
    }
  }
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("mousedown", onDown, true);

  document.addEventListener(
    "pointermove",
    (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      drag.player.classList.add("vz-dragging");
      const state = getState(drag.player);
      const video = getVideo(drag.player);
      state.cx -= dx / (video.offsetWidth * state.zoom);
      state.cy -= dy / (video.offsetHeight * state.zoom);
      drag.x = e.clientX;
      drag.y = e.clientY;
      render(drag.player);
    },
    true
  );

  function endDrag() {
    if (!drag) return;
    suppressClick = drag.moved;
    drag.player.classList.remove("vz-dragging");
    drag = null;
  }
  document.addEventListener("pointerup", endDrag, true);
  document.addEventListener("pointercancel", endDrag, true);
  window.addEventListener("blur", endDrag);

  // While zoomed, a drag must not pause the video, but a plain click still should.
  document.addEventListener(
    "click",
    (e) => {
      if (!(e.target instanceof HTMLVideoElement)) return;
      const player = playerFrom(e);
      if (!player || getState(player).zoom <= 1) return;
      swallow(e);
      if (!suppressClick) {
        if (e.target.paused) e.target.play().catch(() => {});
        else e.target.pause();
      }
      suppressClick = false;
    },
    true
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable]")) return;
      const player = activePlayer?.isConnected
        ? activePlayer
        : document.querySelector("#movie_player, .html5-video-player");
      if (!player || !getVideo(player)) return;
      const { zoom } = getState(player);
      if (e.code === "Equal" || e.code === "NumpadAdd") zoomTo(player, zoom * BUTTON_STEP);
      else if (e.code === "Minus" || e.code === "NumpadSubtract") zoomTo(player, zoom / BUTTON_STEP);
      else if (e.code === "Digit0" || e.code === "Numpad0") zoomTo(player, 1);
      else return;
      swallow(e);
    },
    true
  );

  // Start each new video at 100%.
  document.addEventListener("yt-navigate-finish", () => {
    for (const player of document.querySelectorAll(".html5-video-player")) {
      if (states.has(player)) zoomTo(player, 1);
    }
  });
})();

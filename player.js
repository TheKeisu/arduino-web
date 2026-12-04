(function () {
  const $ = (selector) => document.querySelector(selector);
  const video = $("#mainVideo");
  const card = $(".player-card");
  const stage = $("#playerStage");
  const placeholder = $("#videoPlaceholder");
  const playButton = $("#playButton");
  const timeline = $("#timeline");
  const timelineWrap = timeline.parentElement;
  let currentReport = null;
  let objectUrl = "";
  let hideTimer = 0;
  let isDragging = false;
  let currentDuration = 0;

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
    const minutes = Math.floor(seconds / 60);
    const remaining = Math.floor(seconds % 60);
    const hours = Math.floor(minutes / 60);
    const mm = String(minutes % 60).padStart(2, "0");
    const ss = String(remaining).padStart(2, "0");
    return hours ? `${String(hours).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function parseDuration(value) {
    if (typeof value === "number") return value;
    const parts = String(value || "").split(":").map(Number);
    if (parts.some(Number.isNaN)) return 0;
    return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts.length === 2 ? parts[0] * 60 + parts[1] : 0;
  }

  function emit(name, detail = {}) {
    document.dispatchEvent(new CustomEvent(name, { detail }));
  }

  function updatePlayState() {
    const playing = !video.paused && !video.ended;
    playButton.innerHTML = playing ? '<i class="ph-fill ph-pause" aria-hidden="true"></i>' : '<i class="ph-fill ph-play" aria-hidden="true"></i>';
    playButton.setAttribute("aria-label", playing ? "Пауза" : "Воспроизвести");
    card.classList.toggle("is-playing", playing);
    if (playing) showControls();
    else {
      window.clearTimeout(hideTimer);
      card.classList.remove("controls-hidden");
    }
  }

  function showControls() {
    window.clearTimeout(hideTimer);
    card.classList.remove("controls-hidden");
    if (!video.paused && !video.ended) {
      hideTimer = window.setTimeout(() => card.classList.add("controls-hidden"), 2600);
    }
  }

  function updateTimeline() {
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : currentDuration;
    const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const percent = duration ? Math.min(100, current / duration * 100) : 0;
    $("#progressFill").style.width = `${percent}%`;
    $("#seekThumb").style.left = `${percent}%`;
    timeline.setAttribute("aria-valuenow", String(Math.round(percent)));
    timeline.setAttribute("aria-valuetext", `${formatTime(current)} из ${formatTime(duration)}`);
    $("#currentTime").textContent = formatTime(current);
    $("#totalTime").textContent = formatTime(duration);
    currentDuration = duration;
    if (video.buffered.length && duration) {
      const end = video.buffered.end(video.buffered.length - 1);
      $("#bufferedBar").style.width = `${Math.min(100, end / duration * 100)}%`;
    } else $("#bufferedBar").style.width = "0%";
    emit("player:time", { current, duration, percent });
  }

  function seekTo(clientX) {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    const rect = timeline.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    video.currentTime = fraction * video.duration;
    updateTimeline();
  }

  function showTooltip(clientX) {
    const rect = timeline.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const duration = Number.isFinite(video.duration) ? video.duration : currentDuration;
    const tooltip = $("#seekTooltip");
    tooltip.textContent = formatTime(fraction * duration);
    tooltip.style.left = `${fraction * 100}%`;
    tooltip.classList.toggle("is-visible", duration > 0);
  }

  function flashFeedback(icon, label) {
    const feedback = $("#playerFeedback");
    feedback.innerHTML = `<i class="ph-bold ${icon}" aria-hidden="true"></i>`;
    feedback.setAttribute("aria-label", label);
    feedback.classList.remove("is-visible");
    void feedback.offsetWidth;
    feedback.classList.add("is-visible");
  }

  async function play() {
    if (!video.currentSrc) {
      emit("app:toast", { message: "У этого отчёта пока нет видео. Загрузите файл или добавьте ссылку.", kind: "error" });
      return;
    }
    try { await video.play(); } catch (error) {
      emit("app:toast", { message: `Не удалось запустить видео: ${error.message}`, kind: "error" });
    }
  }

  function pause() {
    video.pause();
  }

  function togglePlayback() {
    if (video.paused) play();
    else pause();
  }

  function setReport(report) {
    currentReport = report;
    pause();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = "";
    currentDuration = parseDuration(report && report.duration);
    video.removeAttribute("src");
    video.load();
    $("#bufferedBar").style.width = "0%";
    const source = report && (report.previewFile || report.video);
    const hasSource = Boolean(source);
    card.classList.toggle("has-source", hasSource);
    card.classList.remove("controls-hidden");
    placeholder.hidden = hasSource;
    video.hidden = !hasSource;
    $("#captionLab").textContent = report ? report.lab || report.id : "—";
    $("#captionTitle").textContent = report ? report.title : "Выберите видеоотчёт";
    if (report && report.previewFile) {
      objectUrl = URL.createObjectURL(report.previewFile);
      video.src = objectUrl;
    } else if (hasSource) {
      video.src = source;
    }
    updateTimeline();
  }

  function setVolume(value) {
    const volume = Math.min(1, Math.max(0, Number(value)));
    video.volume = volume;
    video.muted = volume === 0;
    $("#volumeSlider").value = String(volume);
    updateMuteIcon();
  }

  function updateMuteIcon() {
    const button = $("#muteButton");
    const icon = video.muted || video.volume === 0 ? "ph-speaker-slash" : video.volume < 0.5 ? "ph-speaker-low" : "ph-speaker-high";
    button.innerHTML = `<i class="ph ${icon}" aria-hidden="true"></i>`;
    button.setAttribute("aria-label", video.muted || video.volume === 0 ? "Включить звук" : "Выключить звук");
  }

  function adjustVolume(delta) {
    const next = Math.min(1, Math.max(0, video.volume + delta));
    video.muted = next === 0;
    video.volume = next;
    $("#volumeSlider").value = String(next);
    updateMuteIcon();
  }

  playButton.addEventListener("click", togglePlayback);
  $("#previousButton").addEventListener("click", () => emit("player:previous"));
  $("#nextButton").addEventListener("click", () => emit("player:next"));
  $("#muteButton").addEventListener("click", () => {
    video.muted = !video.muted;
    updateMuteIcon();
  });
  $("#volumeSlider").addEventListener("input", (event) => setVolume(event.currentTarget.value));
  $("#speedSelect").addEventListener("change", (event) => { video.playbackRate = Number(event.currentTarget.value); });
  $("#fullscreenButton").addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stage.requestFullscreen();
    } catch (error) { emit("app:toast", { message: `Полный экран недоступен: ${error.message}`, kind: "error" }); }
  });
  $("#pipButton").addEventListener("click", async () => {
    if (!document.pictureInPictureEnabled || !video.currentSrc) {
      emit("app:toast", { message: "Картинка в картинке недоступна для этого видео или браузера.", kind: "error" });
      return;
    }
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch (error) { emit("app:toast", { message: `Не удалось открыть PiP: ${error.message}`, kind: "error" }); }
  });

  timelineWrap.addEventListener("pointerdown", (event) => {
    if (!video.currentSrc) return;
    isDragging = true;
    timeline.classList.add("dragging");
    timeline.setPointerCapture(event.pointerId);
    seekTo(event.clientX);
    showTooltip(event.clientX);
  });
  timelineWrap.addEventListener("pointermove", (event) => {
    showTooltip(event.clientX);
    if (isDragging) seekTo(event.clientX);
  });
  timelineWrap.addEventListener("pointerup", (event) => {
    if (!isDragging) return;
    seekTo(event.clientX);
    isDragging = false;
    timeline.classList.remove("dragging");
  });
  timelineWrap.addEventListener("pointercancel", () => {
    isDragging = false;
    timeline.classList.remove("dragging");
  });
  timelineWrap.addEventListener("pointerleave", () => {
    if (!isDragging) $("#seekTooltip").classList.remove("is-visible");
  });
  timeline.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      video.currentTime = Math.max(0, Math.min(video.duration || currentDuration, video.currentTime + (event.key === "ArrowRight" ? 5 : -5)));
      updateTimeline();
    }
  });

  ["pointermove", "pointerdown", "touchstart"].forEach((eventName) => card.addEventListener(eventName, showControls, { passive: true }));
  stage.addEventListener("click", (event) => {
    if (event.target.closest("button, input, select, .timeline-wrap")) return;
    togglePlayback();
  });
  video.addEventListener("play", updatePlayState);
  video.addEventListener("pause", updatePlayState);
  video.addEventListener("ended", () => { updatePlayState(); emit("player:ended", { report: currentReport }); });
  video.addEventListener("timeupdate", updateTimeline);
  video.addEventListener("durationchange", updateTimeline);
  video.addEventListener("progress", updateTimeline);
  video.addEventListener("loadedmetadata", updateTimeline);
  video.addEventListener("error", () => {
    if (video.currentSrc) emit("app:toast", { message: "Видео не удалось загрузить. Проверьте прямую ссылку и доступность файла.", kind: "error" });
  });
  document.addEventListener("keydown", (event) => {
    if (document.querySelector("dialog[open]")) return;
    const target = event.target;
    if (target.matches("input, textarea, select, [contenteditable='true']")) return;
    if (target.id === "timeline") return;
    const key = event.key.toLowerCase();
    if (event.code === "Space" || key === "k") {
      event.preventDefault();
      togglePlayback();
      flashFeedback(video.paused ? "ph-play" : "ph-pause", video.paused ? "Воспроизведение" : "Пауза");
    } else if (event.shiftKey && key === "n") {
      event.preventDefault();
      emit("player:next");
    } else if (event.shiftKey && key === "p") {
      event.preventDefault();
      emit("player:previous");
    } else if (!event.shiftKey && key === "arrowleft") {
      event.preventDefault();
      video.currentTime = Math.max(0, video.currentTime - 5);
      flashFeedback("ph-rewind", "Назад на 5 секунд");
      updateTimeline();
    } else if (!event.shiftKey && key === "arrowright") {
      event.preventDefault();
      video.currentTime = Math.min(video.duration || currentDuration, video.currentTime + 5);
      flashFeedback("ph-fast-forward", "Вперёд на 5 секунд");
      updateTimeline();
    } else if (key === "m") {
      video.muted = !video.muted;
      updateMuteIcon();
    } else if (key === "f") {
      $("#fullscreenButton").click();
    } else if (key === "arrowup") {
      event.preventDefault();
      adjustVolume(0.05);
    } else if (key === "arrowdown") {
      event.preventDefault();
      adjustVolume(-0.05);
    }
  });
  document.addEventListener("fullscreenchange", () => {
    const button = $("#fullscreenButton");
    button.innerHTML = document.fullscreenElement ? '<i class="ph ph-corners-in" aria-hidden="true"></i>' : '<i class="ph ph-corners-out" aria-hidden="true"></i>';
    button.setAttribute("aria-label", document.fullscreenElement ? "Выйти из полного экрана" : "На весь экран");
  });

  updateMuteIcon();
  updatePlayState();
  window.VideoPlayer = { setReport, flashFeedback, formatTime };
})();

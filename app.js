(function () {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const CONFIG_KEY = "arduino-video-github-config";
  const WATCHED_KEY = "arduino-video-watched-v1";
  const AUTO_NEXT_KEY = "arduino-video-auto-next";
  let reports = [];
  let activeId = "";
  let activeReport = null;
  let activeVideoIndex = 0;
  let localPreviewActive = false;
  let searchQuery = "";
  let editingId = "";
  let selectedVideoFile = null;
  let previewObjectUrl = "";
  let currentSourceTab = "file";
  let pendingDeleteId = "";
  let pendingAssetUploaded = false;
  let busy = false;
  let autoNext = localStorage.getItem(AUTO_NEXT_KEY) === "true";
  let fileDuration = "";
  let linkDuration = "";

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character]);
  }

  function slug(value) {
    return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "report";
  }

  function reportId(report, index) {
    if (report.id) return slug(report.id);
    const number = String(report.lab || report.labId || "").match(/\d+/)?.[0];
    return number ? `lab-${number.padStart(2, "0")}` : `report-${index + 1}`;
  }

  function normalizeReport(report, index) {
    const lab = String(report.lab || report.labId || report.id || `LAB_${String(index + 1).padStart(2, "0")}`).toUpperCase();
    const tags = Array.isArray(report.tags) ? report.tags : String(report.tags || "").split(",");
    let video = String(report.video || report.videoUrl || "").trim();
    if (/^javascript:/i.test(video)) video = "";
    const videos = Array.isArray(report.videos) ? report.videos.map((item, videoIndex) => {
      const src = String(typeof item === "string" ? item : item?.src || item?.video || "").trim();
      if (!src || /^javascript:/i.test(src)) return null;
      return {
        label: String(typeof item === "object" && item?.label || `Видео ${videoIndex + 1}`),
        src,
        duration: String(typeof item === "object" && item?.duration || ""),
      };
    }).filter(Boolean) : [];
    if (!videos.length && video) videos.push({ label: "Видео", src: video, duration: String(report.duration || "") });
    if (!video && videos[0]) video = videos[0].src;
    const equipment = Array.isArray(report.equipment) ? report.equipment : String(report.equipment || "").split(";");
    const method = Array.isArray(report.method) ? report.method : String(report.method || "").split(/\r?\n/);
    return {
      ...report,
      id: reportId(report, index),
      lab,
      title: String(report.title || "Без названия"),
      date: String(report.date || ""),
      duration: String(report.duration || "--:--"),
      description: String(report.description || ""),
      objective: String(report.objective || ""),
      equipment: equipment.map((item) => String(item).trim()).filter(Boolean),
      method: method.map((item) => String(item).trim()).filter(Boolean),
      result: String(report.result || ""),
      tags: tags.map((tag) => String(tag).trim()).filter(Boolean),
      video,
      videos,
      code: String(report.code || report.sketch || ""),
    };
  }

  function playerReport(report) {
    if (!report) return null;
    const selected = report.videos?.[activeVideoIndex];
    if (!selected) return report;
    const duration = selected.duration || (activeVideoIndex === 0 ? report.duration : "--:--");
    return { ...report, video: selected.src, duration };
  }

  function loadConfig() {
    try { return JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}"); }
    catch { return {}; }
  }

  function hasConfig() {
    const config = loadConfig();
    return Boolean(config.owner && config.repo && config.token);
  }

  function watchedReports() {
    try { return new Set(JSON.parse(localStorage.getItem(WATCHED_KEY) || "[]")); }
    catch { return new Set(); }
  }

  function saveWatched(id) {
    const watched = watchedReports();
    if (watched.has(id)) return;
    watched.add(id);
    localStorage.setItem(WATCHED_KEY, JSON.stringify([...watched]));
    renderPlaylist();
  }

  function showToast(message, kind = "success", duration = 3600) {
    const toast = document.createElement("div");
    toast.className = `toast${kind === "error" ? " is-error" : ""}`;
    const icon = kind === "error" ? "ph-warning-circle" : "ph-check-circle";
    toast.innerHTML = `<i class="ph ${icon}" aria-hidden="true"></i><span>${escapeHtml(message)}</span>`;
    $("#toastRegion").append(toast);
    window.setTimeout(() => {
      toast.classList.add("is-leaving");
      window.setTimeout(() => toast.remove(), 320);
    }, duration);
  }

  function formatDate(value) {
    if (!value) return "ДАТА НЕ УКАЗАНА";
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "short", year: "numeric" }).format(date).toUpperCase();
  }

  function todayDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function searchableText(report) {
    return [report.lab, report.title, report.description, ...report.tags].join(" ").toLowerCase();
  }

  function renderPlaylist() {
    const filtered = reports.filter((report) => searchableText(report).includes(searchQuery));
    $("#reportCount").textContent = String(reports.length).padStart(2, "0");
    $("#playlistCount").textContent = String(filtered.length).padStart(2, "0");
    const watched = watchedReports();
    $("#playlistList").innerHTML = filtered.map((report) => {
      const active = !localPreviewActive && report.id === activeId;
      const tags = report.tags.slice(0, 2).map((tag) => `<span class="playlist-tag">${escapeHtml(tag)}</span>`).join("");
      return `<button class="playlist-item interactive-card${active ? " is-active" : ""}" type="button" data-report-id="${escapeHtml(report.id)}" aria-current="${active ? "true" : "false"}">
        <span class="playlist-index">${escapeHtml(report.lab)}</span>
        <span class="playlist-copy"><span class="playlist-title">${escapeHtml(report.title)}</span><span class="playlist-tags">${tags}</span></span>
        <span class="playlist-meta"><span class="playlist-duration">${escapeHtml(report.videos?.[0]?.duration || report.duration || "--:--")}</span>${watched.has(report.id) ? '<span class="watched-mark" title="Просмотрено"><i class="ph-bold ph-check" aria-hidden="true"></i></span>' : '<span class="watched-placeholder"></span>'}</span>
      </button>`;
    }).join("");
    $("#playlistEmpty").hidden = filtered.length !== 0;
  }

  function updateAdminActions() {
    $("#detailAdmin").hidden = !activeReport || localPreviewActive || !hasConfig();
  }

  function renderVideoVariants(report) {
    const container = $("#videoVariants");
    const videos = report?.videos || [];
    container.hidden = videos.length < 2;
    container.innerHTML = videos.map((video, index) => {
      const selected = index === activeVideoIndex;
      const icon = selected ? "ph-play-circle" : "ph-play";
      return `<button class="video-variant${selected ? " is-active" : ""}" type="button" data-video-index="${index}" aria-pressed="${selected}"><i class="ph ${icon}" aria-hidden="true"></i>${escapeHtml(video.label)}</button>`;
    }).join("");
  }

  function renderDetails(report) {
    activeReport = report || null;
    $("#detailLab").textContent = report ? report.lab : "—";
    $("#detailDate").textContent = report ? report.date ? formatDate(report.date) : "ПРАКТИЧЕСКАЯ РАБОТА" : "ДАТА НЕ УКАЗАНА";
    $("#detailTitle").textContent = report ? report.title : "Отчёты не найдены";
    $("#detailDescription").textContent = report ? report.description || "Описание пока не добавлено." : "Добавьте отчёт через GitHub или проверьте файл reports.json.";
    $("#detailTags").innerHTML = report ? report.tags.map((tag) => `<span class="tag-chip">${escapeHtml(tag)}</span>`).join("") : "";
    $("#methodSection").hidden = !report || !(report.objective || report.method?.length || report.result);
    $("#methodObjective").textContent = report && report.objective ? `Цель: ${report.objective}` : "";
    $("#methodEquipment").hidden = !report || !report.equipment?.length;
    $("#methodEquipment").textContent = report && report.equipment?.length ? `Оборудование: ${report.equipment.join("; ")}` : "";
    $("#methodSteps").innerHTML = report ? (report.method || []).map((step) => `<li>${escapeHtml(step)}</li>`).join("") : "";
    $("#methodResult").hidden = !report || !report.result;
    $("#methodResult").textContent = report && report.result ? `Результат: ${report.result}` : "";
    renderVideoVariants(report);
    $("#sketchCode").textContent = report && report.code ? report.code : "// Для этой работы скетч не добавлен.";
    $("#codeFilename").textContent = `${report ? slug(report.lab) : "report"}.ino`;
    $("#codeDetails").open = false;
    updateAdminActions();
  }

  function writeHash(report) {
    if (!report) return;
    const nextHash = `#${slug(report.id)}`;
    if (location.hash !== nextHash) history.replaceState(null, "", `${location.pathname}${location.search}${nextHash}`);
  }

  function selectReport(id, syncHash = true) {
    const report = reports.find((item) => item.id === id);
    if (!report) return;
    localPreviewActive = false;
    activeVideoIndex = 0;
    activeId = report.id;
    renderDetails(report);
    VideoPlayer.setReport(playerReport(report));
    renderPlaylist();
    if (syncHash) writeHash(report);
  }

  function moveReport(direction) {
    if (!reports.length) return;
    let index = reports.findIndex((report) => report.id === activeId);
    if (index < 0) index = 0;
    const next = (index + direction + reports.length) % reports.length;
    selectReport(reports[next].id);
  }

  async function loadReports() {
    try {
      const response = await fetch(`./reports.json?t=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const list = Array.isArray(payload) ? payload : payload.reports;
      if (!Array.isArray(list) || list.length === 0) throw new Error("empty report list");
      reports = list.map(normalizeReport);
    } catch {
      reports = [];
      showToast("Не удалось загрузить reports.json. Проверьте, что файл находится рядом с index.html.", "error", 5200);
    }
    const hashId = decodeURIComponent(location.hash.replace(/^#/, ""));
    const hashReport = reports.find((report) => report.id === slug(hashId) || slug(report.lab) === slug(hashId));
    const initial = hashReport || reports[0];
    renderPlaylist();
    if (initial) selectReport(initial.id, false);
    else {
      renderDetails(null);
      VideoPlayer.setReport(null);
    }
    $("#autoNextToggle").checked = autoNext;
    refreshRepositoryLink();
  }

  function refreshRepositoryLink() {
    const config = loadConfig();
    const link = $("#repositoryLink");
    if (config.owner && config.repo) {
      link.href = `https://github.com/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
      link.setAttribute("aria-label", `Репозиторий ${config.owner}/${config.repo}`);
    }
  }

  document.addEventListener("app:toast", (event) => showToast(event.detail.message, event.detail.kind));
  document.addEventListener("fluid:palette", (event) => {
    const names = { cosmos: "Космос", sunset: "Закат", morning: "Утро" };
    showToast(`Палитра изменена: ${names[event.detail.name] || event.detail.name}.`);
  });
  document.addEventListener("player:next", () => moveReport(1));
  document.addEventListener("player:previous", () => moveReport(-1));
  document.addEventListener("player:time", (event) => {
    if (activeReport && event.detail.duration > 0) {
      const duration = VideoPlayer.formatTime(event.detail.duration);
      const selected = activeReport.videos?.[activeVideoIndex];
      if (selected) selected.duration = duration;
      if (!localPreviewActive && activeReport.duration !== duration) {
        activeReport.duration = duration;
        renderPlaylist();
      }
      if (event.detail.percent >= 90) saveWatched(activeReport.id);
    }
  });
  document.addEventListener("player:ended", () => {
    if (activeReport) saveWatched(activeReport.id);
    if (autoNext) moveReport(1);
  });

  $("#playlistList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-report-id]");
    if (button) selectReport(button.dataset.reportId);
  });
  $("#videoVariants").addEventListener("click", (event) => {
    const button = event.target.closest("[data-video-index]");
    if (!button || !activeReport) return;
    activeVideoIndex = Number(button.dataset.videoIndex);
    renderVideoVariants(activeReport);
    VideoPlayer.setReport(playerReport(activeReport));
  });
  $("#reportSearch").addEventListener("input", (event) => {
    searchQuery = event.currentTarget.value.trim().toLowerCase();
    renderPlaylist();
  });
  $("#clearSearchButton").addEventListener("click", () => {
    $("#reportSearch").value = "";
    searchQuery = "";
    renderPlaylist();
    $("#reportSearch").focus();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && !event.target.matches("input, textarea, select") && !$("dialog[open]")) {
      event.preventDefault();
      $("#reportSearch").focus();
    }
  });
  window.addEventListener("hashchange", () => {
    const id = slug(decodeURIComponent(location.hash.replace(/^#/, "")));
    const report = reports.find((item) => item.id === id || slug(item.lab) === id);
    if (report && report.id !== activeId) selectReport(report.id, false);
  });
  $("#autoNextToggle").addEventListener("change", (event) => {
    autoNext = event.currentTarget.checked;
    localStorage.setItem(AUTO_NEXT_KEY, String(autoNext));
    showToast(autoNext ? "Автопереход включён." : "Автопереход выключен.");
  });

  function openDialog(dialog) {
    if (!dialog.open) dialog.showModal();
  }

  function closeDialog(dialog) {
    if (dialog.open) dialog.close();
  }

  function fillSettings() {
    const config = loadConfig();
    $("#githubOwner").value = config.owner || "";
    $("#githubRepo").value = config.repo || "";
    $("#githubBranch").value = config.branch || "main";
    $("#githubToken").value = config.token || "";
  }

  function openSettings() {
    fillSettings();
    openDialog($("#settingsDialog"));
  }

  $("#settingsButton").addEventListener("click", openSettings);
  $("#settingsForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const config = {
      owner: $("#githubOwner").value.trim(),
      repo: $("#githubRepo").value.trim(),
      branch: $("#githubBranch").value.trim() || "main",
      token: $("#githubToken").value.trim(),
    };
    if (!config.owner || !config.repo || !config.token) {
      showToast("Заполните Owner, Repository и токен.", "error");
      return;
    }
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    refreshRepositoryLink();
    updateAdminActions();
    closeDialog($("#settingsDialog"));
    showToast("Настройки GitHub сохранены в этом браузере.");
  });
  $("#clearGithubTokenButton").addEventListener("click", () => {
    const config = loadConfig();
    delete config.token;
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    $("#githubToken").value = "";
    updateAdminActions();
    showToast("Сохранённый токен удалён из этого браузера.");
  });

  $$('[data-close-dialog]').forEach((button) => button.addEventListener("click", () => closeDialog(button.closest("dialog"))));
  $$("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeDialog(dialog);
  }));

  function setSourceTab(name) {
    currentSourceTab = name;
    $$("[data-source-tab]").forEach((button) => {
      const selected = button.dataset.sourceTab === name;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-selected", String(selected));
    });
    $("#filePanel").hidden = name !== "file";
    $("#linkPanel").hidden = name !== "link";
  }

  $$("[data-source-tab]").forEach((button) => button.addEventListener("click", () => setSourceTab(button.dataset.sourceTab)));

  function resetReportForm() {
    $("#reportForm").reset();
    selectedVideoFile = null;
    fileDuration = "";
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = "";
    $("#selectedFile").hidden = true;
    $("#uploadPreview").hidden = true;
    $("#uploadPreview").removeAttribute("src");
    $("#uploadPreview").load();
    $("#linkPreview").pause();
    $("#linkPreview").hidden = true;
    $("#linkPreview").removeAttribute("src");
    $("#linkPreview").load();
    linkDuration = "";
    $("#videoFile").value = "";
    $("#sketchFile").value = "";
    $("#uploadProgress").hidden = true;
    $("#progressBar").style.width = "0%";
    $("#publishButton").disabled = false;
    $("#localPreviewButton").disabled = false;
    $("#uploadModeField").hidden = false;
    $(".tab-list", $("#reportDialog")).hidden = false;
    $("#filePanel").hidden = false;
    $("#linkPanel").hidden = true;
    $("#reportDate").value = todayDate();
    setSourceTab("file");
    setBusy(false);
  }

  function setDialogTitle(text, editing) {
    const title = $("#reportDialogTitle");
    const icon = document.createElement("i");
    icon.className = `ph ${editing ? "ph-pencil-simple" : "ph-upload-simple"}`;
    icon.setAttribute("aria-hidden", "true");
    title.replaceChildren(icon, document.createTextNode(` ${text}`));
    const button = $("#publishButton");
    button.innerHTML = editing
      ? '<i class="ph ph-floppy-disk" aria-hidden="true"></i> Сохранить изменения'
      : '<i class="ph ph-cloud-arrow-up" aria-hidden="true"></i> Опубликовать';
    $(".eyebrow", $("#reportDialog")).textContent = editing ? "РЕДАКТИРОВАНИЕ" : "НОВАЯ ПУБЛИКАЦИЯ";
  }

  function openUpload(report = null) {
    resetReportForm();
    editingId = report ? report.id : "";
    setDialogTitle(report ? "Изменить отчёт" : "Загрузить видеоотчёт", Boolean(report));
    if (report) {
      $("#reportLab").value = report.lab;
      $("#reportDate").value = report.date || todayDate();
      $("#reportTitle").value = report.title;
      $("#reportDescription").value = report.description;
      $("#reportTags").value = report.tags.join(", ");
      $("#reportCode").value = report.code;
      $(".tab-list", $("#reportDialog")).hidden = true;
      $("#filePanel").hidden = true;
      $("#linkPanel").hidden = true;
      $("#uploadModeField").hidden = true;
    }
    openDialog($("#reportDialog"));
  }

  $("#uploadButton").addEventListener("click", () => openUpload());
  $("#placeholderUpload").addEventListener("click", () => openUpload());
  $("#editReportButton").addEventListener("click", () => activeReport && openUpload(activeReport));

  function formatBytes(size) {
    if (!size) return "0 Б";
    const units = ["Б", "КБ", "МБ", "ГБ"];
    const index = Math.min(units.length - 1, Math.floor(Math.log(size) / Math.log(1024)));
    return `${(size / (1024 ** index)).toFixed(index ? 1 : 0)} ${units[index]}`;
  }

  function allowedVideo(file) {
    const extension = file.name.split(".").pop().toLowerCase();
    return ["mp4", "webm", "mov"].includes(extension) || ["video/mp4", "video/webm", "video/quicktime"].includes(file.type);
  }

  function updateUploadMode() {
    const contentsRadio = $('input[name="uploadMode"][value="contents"]');
    const tooLarge = selectedVideoFile && selectedVideoFile.size > GitHubReports.MAX_CONTENTS_BYTES;
    contentsRadio.disabled = Boolean(tooLarge);
    if (tooLarge && contentsRadio.checked) $('input[name="uploadMode"][value="release"]').checked = true;
  }

  function selectVideo(file) {
    if (!file) return;
    if (!allowedVideo(file)) {
      showToast("Выберите видео в формате MP4, WebM или MOV.", "error");
      return;
    }
    if (file.size > GitHubReports.MAX_RELEASE_BYTES) {
      showToast("Размер файла превышает лимит GitHub Release: 2 ГБ.", "error");
      return;
    }
    selectedVideoFile = file;
    fileDuration = "";
    $("#selectedFile").hidden = false;
    $("#selectedFileName").textContent = file.name;
    $("#selectedFileSize").textContent = formatBytes(file.size);
    $("#previewLocalButton").disabled = false;
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = URL.createObjectURL(file);
    const preview = $("#uploadPreview");
    preview.src = previewObjectUrl;
    preview.hidden = false;
    preview.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(preview.duration)) fileDuration = VideoPlayer.formatTime(preview.duration);
    }, { once: true });
    updateUploadMode();
  }

  const videoInput = $("#videoFile");
  const dropZone = $("#dropZone");
  dropZone.addEventListener("click", (event) => {
    if (event.target.closest("#removeFileButton")) return;
    videoInput.click();
  });
  dropZone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      videoInput.click();
    }
  });
  videoInput.addEventListener("change", () => selectVideo(videoInput.files[0]));
  ["dragenter", "dragover"].forEach((eventName) => dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add("is-dragging");
  }));
  ["dragleave", "drop"].forEach((eventName) => dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove("is-dragging");
  }));
  dropZone.addEventListener("drop", (event) => selectVideo(event.dataTransfer.files[0]));
  $("#removeFileButton").addEventListener("click", (event) => {
    event.stopPropagation();
    selectedVideoFile = null;
    fileDuration = "";
    $("#videoFile").value = "";
    $("#selectedFile").hidden = true;
    $("#uploadPreview").pause();
    $("#uploadPreview").hidden = true;
    $("#uploadPreview").removeAttribute("src");
    $("#uploadPreview").load();
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = "";
    updateUploadMode();
  });
  $("#previewLocalButton").addEventListener("click", async () => {
    const preview = currentSourceTab === "file" ? $("#uploadPreview") : $("#linkPreview");
    if (!preview.currentSrc) {
      showToast("Сначала выберите видеофайл.", "error");
      return;
    }
    if (preview.paused) {
      try { await preview.play(); } catch (error) { showToast(`Не удалось запустить предпросмотр: ${error.message}`, "error"); }
    } else preview.pause();
  });

  function setBusy(next) {
    busy = next;
    $("#publishButton").disabled = next;
    $("#localPreviewButton").disabled = next;
    $("#reportForm").setAttribute("aria-busy", String(next));
  }

  function setProgress(label, ratio) {
    const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    $("#uploadProgress").hidden = false;
    $("#progressLabel").textContent = label;
    $("#progressPercent").textContent = `${percent}%`;
    $("#progressBar").style.width = `${percent}%`;
  }

  function readReportFields() {
    const lab = $("#reportLab").value.trim().toUpperCase().replace(/[\s-]+/g, "_");
    const number = lab.match(/\d+/)?.[0];
    const id = number ? `lab-${number.padStart(2, "0")}` : slug(lab);
    return {
      id,
      lab: lab || "LAB_XX",
      title: $("#reportTitle").value.trim(),
      date: $("#reportDate").value,
      description: $("#reportDescription").value.trim(),
      tags: $("#reportTags").value.split(",").map((tag) => tag.trim()).filter(Boolean),
      code: $("#reportCode").value,
    };
  }

  function validatedVideoUrl(value) {
    let parsed;
    try { parsed = new URL(value); } catch { throw new Error("Укажите корректную ссылку на видео."); }
    if (!new Set(["http:", "https:"]).has(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error("Разрешены только публичные ссылки http/https без логина и пароля.");
    }
    return parsed.href;
  }

  function previewLink() {
    let url;
    try { url = validatedVideoUrl($("#videoUrl").value.trim()); }
    catch (error) { showToast(error.message, "error"); return; }
    const preview = $("#linkPreview");
    preview.hidden = false;
    preview.src = url;
    preview.load();
    preview.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(preview.duration)) linkDuration = VideoPlayer.formatTime(preview.duration);
    }, { once: true });
    preview.addEventListener("error", () => showToast("Ссылка не отдала видео. Нужен прямой URL на файл с доступом без авторизации.", "error"), { once: true });
  }

  $("#previewLinkButton").addEventListener("click", previewLink);
  $("#videoUrl").addEventListener("change", () => { linkDuration = ""; });
  $("#sketchFile").addEventListener("change", async (event) => {
    const file = event.currentTarget.files[0];
    if (!file) return;
    try {
      $("#reportCode").value = await file.text();
      showToast(`Скетч ${file.name} добавлен в отчёт.`);
    } catch (error) { showToast(`Не удалось прочитать .ino: ${error.message}`, "error"); }
  });

  function makeAssetName(file, lab) {
    const extension = file.name.match(/\.[a-z0-9]+$/i)?.[0].toLowerCase() || ".mp4";
    const base = file.name.replace(/\.[^.]+$/, "");
    return `${slug(lab)}-${Date.now()}-${slug(base)}${extension}`;
  }

  function measureDuration(source) {
    return new Promise((resolve) => {
      const probe = document.createElement("video");
      const isFile = source instanceof Blob;
      const objectUrl = isFile ? URL.createObjectURL(source) : "";
      let settled = false;
      const finish = (duration) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        probe.pause();
        probe.removeAttribute("src");
        probe.load();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        resolve(duration);
      };
      const timeout = window.setTimeout(() => finish(""), 6000);
      probe.preload = "metadata";
      probe.muted = true;
      probe.addEventListener("loadedmetadata", () => finish(VideoPlayer.formatTime(probe.duration)), { once: true });
      probe.addEventListener("error", () => finish(""), { once: true });
      probe.src = objectUrl || source;
      probe.load();
    });
  }

  function showSettingsForUpload() {
    showToast("Сначала сохраните настройки репозитория и токена.", "error");
    openSettings();
  }

  async function publishReport(event) {
    event.preventDefault();
    if (busy) return;
    const config = loadConfig();
    if (!config.owner || !config.repo || !config.token) {
      showSettingsForUpload();
      return;
    }
    const fields = readReportFields();
    if (!fields.lab || !fields.title || !fields.date) {
      showToast("Заполните номер работы, название и дату.", "error");
      return;
    }
    if (!editingId && currentSourceTab === "file" && !selectedVideoFile) {
      showToast("Выберите видеофайл или переключитесь на вкладку «Добавить по ссылке».", "error");
      return;
    }
    let link = "";
    if (!editingId && currentSourceTab === "link") {
      try { link = validatedVideoUrl($("#videoUrl").value.trim()); }
      catch (error) { showToast(error.message, "error"); return; }
    }

    const client = new GitHubReports.GitHubClient(config);
    pendingAssetUploaded = false;
    setBusy(true);
    setProgress(editingId ? "Синхронизация отчёта" : "Проверка репозитория", 0.04);
    try {
      const manifest = await client.getManifest();
      const serverReports = manifest.reports.map(normalizeReport);
      let updatedReports;
      if (editingId) {
        const index = serverReports.findIndex((report) => report.id === editingId);
        if (index < 0) throw new Error("Отчёт не найден в reports.json. Обновите страницу и попробуйте снова.");
        if (serverReports.some((report) => report.id === fields.id && report.id !== editingId)) {
          throw new Error(`${fields.lab} уже назначен другому отчёту.`);
        }
        const updated = { ...serverReports[index], ...fields };
        updatedReports = [...serverReports];
        updatedReports[index] = updated;
        setProgress("Запись изменений в reports.json", 0.72);
        await client.putManifest(updatedReports, manifest.sha, `Update ${fields.lab} report`);
      } else {
        if (serverReports.some((report) => report.id === fields.id)) {
          throw new Error(`${fields.lab} уже есть в reports.json. Откройте существующий отчёт и нажмите «Изменить».`);
        }
        let video = link;
        let assetId = "";
        let duration = linkDuration || "";
        if (currentSourceTab === "file") {
          const file = selectedVideoFile;
          if (!fileDuration) {
            setProgress("Определение длительности видео", 0.02);
            fileDuration = await measureDuration(file);
          }
          const assetName = makeAssetName(file, fields.lab);
          const mode = $('input[name="uploadMode"]:checked').value;
          if (mode === "release") {
            setProgress("Загрузка видео в GitHub Release", 0);
            const asset = await client.uploadReleaseAsset(new File([file], assetName, { type: file.type }), "video-assets", (ratio) => setProgress("Загрузка видео в GitHub Release", ratio));
            video = asset.browser_download_url;
            assetId = asset.id || "";
            pendingAssetUploaded = true;
          } else {
            setProgress("Загрузка в папку videos/", 0);
            const result = await client.uploadContentsVideo(new File([file], assetName, { type: file.type }), `videos/${assetName}`, (ratio) => setProgress("Загрузка в папку videos/", ratio));
            video = result.content?.download_url || result.content?.html_url || "";
            pendingAssetUploaded = true;
          }
          duration = fileDuration || "";
        } else if (!duration) {
          setProgress("Определение длительности видео", 0.02);
          duration = await measureDuration(link);
        }
        if (!video) throw new Error("GitHub не вернул ссылку на видеофайл.");
        const nextReport = { ...fields, duration: duration || "--:--", video, assetId };
        const commitManifest = currentSourceTab === "file" ? await client.getManifest() : manifest;
        const latestReports = commitManifest.reports.map(normalizeReport);
        if (latestReports.some((report) => report.id === fields.id)) {
          throw new Error(`${fields.lab} уже добавлен другим пользователем. Видео загружено, но запись не перезаписана.`);
        }
        updatedReports = [...latestReports, nextReport];
        setProgress("Обновление списка отчётов", 0.84);
        await client.putManifest(updatedReports, commitManifest.sha, `Add ${fields.lab} video report`);
      }
      reports = updatedReports.map(normalizeReport);
      const saved = reports.find((report) => report.id === fields.id) || reports.find((report) => report.id === editingId);
      editingId = "";
      closeDialog($("#reportDialog"));
      renderPlaylist();
      if (saved) selectReport(saved.id);
      showToast(saved && pendingAssetUploaded ? `${saved.lab}: видео и отчёт опубликованы.` : "Изменения опубликованы в GitHub.");
    } catch (error) {
      const suffix = pendingAssetUploaded ? " Видео уже загружено, но запись в reports.json не обновилась; удалите лишний ассет вручную или повторите публикацию." : "";
      showToast(`${error.message || "Не удалось опубликовать отчёт."}${suffix}`, "error", 6500);
    } finally {
      pendingAssetUploaded = false;
      setBusy(false);
      $("#uploadProgress").hidden = true;
    }
  }

  $("#reportForm").addEventListener("submit", publishReport);

  $("#localPreviewButton").addEventListener("click", () => {
    const fields = readReportFields();
    if (!fields.title) {
      showToast("Введите название отчёта для предпросмотра.", "error");
      return;
    }
    let video = "";
    let previewFile = null;
    if (currentSourceTab === "file") {
      if (!selectedVideoFile) {
        showToast("Выберите видеофайл для локального предпросмотра.", "error");
        return;
      }
      previewFile = selectedVideoFile;
    } else {
      try { video = validatedVideoUrl($("#videoUrl").value.trim()); }
      catch (error) { showToast(error.message, "error"); return; }
    }
    const previewReport = { ...fields, video, previewFile, duration: fileDuration || linkDuration || "--:--" };
    localPreviewActive = true;
    activeVideoIndex = 0;
    activeId = "";
    renderDetails(previewReport);
    VideoPlayer.setReport(previewReport);
    renderPlaylist();
    closeDialog($("#reportDialog"));
    showToast("Локальный предпросмотр. Данные не отправлены в GitHub.");
  });

  $("#deleteReportButton").addEventListener("click", () => {
    if (!activeReport || !hasConfig()) return;
    pendingDeleteId = activeReport.id;
    $("#confirmTitle").textContent = `Удалить ${activeReport.lab}?`;
    $("#confirmCopy").textContent = "Запись исчезнет из reports.json. Файл видео в GitHub Release или videos/ останется в репозитории, чтобы не удалять его без отдельного подтверждения.";
    openDialog($("#confirmDialog"));
  });

  $("#confirmAction").addEventListener("click", async () => {
    if (!pendingDeleteId || busy) return;
    const config = loadConfig();
    const deletingId = pendingDeleteId;
    $("#confirmAction").disabled = true;
    try {
      const client = new GitHubReports.GitHubClient(config);
      const manifest = await client.getManifest();
      const nextReports = manifest.reports.map(normalizeReport).filter((report) => report.id !== deletingId);
      await client.putManifest(nextReports, manifest.sha, `Remove ${deletingId} report`);
      reports = nextReports;
      pendingDeleteId = "";
      closeDialog($("#confirmDialog"));
      renderPlaylist();
      if (reports.length) selectReport(reports[0].id);
      else {
        activeId = "";
        localPreviewActive = false;
        renderDetails(null);
        VideoPlayer.setReport(null);
      }
      showToast("Запись удалена из reports.json. Файл видео оставлен в репозитории.");
    } catch (error) {
      showToast(error.message || "Не удалось удалить запись.", "error");
    } finally {
      $("#confirmAction").disabled = false;
    }
  });

  $("#copyCodeButton").addEventListener("click", async () => {
    const code = activeReport && activeReport.code ? activeReport.code : "";
    if (!code) {
      showToast("В этом отчёте нет кода для копирования.", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      showToast("Скетч скопирован в буфер обмена.");
    } catch {
      const area = document.createElement("textarea");
      area.value = code;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      showToast(copied ? "Скетч скопирован в буфер обмена." : "Не удалось скопировать код.", copied ? "success" : "error");
    }
  });

  loadReports();
})();

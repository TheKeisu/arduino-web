(function () {
  const API_ROOT = "https://api.github.com";
  const MAX_RELEASE_BYTES = 2 * 1024 * 1024 * 1024;
  const MAX_CONTENTS_BYTES = 20 * 1024 * 1024;

  class GitHubRequestError extends Error {
    constructor(message, status, details) {
      super(message);
      this.name = "GitHubRequestError";
      this.status = status;
      this.details = details;
    }
  }

  function encodeBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }

  function decodeBase64(base64) {
    const binary = atob(base64.replace(/\s/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder().decode(bytes);
  }

  function fileToBase64(file) {
    return file.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return btoa(binary);
    });
  }

  function readableError(status, message) {
    if (status === 401) return "GitHub не принял токен. Проверьте Personal Access Token.";
    if (status === 403) return "GitHub запретил запись. Проверьте срок действия токена и право Contents: Read and write.";
    if (status === 404) return "Репозиторий, ветка или файл не найдены. Проверьте Owner, Repository и Branch.";
    if (status === 409 || status === 422) return "GitHub не смог применить изменение. Возможно, файл обновили параллельно; обновите страницу и повторите.";
    return message || `Ошибка GitHub API (${status || "сеть"}).`;
  }

  class GitHubClient {
    constructor(config) {
      this.owner = config.owner.trim();
      this.repo = config.repo.trim();
      this.branch = (config.branch || "main").trim();
      this.token = config.token.trim();
      this.repoPath = `repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
    }

    headers(extra = {}) {
      return {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...extra,
      };
    }

    async request(path, options = {}) {
      let response;
      try {
        response = await fetch(`${API_ROOT}/${path}`, {
          ...options,
          headers: this.headers(options.headers || {}),
        });
      } catch (error) {
        throw new GitHubRequestError("Не удалось связаться с GitHub. Проверьте интернет и CORS/сетевые ограничения.", 0, error);
      }
      const text = await response.text();
      let payload = {};
      try { payload = text ? JSON.parse(text) : {}; } catch { payload = { message: text }; }
      if (!response.ok) {
        throw new GitHubRequestError(readableError(response.status, payload.message), response.status, payload);
      }
      return payload;
    }

    async getManifest() {
      const query = new URLSearchParams({ ref: this.branch });
      try {
        const file = await this.request(`${this.repoPath}/contents/data/reports.json?${query}`);
        const parsed = JSON.parse(decodeBase64(file.content || ""));
        const reports = Array.isArray(parsed) ? parsed : parsed.reports;
        return { reports: Array.isArray(reports) ? reports : [], sha: file.sha, found: true };
      } catch (error) {
        if (error.status === 404) return { reports: [], sha: null, found: false };
        throw error;
      }
    }

    async putManifest(reports, sha, message) {
      const path = `${this.repoPath}/contents/data/reports.json`;
      const payload = {
        message,
        content: encodeBase64(`${JSON.stringify({ version: 1, reports }, null, 2)}\n`),
        branch: this.branch,
      };
      if (sha) payload.sha = sha;
      return this.request(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    }

    async getOrCreateRelease(tagName) {
      const tag = encodeURIComponent(tagName);
      try {
        return await this.request(`${this.repoPath}/releases/tags/${tag}`);
      } catch (error) {
        if (error.status !== 404) throw error;
        return this.request(`${this.repoPath}/releases`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tag_name: tagName,
            target_commitish: this.branch,
            name: "Arduino video reports",
            body: "Video assets for the Arduino reports site.",
            draft: false,
            prerelease: true,
          }),
        });
      }
    }

    uploadWithProgress(url, file, headers, onProgress) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url);
        Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));
        xhr.upload.addEventListener("progress", (event) => {
          if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
        });
        xhr.addEventListener("load", () => {
          let payload = {};
          try { payload = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch { payload = {}; }
          if (xhr.status >= 200 && xhr.status < 300) {
            if (onProgress) onProgress(1);
            resolve(payload);
          } else {
            reject(new GitHubRequestError(readableError(xhr.status, payload.message), xhr.status, payload));
          }
        });
        xhr.addEventListener("error", () => reject(new GitHubRequestError("Сеть прервала загрузку. Проверьте соединение и повторите.", 0)));
        xhr.addEventListener("abort", () => reject(new GitHubRequestError("Загрузка отменена.", 0)));
        xhr.send(file);
      });
    }

    async uploadReleaseAsset(file, tagName, onProgress) {
      if (file.size > MAX_RELEASE_BYTES) throw new Error("GitHub Releases принимает ассеты размером до 2 ГБ.");
      const release = await this.getOrCreateRelease(tagName);
      const uploadUrl = new URL(release.upload_url.split("{")[0]);
      uploadUrl.searchParams.set("name", file.name);
      return this.uploadWithProgress(uploadUrl.toString(), file, this.headers({
        "Content-Type": file.type || "application/octet-stream",
      }), onProgress);
    }

    async uploadContentsVideo(file, path, onProgress) {
      if (file.size > MAX_CONTENTS_BYTES) throw new Error("Для загрузки в videos/ выберите файл не больше 20 МБ или режим GitHub Release.");
      const content = await fileToBase64(file);
      const requestBody = JSON.stringify({
        message: `Add video asset: ${file.name}`,
        content,
        branch: this.branch,
      });
      const encodedPath = path.split("/").map(encodeURIComponent).join("/");
      const url = `${API_ROOT}/${this.repoPath}/contents/${encodedPath}`;
      const response = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", url);
        Object.entries(this.headers({ "Content-Type": "application/json" })).forEach(([key, value]) => xhr.setRequestHeader(key, value));
        xhr.upload.addEventListener("progress", (event) => {
          if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
        });
        xhr.addEventListener("load", () => {
          let payload = {};
          try { payload = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch { payload = {}; }
          if (xhr.status >= 200 && xhr.status < 300) {
            if (onProgress) onProgress(1);
            resolve(payload);
          } else {
            reject(new GitHubRequestError(readableError(xhr.status, payload.message), xhr.status, payload));
          }
        });
        xhr.addEventListener("error", () => reject(new GitHubRequestError("Сеть прервала загрузку. Проверьте соединение и повторите.", 0)));
        xhr.send(requestBody);
      });
      return response;
    }
  }

  window.GitHubReports = { GitHubClient, GitHubRequestError, MAX_CONTENTS_BYTES, MAX_RELEASE_BYTES };
})();

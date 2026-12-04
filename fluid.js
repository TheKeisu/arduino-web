(function () {
  const canvas = document.getElementById("fluid-canvas");
  const palettes = {
    cosmos: {
      bg: [0.03, 0.05, 0.12], c1: [0.09, 0.24, 0.62], c2: [0.27, 0.19, 0.72],
      c3: [0.48, 0.18, 0.68], c4: [0.09, 0.68, 0.72],
    },
    sunset: {
      bg: [0.14, 0.04, 0.09], c1: [0.55, 0.10, 0.24], c2: [0.96, 0.48, 0.22],
      c3: [0.94, 0.36, 0.44], c4: [0.44, 0.18, 0.58],
    },
    morning: {
      bg: [0.98, 0.97, 0.94], c1: [0.76, 0.89, 0.99], c2: [0.99, 0.84, 0.76],
      c3: [0.86, 0.81, 0.98], c4: [0.98, 0.94, 0.84],
    },
  };
  const names = Object.keys(palettes);
  const savedName = localStorage.getItem("arduino-fluid-palette");
  let paletteName = palettes[savedName] ? savedName : "cosmos";
  let target = palettes[paletteName];
  let current = Object.fromEntries(Object.keys(target).map((key) => [key, [...target[key]]]));
  let pointerTarget = [0.5, 0.5];
  let pointer = [...pointerTarget];
  let speed = 1;
  let paused = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let time = 0;
  let lastFrame = 0;
  let rafId = 0;
  let drawGL = null;
  let draw2D = null;
  let gl = null;

  const vertexSource = `
    attribute vec2 a_position;
    varying vec2 v_uv;
    void main() {
      v_uv = a_position * 0.5 + 0.5;
      gl_Position = vec4(a_position, 0.0, 1.0);
    }
  `;
  const fragmentSource = `
    precision highp float;
    varying vec2 v_uv;
    uniform vec2 u_resolution;
    uniform vec2 u_pointer;
    uniform float u_time;
    uniform vec3 u_bg;
    uniform vec3 u_c1;
    uniform vec3 u_c2;
    uniform vec3 u_c3;
    uniform vec3 u_c4;

    float hash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                 mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
    }
    float fbm(vec2 p) {
      float value = 0.0;
      float amplitude = 0.5;
      for (int i = 0; i < 4; i++) {
        value += noise(p) * amplitude;
        p *= 2.02;
        amplitude *= 0.5;
      }
      return value;
    }
    float blob(vec2 p, vec2 center, float radius) {
      float d = length(p - center);
      return 1.0 - smoothstep(radius * 0.22, radius, d);
    }
    void main() {
      vec2 uv = v_uv;
      vec2 q = (uv - 0.5) * vec2(u_resolution.x / u_resolution.y, 1.0);
      float t = u_time;
      vec2 flow = vec2(
        sin(q.y * 3.4 + t * 0.18) + cos(q.x * 2.2 - t * 0.12),
        cos(q.x * 3.0 + t * 0.15) - sin(q.y * 2.5 - t * 0.14)
      ) * 0.028;
      float field = fbm(q * 2.1 + vec2(t * 0.025, -t * 0.018));
      vec2 drift = (u_pointer - 0.5) * vec2(u_resolution.x / u_resolution.y, 1.0) * 0.24;
      q += flow + vec2(field - 0.5, 0.5 - field) * 0.045 + drift;

      vec2 p1 = vec2(-0.43, 0.12) + vec2(sin(t * 0.13), cos(t * 0.11)) * vec2(0.20, 0.16);
      vec2 p2 = vec2(0.36, 0.25) + vec2(cos(t * 0.10 + 1.4), sin(t * 0.12)) * vec2(0.22, 0.18);
      vec2 p3 = vec2(0.12, -0.28) + vec2(sin(t * 0.09 + 2.1), cos(t * 0.14)) * vec2(0.28, 0.18);
      vec2 p4 = vec2(-0.33, -0.33) + vec2(cos(t * 0.12 + 2.6), sin(t * 0.08 + 0.4)) * vec2(0.18, 0.20);
      float b1 = blob(q, p1, 0.68);
      float b2 = blob(q, p2, 0.62);
      float b3 = blob(q, p3, 0.64);
      float b4 = blob(q, p4, 0.54);
      vec3 color = u_bg;
      color = mix(color, u_c1, b1 * 0.72);
      color = mix(color, u_c2, b2 * 0.67);
      color = mix(color, u_c3, b3 * 0.58);
      color = mix(color, u_c4, b4 * 0.56);
      float contour = fbm(q * 4.0 + t * 0.04);
      color += vec3((contour - 0.46) * 0.055);
      float grain = (hash(gl_FragCoord.xy + vec2(fract(t) * 97.0)) - 0.5) * 0.022;
      color += vec3(grain);
      gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
    }
  `;

  function compileShader(context, type, source) {
    const shader = context.createShader(type);
    context.shaderSource(shader, source);
    context.compileShader(shader);
    if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) throw new Error(context.getShaderInfoLog(shader));
    return shader;
  }

  function resizeCanvas(context) {
    const ratio = Math.min(window.devicePixelRatio || 1, 1.75);
    const width = Math.max(1, Math.floor(window.innerWidth * ratio));
    const height = Math.max(1, Math.floor(window.innerHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      if (context) context.viewport(0, 0, width, height);
    }
  }

  function makeWebGLRenderer(context) {
    const program = context.createProgram();
    context.attachShader(program, compileShader(context, context.VERTEX_SHADER, vertexSource));
    context.attachShader(program, compileShader(context, context.FRAGMENT_SHADER, fragmentSource));
    context.linkProgram(program);
    if (!context.getProgramParameter(program, context.LINK_STATUS)) throw new Error(context.getProgramInfoLog(program));
    context.useProgram(program);
    const buffer = context.createBuffer();
    context.bindBuffer(context.ARRAY_BUFFER, buffer);
    context.bufferData(context.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), context.STATIC_DRAW);
    const position = context.getAttribLocation(program, "a_position");
    context.enableVertexAttribArray(position);
    context.vertexAttribPointer(position, 2, context.FLOAT, false, 0, 0);
    const uniforms = {};
    ["u_resolution", "u_pointer", "u_time", "u_bg", "u_c1", "u_c2", "u_c3", "u_c4"].forEach((name) => {
      uniforms[name] = context.getUniformLocation(program, name);
    });
    return (frameTime) => {
      resizeCanvas(context);
      const delta = lastFrame ? Math.min((frameTime - lastFrame) / 1000, 0.05) : 0.016;
      lastFrame = frameTime;
      pointer[0] += (pointerTarget[0] - pointer[0]) * 0.035;
      pointer[1] += (pointerTarget[1] - pointer[1]) * 0.035;
      for (const key of Object.keys(current)) {
        for (let i = 0; i < 3; i++) current[key][i] += (target[key][i] - current[key][i]) * 0.035;
      }
      time += delta * speed;
      context.uniform2f(uniforms.u_resolution, canvas.width, canvas.height);
      context.uniform2f(uniforms.u_pointer, pointer[0], pointer[1]);
      context.uniform1f(uniforms.u_time, time);
      context.uniform3fv(uniforms.u_bg, current.bg);
      context.uniform3fv(uniforms.u_c1, current.c1);
      context.uniform3fv(uniforms.u_c2, current.c2);
      context.uniform3fv(uniforms.u_c3, current.c3);
      context.uniform3fv(uniforms.u_c4, current.c4);
      context.drawArrays(context.TRIANGLES, 0, 6);
    };
  }

  function colorCss(color, alpha = 1) {
    return `rgba(${color.map((value) => Math.round(value * 255)).join(",")},${alpha})`;
  }

  function make2DRenderer(context) {
    return (frameTime) => {
      resizeCanvas(null);
      const ratio = canvas.width / Math.max(1, window.innerWidth);
      const width = window.innerWidth;
      const height = window.innerHeight;
      const delta = lastFrame ? Math.min((frameTime - lastFrame) / 1000, 0.05) : 0.016;
      lastFrame = frameTime;
      pointer[0] += (pointerTarget[0] - pointer[0]) * 0.035;
      pointer[1] += (pointerTarget[1] - pointer[1]) * 0.035;
      for (const key of Object.keys(current)) {
        for (let i = 0; i < 3; i++) current[key][i] += (target[key][i] - current[key][i]) * 0.035;
      }
      time += delta * speed;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = colorCss(current.bg);
      context.fillRect(0, 0, width, height);
      const blobs = [
        ["c1", 0.25 + Math.sin(time * 0.13) * 0.17, 0.39 + Math.cos(time * 0.11) * 0.12, 0.6],
        ["c2", 0.74 + Math.cos(time * 0.1) * 0.18, 0.34 + Math.sin(time * 0.12) * 0.15, 0.58],
        ["c3", 0.58 + Math.sin(time * 0.09 + 2) * 0.18, 0.75 + Math.cos(time * 0.14) * 0.14, 0.58],
        ["c4", pointer[0] * 0.55 + 0.22, (1 - pointer[1]) * 0.45 + 0.26, 0.48],
      ];
      blobs.forEach(([key, x, y, alpha]) => {
        const radius = Math.max(width, height) * (key === "c2" ? 0.52 : 0.48);
        const gradient = context.createRadialGradient(width * x, height * y, 0, width * x, height * y, radius);
        gradient.addColorStop(0, colorCss(current[key], alpha));
        gradient.addColorStop(1, colorCss(current[key], 0));
        context.fillStyle = gradient;
        context.fillRect(0, 0, width, height);
      });
    };
  }

  function scheduleFrame() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(function frame(now) {
      const colorsSettled = Object.keys(current).every((key) => current[key].every((value, index) => Math.abs(value - target[key][index]) < 0.002));
      (drawGL || draw2D)(now);
      if (!paused || !colorsSettled) {
        rafId = requestAnimationFrame(frame);
      } else {
        rafId = 0;
      }
    });
  }

  function setPalette(name) {
    if (!palettes[name]) return;
    paletteName = name;
    target = palettes[name];
    document.body.dataset.theme = name === "morning" ? "light" : "dark";
    document.documentElement.dataset.theme = document.body.dataset.theme;
    document.querySelectorAll("[data-palette]").forEach((button) => {
      button.classList.toggle("is-selected", button.dataset.palette === name);
    });
    localStorage.setItem("arduino-fluid-palette", name);
    document.dispatchEvent(new CustomEvent("fluid:palette", { detail: { name } }));
    scheduleFrame();
  }

  function setPaused(next) {
    paused = next;
    const button = document.getElementById("pauseFlowButton");
    if (button) {
      button.setAttribute("aria-pressed", String(paused));
      button.innerHTML = paused
        ? '<i class="ph ph-play" aria-hidden="true"></i><span>Возобновить фон</span>'
        : '<i class="ph ph-pause" aria-hidden="true"></i><span>Пауза фона</span>';
    }
    if (!paused) scheduleFrame();
  }

  try {
    gl = canvas.getContext("webgl", { alpha: false, antialias: false, powerPreference: "low-power" })
      || canvas.getContext("experimental-webgl");
    if (gl) drawGL = makeWebGLRenderer(gl);
  } catch (error) {
    console.warn("Fluid mesh WebGL fallback:", error.message);
    drawGL = null;
  }
  if (!drawGL) {
    const context = canvas.getContext("2d");
    if (context) draw2D = make2DRenderer(context);
  }

  document.body.dataset.theme = paletteName === "morning" ? "light" : "dark";
  document.documentElement.dataset.theme = document.body.dataset.theme;
  document.querySelectorAll("[data-palette]").forEach((button) => button.addEventListener("click", () => setPalette(button.dataset.palette)));
  document.getElementById("flowSpeed").addEventListener("input", (event) => {
    speed = Number(event.currentTarget.value);
    document.getElementById("flowSpeedValue").value = `${speed.toFixed(1)}×`;
    document.getElementById("flowSpeedValue").textContent = `${speed.toFixed(1)}×`;
  });
  document.getElementById("pauseFlowButton").addEventListener("click", () => setPaused(!paused));
  const dock = document.getElementById("paletteDock");
  const dockToggle = document.getElementById("paletteToggle");
  const dockControls = document.getElementById("paletteControls");
  dockToggle.addEventListener("click", () => {
    const expanded = dockToggle.getAttribute("aria-expanded") === "true";
    dockToggle.setAttribute("aria-expanded", String(!expanded));
    dockControls.hidden = expanded;
    dock.classList.toggle("is-collapsed", expanded);
  });
  window.addEventListener("resize", () => {
    resizeCanvas(gl);
    if (!paused) scheduleFrame();
  });
  window.addEventListener("pointermove", (event) => {
    pointerTarget = [event.clientX / Math.max(1, window.innerWidth), 1 - event.clientY / Math.max(1, window.innerHeight)];
  }, { passive: true });
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    gl = null;
    drawGL = null;
    const context = canvas.getContext("2d");
    if (context) draw2D = make2DRenderer(context);
    scheduleFrame();
  });
  setPaused(paused);
  setPalette(paletteName);
  scheduleFrame();

  window.FluidMesh = { setPalette, setPaused, palettes };
})();

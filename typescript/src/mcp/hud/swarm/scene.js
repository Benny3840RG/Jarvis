// How loud a clip of his voice is, 50 times a second, from 0 to 1 against its own loudest moment.
function swarmLoudness(samples, rate) {
  const step = Math.max(1, Math.round(rate / 50));
  const levels = [];
  for (let start = 0; start < samples.length; start += step) {
    const end = Math.min(samples.length, start + step);
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += samples[i] * samples[i];
    levels.push(Math.sqrt(sum / (end - start)));
  }
  const loudest = levels.reduce((most, level) => Math.max(most, level), 0);
  return loudest > 0.001
    ? levels.map((level) => Math.min(1, level / (loudest * 0.8)))
    : levels.map(() => 0);
}

// Where one point of the swarm wants to be. `history` is his recent loudness, newest first.
function swarmTarget(mode, bee, time, sky, history) {
  const { width, horizon, sun } = sky;
  const middle = width / 2;
  const level = history[0] || 0;
  if (mode === "listening") {
    const angle = bee.a * Math.PI * 2 + time * (0.4 + bee.b * 0.8);
    const wide =
      sun + 14 + bee.c * bee.c * (50 + 190 * level) + Math.sin(bee.a * 40 + time * 8) * 16 * level;
    const reach = Math.min(wide, middle / 1.12 - 4 - bee.d * 12, horizon - 4 - bee.d * 12);
    return {
      x: middle + Math.cos(angle) * reach * 1.12,
      y: horizon - Math.abs(Math.sin(angle)) * reach,
      glow: 0.75,
    };
  }
  // A window with little height keeps the shape clear of the sun as well as the header.
  const top = sky.top;
  const room = Math.max(60, horizon - sun - 20 - top);
  const radius = Math.min(width * 0.36, room * 0.4);
  const centre = top + room / 2;
  if (mode === "thinking") {
    // Three tilted rings, spinning.
    const ring = Math.floor(bee.d * 3);
    const angle = bee.a * Math.PI * 2 + time * (1.5 + ring * 0.35);
    const tilt = (ring * Math.PI) / 3 + time * 0.25;
    const size = radius * (0.95 + bee.b * 0.1);
    const x = Math.cos(angle) * size;
    const y = Math.sin(angle) * size * 0.32;
    return {
      x: middle + x * Math.cos(tilt) - y * Math.sin(tilt),
      y: centre + x * Math.sin(tilt) + y * Math.cos(tilt),
      glow: 0.8,
    };
  }
  if (mode === "speaking") {
    // A globe made of rings. Each word leaves the middle and travels out to the poles.
    const rings = 34;
    const height = ((Math.floor(bee.b * rings) + 0.5) / rings) * 2 - 1;
    const heard = history[Math.floor(Math.abs(height) * (history.length - 1))] || 0;
    const across = Math.sqrt(1 - height * height);
    const spin = bee.a * Math.PI * 2 + time * 0.5;
    const size = radius * (0.72 + heard * 0.5 + (bee.c - 0.5) * 0.05);
    const depth = Math.sin(spin) * across;
    const near = 5 / (5 + depth);
    return {
      x: middle + Math.cos(spin) * across * size * near,
      y: centre + (height * 0.94 + depth * 0.2) * size * near,
      glow: (0.45 + heard * 0.55) * near * near,
    };
  }
  // Nothing on: a flock wandering the sky.
  const along = time * 0.32 - bee.a * 2.6;
  const spread = (0.25 + 0.75 * Math.abs(Math.sin(bee.a * 5 + time * 0.3))) * room * 0.17;
  const turn = bee.b * Math.PI * 2 + time * (0.3 + bee.c * 0.5);
  return {
    x:
      middle + Math.sin(along * 0.9) * width * 0.34 + Math.cos(turn) * spread * (0.4 + bee.c) * 1.5,
    y: centre + Math.sin(along * 1.7 + 1) * room * 0.24 + Math.sin(turn) * spread * (0.4 + bee.c),
    glow: 0.6,
  };
}

/**
 * The dusk harbour and the swarm over it. `read()` answers each frame with what NOLAN is doing
 * ("idle", "listening", "thinking" or "speaking") and how loud it is, from 0 to 1.
 */
function startSwarm(canvas, sunButton, water, read) {
  const screen = canvas.getContext("2d");
  // The harbour changes slowly, so it is painted here every third frame and copied across,
  // which leaves the time for the swarm.
  const backdrop = document.createElement("canvas");
  const scenery = backdrop.getContext("2d");
  if (!screen || !scenery) return { stop() {} };
  let context = screen;
  let painted = 0;
  const random = (n) => {
    const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const bees = Array.from({ length: 2800 }, (_, i) => ({
    a: random(i),
    b: random(i + 5000),
    c: random(i + 9000),
    d: random(i + 13000),
    x: NaN,
    y: NaN,
    vx: 0,
    vy: 0,
    colour: i % 7 === 0 ? "#8fb4ff" : i % 3 === 0 ? "#fff0d8" : "#ffb45c",
  }));
  const history = new Array(48).fill(0);
  const waves = [];
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let crowd = bees.length;
  let pace = 16;
  let last = 0;
  let mode = "";
  let swell = 0;
  let frame = 0;
  let sky = null;

  function measure() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const horizon = height - water.offsetHeight;
    const sun = sunButton.offsetHeight;
    sky = { width, height, horizon, sun, top: Math.min(76, horizon * 0.14) };
  }

  function band(from, to, stops, y, height) {
    const fill = context.createLinearGradient(0, from, 0, to);
    stops.forEach(([at, colour]) => fill.addColorStop(at, colour));
    context.fillStyle = fill;
    context.fillRect(0, y, sky.width, height);
  }

  function drawHarbour(time) {
    const { width, height, horizon, sun } = sky;
    const middle = width / 2;
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    band(
      0,
      horizon,
      [
        [0, "#070b1c"],
        [0.4, "#17164a"],
        [0.7, "#4b1f5c"],
        [0.88, "#a93a4e"],
        [1, "#ff8d45"],
      ],
      0,
      horizon,
    );
    band(
      horizon,
      height,
      [
        [0, "#4d2146"],
        [0.25, "#17163c"],
        [1, "#070b1c"],
      ],
      horizon,
      height - horizon,
    );
    context.fillStyle = "#fff";
    for (let i = 0; i < 130; i += 1) {
      context.globalAlpha = (0.25 + 0.5 * random(i + 70)) * (0.6 + 0.4 * Math.sin(time * 1.5 + i));
      context.fillRect(random(i) * width, random(i + 300) * horizon * 0.55, 1.6, 1.6);
    }
    context.globalCompositeOperation = "lighter";
    context.fillStyle = "#ff9a55";
    for (let i = 0; i < 15; i += 1) {
      const angle = Math.PI * (1 + (i + 0.5) / 15 + Math.sin(time * 0.12 + i * 2) * 0.025);
      const half = 0.025 + 0.03 * random(i + 20);
      const length = Math.hypot(horizon, middle) * 1.1;
      context.globalAlpha = 0.045 + swell * 0.12 * random(i + 8);
      context.beginPath();
      context.moveTo(middle, horizon);
      context.lineTo(
        middle + Math.cos(angle - half) * length,
        horizon + Math.sin(angle - half) * length,
      );
      context.lineTo(
        middle + Math.cos(angle + half) * length,
        horizon + Math.sin(angle + half) * length,
      );
      context.fill();
    }
    context.globalAlpha = 1;
    const reach = sun * 2.1 + swell * 170;
    const glow = context.createRadialGradient(middle, horizon, sun * 0.6, middle, horizon, reach);
    glow.addColorStop(0, `rgba(255,190,110,${0.5 + swell * 0.4})`);
    glow.addColorStop(1, "rgba(255,90,60,0)");
    context.fillStyle = glow;
    context.fillRect(middle - reach, horizon - reach, reach * 2, reach);
    context.globalCompositeOperation = "source-over";
    context.fillStyle = "#0b0a20";
    for (let x = 0; x < width; x += 8) {
      const side = Math.abs(x / width - 0.5) * 2;
      const top = Math.max(0, side - 0.2) * 44 + (random(x) > 0.6 ? random(x + 1) * 20 : 3) * side;
      context.fillRect(x, horizon - top, 9, top + 1);
    }
    context.globalCompositeOperation = "lighter";
    for (let i = 0; i < width / 7; i += 1) {
      const x = random(i + 3) * width;
      const side = Math.abs(x / width - 0.5) * 2;
      if (side < 0.32) continue;
      context.fillStyle = random(i + 40) > 0.8 ? "#8fb4ff" : "#ffc67a";
      context.globalAlpha = 0.9;
      context.fillRect(x, horizon - random(i + 90) * (side - 0.2) * 36 - 2, 2, 2);
      context.globalAlpha = 0.14;
      context.fillRect(x + Math.sin(time * 1.3 + i) * 2, horizon + 2, 2, 12 + random(i) * 14);
    }
    // The sun on the water. On a phone the words sit over it, so it stays faint there.
    const strength = width < 760 ? 0.2 : 0.75;
    context.fillStyle = "#ffa04f";
    for (let i = 0, y = horizon + 4; y < height; i += 1, y += 5 + i * 0.3) {
      const down = (y - horizon) / (height - horizon);
      const beat = 0.5 + 0.5 * Math.sin(time * 3 + i * 1.9);
      const length =
        Math.min(sun * 1.05, width * 0.25) * (1 - down * 0.5) * (0.35 + beat * 0.25 + swell * 0.5);
      context.globalAlpha = strength * (1 - down);
      context.fillRect(middle - length + Math.sin(time + i) * 8 * down, y, length * 2, 2.6);
    }
  }

  function draw(time, still) {
    const now = read();
    const { width, horizon, sun } = sky;
    const middle = width / 2;
    const changed = now.mode !== mode;
    if (changed && mode && !still) waves.push(time);
    mode = now.mode;
    history.unshift(now.level);
    history.pop();
    swell += (now.level - swell) * 0.25;
    if (still || painted % 3 === 0) {
      context = scenery;
      drawHarbour(time);
      context = screen;
    }
    painted += 1;
    context.globalAlpha = 1;
    context.globalCompositeOperation = "copy";
    context.drawImage(backdrop, 0, 0, sky.width, sky.height);
    context.globalCompositeOperation = "lighter";
    while (waves.length && time - waves[0] > 1.6) waves.shift();
    context.strokeStyle = "#ffd199";
    waves.forEach((begun) => {
      const spent = Math.max(0, (time - begun) / 1.6);
      context.globalAlpha = 0.7 * (1 - spent);
      context.lineWidth = 3 * (1 - spent) + 0.5;
      context.beginPath();
      context.arc(middle, horizon, sun + spent * width * 0.55, Math.PI, 0);
      context.stroke();
    });
    // While he talks the swarm has to keep up with the words; the rest of the time it can drift.
    const pull = mode === "speaking" ? 0.05 : 0.018;
    // Fewer points are drawn a little bigger, so a thinned swarm still looks full.
    const bulk = Math.sqrt(bees.length / crowd);
    for (let i = 0; i < crowd; i += 1) {
      const bee = bees[i];
      const goal = swarmTarget(mode, bee, time, sky, history);
      if (still || Number.isNaN(bee.x)) {
        bee.x = goal.x;
        bee.y = goal.y;
      } else {
        if (changed) {
          const angle = bee.d * Math.PI * 2;
          bee.vx += Math.cos(angle) * (3 + bee.c * 12);
          bee.vy += Math.sin(angle) * (3 + bee.c * 12);
        }
        const tug = pull * (0.7 + bee.b * 1.3);
        bee.vx = (bee.vx + (goal.x - bee.x) * tug) * 0.8;
        bee.vy = (bee.vy + (goal.y - bee.y) * tug) * 0.8;
        bee.x += bee.vx;
        bee.y += bee.vy;
      }
      const size = (1.2 + bee.c * 1.6) * bulk;
      context.fillStyle = bee.colour;
      context.globalAlpha = Math.min(1, goal.glow * (0.6 + 0.6 * bee.d));
      context.fillRect(bee.x, bee.y, size, size);
      if (i % 2 && bee.y < horizon && Math.abs(bee.x - middle) < Math.min(170, width * 0.3)) {
        context.globalAlpha = width < 760 ? 0.05 : 0.18;
        context.fillRect(
          bee.x + Math.sin(time * 2 + bee.y * 0.1) * 4,
          horizon + (horizon - bee.y) * 0.42,
          size * 2.4,
          1.2,
        );
      }
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
  }

  function resize() {
    measure();
    const sharpness = crowd < 2200 ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.max(1, Math.round(sky.width * sharpness));
    canvas.height = Math.max(1, Math.round(sky.height * sharpness));
    backdrop.width = canvas.width;
    backdrop.height = canvas.height;
    screen.setTransform(sharpness, 0, 0, sharpness, 0, 0);
    scenery.setTransform(sharpness, 0, 0, sharpness, 0, 0);
    painted = 0;
  }

  function tick(stamp) {
    frame = window.requestAnimationFrame(tick);
    const gap = stamp - last;
    // With reduced motion the picture still changes with what he is doing, once a second.
    if (calm.matches) {
      if (gap < 1000 && read().mode === mode) return;
      last = stamp;
      draw(2, true);
      return;
    }
    last = stamp;
    // Thin the swarm when the device cannot keep up, so talking to him never stutters.
    if (gap > 0 && gap < 250) {
      pace = pace * 0.95 + gap * 0.05;
      if (pace > 26 && crowd > 1400) {
        crowd -= 300;
        pace = 16;
        resize();
      }
    }
    draw(stamp / 1000, false);
  }

  window.addEventListener("resize", resize);
  if (typeof window.ResizeObserver === "function")
    new window.ResizeObserver(resize).observe(canvas);
  resize();
  frame = window.requestAnimationFrame(tick);
  return {
    stop() {
      window.cancelAnimationFrame(frame);
    },
  };
}

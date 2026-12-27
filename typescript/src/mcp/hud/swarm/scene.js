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
  if (mode === "listening" || mode === "muted") {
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
  const radius = Math.min(width * (width < 760 ? 0.31 : 0.36), room * 0.4);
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
 * The swarm, over the sky painted by sky.js. `read()` answers each frame with what NOLAN is doing
 * ("idle", "listening", "muted", "thinking" or "speaking") and how loud it is, from 0 to 1.
 */
function startSwarm(canvas, skyCanvas, sunButton, water, read) {
  const context = canvas.getContext("2d");
  if (!context) return { stop() {} };
  // The sky changes slowly, so it is painted every second frame, which leaves the time for the swarm.
  const heavens = startSky(skyCanvas);
  const shore = document.createElement("canvas");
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
  const swells = new Array(35).fill(0);
  const waves = [];
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let crowd = bees.length;
  let pace = 16;
  let last = 0;
  let started = 0;
  let mode = "";
  let swell = 0;
  let busy = 0;
  let detail = 1;
  let frame = 0;
  let sky = null;

  function measure() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const horizon = height - water.offsetHeight;
    const sun = sunButton.offsetHeight;
    sky = { width, height, horizon, sun, top: Math.min(76, horizon * 0.14) };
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
    swells.unshift(swell);
    swells.pop();
    busy += ((mode === "thinking" ? 1 : 0) - busy) * (still ? 1 : 0.04);
    if (heavens && (still || painted % 2 === 0))
      heavens.draw(sky, time, [swells[0], swells[9], swells[20], swells[34]], busy);
    painted += 1;
    context.globalAlpha = 1;
    context.clearRect(0, 0, sky.width, sky.height);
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
    context.setTransform(sharpness, 0, 0, sharpness, 0, 0);
    if (heavens) {
      paintShore(shore, sky, sharpness);
      heavens.resize(sky, sharpness * detail, shore);
    }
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
    // Ease off when the device cannot keep up, so talking to him never stutters.
    if (!started) started = stamp;
    // The first moments are the page loading, not the device struggling.
    if (gap > 0 && gap < 250 && stamp - started > 3000) {
      pace = pace * 0.95 + gap * 0.05;
      if (pace > 26 && (detail > 0.5 || crowd > 1400)) {
        // The sky softens first: it is the bigger job, and cloud hides it well.
        if (detail > 0.5) detail -= 0.25;
        else crowd -= 300;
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

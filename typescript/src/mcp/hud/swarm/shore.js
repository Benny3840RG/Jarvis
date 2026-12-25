// The near shore, after Lake Wellington in Gippsland: old gums, paperbarks and reeds on low ground,
// and a shed with its light on. It is drawn once, in silhouette, and sky.js moves it in the wind and
// reflects it in the lake.
const SHORE_TALL = 0.62; // how much of the sky the drawing covers

function paintShore(canvas, sky, scale) {
  const { width, horizon, sun } = sky;
  const tall = horizon * SHORE_TALL;
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(tall * scale));
  const pen = canvas.getContext("2d");
  if (!pen) return;
  pen.setTransform(scale, 0, 0, scale, 0, 0);
  pen.lineCap = "round";
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const middle = width / 2;
  // Room between the sun and the edge of the window.
  const room = middle - sun;
  const unit = Math.min(horizon, 760) * (width < 760 ? 0.72 : 1);
  const DARK = "#0b0817";

  // Gum leaves hang, in ragged clumps with sky between them.
  function leaves(x, y, size, paint, sunward) {
    const count = Math.round(24 + size * 2.4);
    for (let i = 0; i < count; i += 1) {
      const angle = random() * Math.PI * 2;
      const out = Math.pow(random(), 0.62) * size * (0.75 + 0.45 * random());
      const across = Math.cos(angle) * out;
      const rise = Math.sin(angle) * out * 0.74;
      pen.fillStyle = sunward * across > size * 0.5 && random() > 0.6 ? "#3b1829" : paint;
      pen.beginPath();
      pen.ellipse(
        x + across,
        y + rise,
        size * (0.03 + random() * 0.05) + 0.4,
        size * (0.1 + random() * 0.13) + 0.8,
        (random() - 0.5) * 1.1,
        0,
        Math.PI * 2,
      );
      pen.fill();
    }
  }
  // A tapering, wandering limb. Returns points along it, so more can grow from them.
  function limb(x, y, angle, length, thick, paint) {
    const points = [];
    const steps = 12;
    let heading = angle;
    let turn = (random() - 0.5) * 0.12;
    pen.strokeStyle = paint;
    for (let i = 0; i < steps; i += 1) {
      turn = turn * 0.7 + (random() - 0.5) * 0.17;
      heading += turn + (-Math.PI / 2 - heading) * 0.04;
      const nx = x + (Math.cos(heading) * length) / steps;
      const ny = y + (Math.sin(heading) * length) / steps;
      pen.lineWidth = Math.max(0.6, thick * (1 - (i / steps) * 0.72));
      pen.beginPath();
      pen.moveTo(x, y);
      pen.lineTo(nx, ny);
      pen.stroke();
      x = nx;
      y = ny;
      points.push({ x, y, heading, thick: pen.lineWidth });
    }
    return points;
  }
  // A tall trunk with limbs at different heights, each carrying its own clumps.
  function gum(x, height, paint, bare) {
    const thick = height * 0.05;
    const sunward = x < middle ? 1 : -1;
    // The butt flares into the ground.
    pen.fillStyle = paint;
    pen.beginPath();
    pen.moveTo(x - thick, tall + 2);
    pen.quadraticCurveTo(
      x - thick * 0.5,
      tall - height * 0.02,
      x - thick * 0.42,
      tall - height * 0.09,
    );
    pen.lineTo(x + thick * 0.42, tall - height * 0.09);
    pen.quadraticCurveTo(x + thick * 0.5, tall - height * 0.02, x + thick, tall + 2);
    pen.fill();
    const trunk = limb(
      x,
      tall,
      -Math.PI / 2 + (random() - 0.5) * 0.16,
      height * 0.86,
      thick,
      paint,
    );
    let hand = random() > 0.5 ? 1 : -1;
    for (let i = 4; i < trunk.length; i += 1) {
      const from = trunk[i];
      const up = i / (trunk.length - 1);
      if (i < 10 && random() < 0.16) continue;
      hand = -hand;
      const length = height * (0.36 - up * 0.2) * (0.75 + random() * 0.5);
      const out = -Math.PI / 2 + hand * (0.95 - up * 0.4 + (random() - 0.5) * 0.35);
      const arm = limb(from.x, from.y, out, length, from.thick * 0.62, paint);
      const forks = bare ? 4 : 3;
      for (let k = 0; k < forks; k += 1) {
        const at = arm[5 + Math.floor(random() * 7)];
        const twig = limb(
          at.x,
          at.y,
          at.heading + (random() - 0.5) * 1.5,
          length * (0.28 + random() * 0.24),
          at.thick * 0.6,
          paint,
        );
        const tip = twig[twig.length - 1];
        if (!bare) leaves(tip.x, tip.y, height * (0.034 + random() * 0.034), paint, sunward);
      }
      const end = arm[arm.length - 1];
      if (!bare) leaves(end.x, end.y, height * (0.05 + random() * 0.035), paint, sunward);
    }
    const top = trunk[trunk.length - 1];
    if (!bare) leaves(top.x, top.y - height * 0.03, height * 0.075, paint, sunward);
  }
  // Paperbarks: several crooked stems under one low, dense, lumpy crown.
  function paperbark(x, height, paint) {
    const sunward = x < middle ? 1 : -1;
    for (let i = 0; i < 5; i += 1) {
      const stem = limb(
        x + (i - 2) * height * 0.06,
        tall,
        -Math.PI / 2 + (i - 2) * 0.2,
        height * (0.55 + random() * 0.3),
        height * 0.05,
        paint,
      );
      const tip = stem[stem.length - 1];
      leaves(tip.x, tip.y, height * (0.2 + random() * 0.1), paint, sunward);
      leaves(stem[8].x, stem[8].y, height * 0.17, paint, sunward);
    }
  }
  // Black swans, out where the light is.
  function swan(x, size, facing) {
    pen.fillStyle = DARK;
    pen.strokeStyle = DARK;
    pen.beginPath();
    pen.ellipse(x, tall - size * 0.16, size * 0.52, size * 0.24, -0.1 * facing, 0, Math.PI * 2);
    pen.fill();
    pen.lineWidth = Math.max(0.8, size * 0.1);
    pen.beginPath();
    pen.moveTo(x + facing * size * 0.42, tall - size * 0.2);
    pen.bezierCurveTo(
      x + facing * size * 0.82,
      tall - size * 0.42,
      x + facing * size * 0.34,
      tall - size * 0.72,
      x + facing * size * 0.56,
      tall - size * 0.98,
    );
    pen.lineTo(x + facing * size * 0.78, tall - size * 0.9);
    pen.stroke();
  }

  // Far trees along the low ground, getting taller away from the sun.
  for (let i = 0; i < width / 11; i += 1) {
    const x = random() * width;
    const side = (Math.abs(x - middle) - sun * 0.9) / room;
    if (side < 0.04) continue;
    const size = unit * (0.008 + 0.028 * side * (0.4 + random()));
    leaves(x, tall - size * 0.6, size, side < 0.4 ? "#4a1c33" : "#2c1229", 0);
  }
  pen.fillStyle = "#2c1229";
  for (let x = 0; x < width; x += 3) {
    const side = Math.max(0, (Math.abs(x - middle) - sun * 0.9) / room);
    pen.fillRect(x, tall - unit * 0.012 * side - 0.6, 3.5, unit * 0.02);
  }

  // The shed: gable roof, lean-to, water tank, and somebody home.
  const wide = unit * 0.135;
  const high = wide * 0.42;
  const shed = middle + sun + room * (width < 760 ? 0.4 : 0.36);
  if (width >= 760) gum(shed + wide * 0.86, unit * 0.27, "#130c1f", false);
  pen.fillStyle = DARK;
  pen.beginPath();
  pen.moveTo(shed - wide * 0.5, tall + 1);
  pen.lineTo(shed - wide * 0.5, tall - high * 0.72);
  pen.lineTo(shed - wide * 0.54, tall - high * 0.7);
  pen.lineTo(shed - wide * 0.14, tall - high * 1.22);
  pen.lineTo(shed + wide * 0.26, tall - high * 0.7);
  pen.lineTo(shed + wide * 0.62, tall - high * 0.5);
  pen.lineTo(shed + wide * 0.62, tall - high * 0.44);
  pen.lineTo(shed + wide * 0.58, tall - high * 0.46);
  pen.lineTo(shed + wide * 0.58, tall + 1);
  pen.fill();
  pen.fillRect(shed - wide * 0.78, tall - high * 0.58, wide * 0.2, high * 0.6);
  // The last of the sun along the roof.
  pen.strokeStyle = "#c4553f";
  pen.lineWidth = Math.max(0.8, wide * 0.011);
  pen.beginPath();
  pen.moveTo(shed - wide * 0.54, tall - high * 0.7);
  pen.lineTo(shed - wide * 0.14, tall - high * 1.22);
  pen.stroke();
  const lamp = pen.createRadialGradient(
    shed,
    tall - high * 0.36,
    1,
    shed,
    tall - high * 0.36,
    wide * 0.3,
  );
  lamp.addColorStop(0, "rgba(255,176,84,0.3)");
  lamp.addColorStop(1, "rgba(255,150,60,0)");
  pen.globalCompositeOperation = "source-atop";
  pen.fillStyle = lamp;
  pen.fillRect(shed - wide, tall - high * 1.5, wide * 2, high * 1.5);
  pen.globalCompositeOperation = "source-over";
  pen.fillStyle = "#ffd08a";
  pen.fillRect(shed - wide * 0.09, tall - high * 0.52, wide * 0.19, high * 0.32);
  pen.fillStyle = DARK;
  pen.fillRect(shed, tall - high * 0.52, Math.max(1, wide * 0.012), high * 0.32);

  // The big ones frame the lake. A phone has room for one on each shore.
  const side = (share) => middle - sun - room * share;
  const other = (share) => middle + sun + room * share;
  paperbark(side(0.34), unit * 0.085, "#170e22");
  paperbark(side(0.47), unit * 0.11, "#130c1f");
  if (width >= 760) paperbark(other(0.17), unit * 0.06, "#1f1128");
  gum(side(0.6), unit * 0.25, "#130c1f", false);
  if (width >= 760) {
    gum(side(0.73), unit * 0.33, "#100a1c", true);
    gum(other(0.72), unit * 0.36, "#100a1c", false);
  }
  gum(side(0.93), unit * 0.52, DARK, false);
  gum(other(width < 760 ? 1.06 : 0.96), unit * 0.48, DARK, false);

  const bird = unit * 0.026;
  swan(side(0.1), bird, 1);
  swan(side(0.17), bird * 0.85, 1);
  if (width >= 760) swan(side(0.2), bird * 0.8, -1);

  // Reeds stand along the water, thickest at the edges.
  for (let i = 0; i < width * 1.1; i += 1) {
    const x = random() * width;
    const share = (Math.abs(x - middle) - sun) / room;
    if (share < 0.12 || random() > share * 1.3) continue;
    const near = share * share;
    const height = unit * (0.006 + 0.036 * near * (0.35 + random()));
    const lean = (random() - 0.4) * height * 0.35;
    pen.strokeStyle = DARK;
    pen.lineWidth = 0.7 + near * 0.9;
    pen.beginPath();
    pen.moveTo(x, tall + 1);
    pen.quadraticCurveTo(x, tall - height * 0.6, x + lean, tall - height);
    pen.stroke();
    if (random() > 0.72 && near > 0.2) {
      pen.lineWidth = 1.6 + near;
      pen.beginPath();
      pen.moveTo(x + lean * 0.8, tall - height * 0.86);
      pen.lineTo(x + lean, tall - height);
      pen.stroke();
    }
  }
}

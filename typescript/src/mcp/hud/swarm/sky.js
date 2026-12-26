// The living sky behind the swarm: cloud lit from below by the sun, the Milky Way, far
// ranges, the shore from shore.js, and the lake that reflects them. It is painted by the graphics chip.
const SKY_SHADER = `
precision highp float;
uniform vec2 size;      // the window, in page pixels
uniform float sharp;    // canvas pixels per page pixel
uniform float horizon;  // page pixels from the top
uniform float sun;      // the sun's radius, in page pixels
uniform float time;
uniform vec4 voice;     // how loud he was: now, and three moments before
uniform float busy;     // 1 while he thinks
uniform sampler2D shore; // the trees and the shed, drawn by shore.js
uniform float tall;     // how much of the sky that drawing covers
uniform float narrow;   // 1 on a phone, where the words sit over the middle of the water

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float cloudy(vec2 p) {
  float sum = 0.0, part = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += part * noise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3;
    part *= 0.5;
  }
  return sum;
}
// Each word leaves the sun and travels out through the cloud.
float spoken(float far) {
  float at = clamp(far * 2.2, 0.0, 3.0);
  if (at < 1.0) return mix(voice.x, voice.y, at);
  if (at < 2.0) return mix(voice.y, voice.z, at - 1.0);
  return mix(voice.z, voice.w, at - 2.0);
}
// The Southern Cross and the Pointers, where they sit from the eastern side of Lake Wellington
// at the end of dusk in early September, up to the left of the sunset.
vec3 star(vec2 q, float bright, vec3 tint) {
  float d = length(q) * horizon * mix(1.0, 0.85, narrow);
  return tint * bright * (exp(-d * d * 0.24) * 1.35 + exp(-d * 0.34) * 0.30);
}
vec2 crossAt() { return mix(vec2(-0.72, 0.66), vec2(-0.27, 0.70), narrow); }
vec3 southernCross(vec2 p) {
  vec2 q = (p - crossAt()) / mix(1.0, 0.62, narrow);
  vec3 sum = vec3(0.0);
  sum += star(q - vec2(-0.0519, 0.0046), 1.00, vec3(0.80, 0.88, 1.0)); // Acrux
  sum += star(q - vec2(0.0117, 0.0356), 0.86, vec3(0.80, 0.88, 1.0)); // Mimosa
  sum += star(q - vec2(0.0476, -0.0076), 0.78, vec3(1.0, 0.74, 0.52)); // Gacrux
  sum += star(q - vec2(0.0127, -0.0355), 0.52, vec3(0.80, 0.88, 1.0)); // Imai
  sum += star(q - vec2(-0.0105, -0.0159), 0.34, vec3(1.0, 0.84, 0.68)); // Ginan
  sum += star(q - vec2(-0.0228, 0.2650), 1.10, vec3(1.0, 0.92, 0.76)); // Rigil Kentaurus
  sum += star(q - vec2(0.0005, 0.1941), 0.92, vec3(0.80, 0.88, 1.0)); // Hadar
  return sum;
}
// p.x is measured from the sun and p.y up from the horizon; 1 is the height of the sky.
vec3 sky(vec2 p, float stars) {
  float up = clamp(p.y, 0.0, 1.0);
  float far = length(p * vec2(0.75, 1.15));
  float warm = exp(-far * 2.1);
  vec3 colour = mix(vec3(0.93, 0.40, 0.24), vec3(0.50, 0.13, 0.33), smoothstep(0.0, 0.24, up));
  colour = mix(colour, vec3(0.13, 0.08, 0.31), smoothstep(0.14, 0.52, up));
  colour = mix(colour, vec3(0.016, 0.027, 0.095), smoothstep(0.40, 0.98, up));
  colour *= 0.62 + 0.38 * exp(-abs(p.x) * 0.9);
  colour += vec3(1.0, 0.50, 0.20) * warm * 0.42;

  if (stars > 0.0) {
    float night = smoothstep(0.25, 0.75, up);
    vec2 along = mat2(0.40, -0.92, 0.92, 0.40) * (p - crossAt());
    float band = exp(-along.y * along.y * 22.0);
    float dust = cloudy(along * vec2(2.6, 5.0) + 3.0);
    colour += night * band * (vec3(0.30, 0.27, 0.46) * smoothstep(0.30, 0.75, dust)
            + vec3(0.34, 0.20, 0.24) * smoothstep(0.52, 0.85, dust));
    // The made-up stars give way to the real ones.
    vec2 cross_ = (p - crossAt() - vec2(0.0, 0.10)) * vec2(1.7, 0.85);
    night *= 1.0 - 0.78 * exp(-dot(cross_, cross_) * 34.0);
    for (int i = 0; i < 2; i++) {
      vec2 grid = p * (i == 0 ? 95.0 : 46.0);
      vec2 cell = floor(grid);
      float pick = hash(cell + float(i) * 51.0);
      vec2 spot = fract(grid) - 0.5 - (vec2(hash(cell + 9.0), hash(cell + 17.0)) - 0.5) * 0.7;
      float lit = step(i == 0 ? 0.90 - band * 0.16 : 0.955, pick);
      float beat = 0.7 + 0.3 * sin(time * (1.0 + pick * 2.0) + pick * 90.0);
      colour += night * lit * beat * exp(-dot(spot, spot) * (i == 0 ? 90.0 : 60.0))
              * mix(vec3(0.75, 0.84, 1.0), vec3(1.0, 0.87, 0.70), hash(cell + 3.0));
    }
  }

  // A sheet of cloud seen from below: it closes up towards the horizon.
  vec2 sheet = vec2(p.x, 0.85) / (up + 0.16);
  sheet = sheet * vec2(0.62, 1.15) + vec2(time * 0.012, -time * 0.006);
  sheet += 0.55 * vec2(noise(sheet * 1.3 + time * 0.02), noise(sheet * 1.3 + 40.0));
  float thick = cloudy(sheet * 1.35);
  float cover = smoothstep(0.43, 0.70, thick) * smoothstep(0.0, 0.10, up)
              * (1.0 - 0.62 * smoothstep(0.55, 1.0, up));
  vec2 clear = p - crossAt() - vec2(0.02, 0.08);
  cover *= 1.0 - 0.75 * exp(-dot(clear, clear) * 22.0);
  // Thinner towards the sun means that edge faces the light.
  float toSun = cloudy((sheet + vec2(-p.x * 0.55, 0.26)) * 1.35);
  float edge = clamp((thick - toSun) * 3.4 + 0.30, 0.0, 1.0);
  float word = spoken(far);
  vec3 shade = mix(vec3(0.20, 0.07, 0.21), vec3(0.035, 0.045, 0.165), smoothstep(0.05, 0.6, up));
  vec3 fire = mix(vec3(1.0, 0.64, 0.30), vec3(0.86, 0.23, 0.33), smoothstep(0.05, 0.75, far));
  vec3 cloud = shade + fire * edge * (0.95 * exp(-far * 1.15) + 0.10);
  cloud += mix(vec3(1.0, 0.62, 0.30), vec3(0.98, 0.36, 0.52), clamp(far, 0.0, 1.0))
         * word * (0.25 + edge) * 0.85 * exp(-far * 0.9);
  // Thinking: a cool light turns over slowly inside the cloud.
  cloud += vec3(0.20, 0.36, 0.95) * busy * (0.2 + edge) * 0.9
         * smoothstep(0.45, 0.8, noise(sheet * 0.9 + vec2(time * 0.5, -time * 0.35)));
  colour = mix(colour, cloud, cover * 0.94);
  // Darker where the swarm flies, so he always stands out.
  vec2 swarm = (p - vec2(0.0, 0.60)) / vec2(0.62, 0.36);
  colour *= 1.0 - 0.42 * exp(-dot(swarm, swarm) * 1.1);

  if (stars > 0.0) colour += southernCross(p) * (1.0 - cover * 0.6);

  // Light spilling past the cloud. The gaps in it make the beams, so they shift as it drifts.
  float around = atan(p.x, p.y + 0.02);
  float beam = noise(vec2(around * 5.0 + time * 0.03, time * 0.05))
             * noise(vec2(around * 13.0 - time * 0.04, 4.0));
  colour += vec3(1.0, 0.55, 0.30) * beam * exp(-far * 2.4) * (0.34 + word * 0.9);
  float near = max(0.0, length(p) - sun / horizon);
  colour += vec3(1.0, 0.66, 0.34) * exp(-near * 9.0) * (0.42 + voice.x * 0.55);
  return colour;
}
// Returns how solid the land is, and its colour.
vec4 land(vec2 p) {
  float haze = exp(-abs(p.x) * 1.1);
  float soft = 1.5 / horizon;
  // The ranges, a long way off, and higher to the right.
  float ridge = 0.016 + (0.034 + 0.052 * smoothstep(-0.5, 1.0, p.x)) * noise(vec2(p.x * 2.3 + 8.0, 1.0))
              + 0.010 * noise(vec2(p.x * 9.0, 5.0));
  vec4 found = vec4(mix(vec3(0.30, 0.11, 0.27), vec3(0.80, 0.33, 0.26), haze),
                    0.88 * smoothstep(soft, -soft, p.y - ridge));
  ridge = 0.007 + 0.022 * noise(vec2(p.x * 3.4 + 31.0, 2.0));
  vec3 near = mix(vec3(0.17, 0.065, 0.19), vec3(0.52, 0.19, 0.20), haze);
  float solid = smoothstep(soft, -soft, p.y - ridge);
  found = vec4(mix(found.rgb, near, solid), max(found.a, solid));
  // The near shore, with the wind in the tops of the trees.
  float reach = p.y / tall;
  float wind = (sin(time * 0.8 + p.x * 5.0) + 0.5 * sin(time * 1.9 + p.x * 17.0)) * reach * reach * 0.009;
  vec2 spot = vec2((p.x + wind) * horizon / size.x + 0.5, reach);
  vec4 bush = texture2D(shore, spot) * step(reach, 0.995);
  return vec4(mix(found.rgb, bush.rgb / max(bush.a, 0.001), bush.a), max(found.a, bush.a));
}
void main() {
  vec2 at = vec2(gl_FragCoord.x / sharp, size.y - gl_FragCoord.y / sharp);
  vec2 p = vec2(at.x - size.x * 0.5, horizon - at.y) / horizon;
  vec3 colour;
  if (p.y >= 0.0) {
    colour = sky(p, 1.0);
    vec4 ground = land(p);
    colour = mix(colour, ground.rgb, ground.a);
    // Mist where the land meets the water.
    colour += vec3(0.95, 0.42, 0.28) * exp(-p.y * 60.0) * 0.16 * exp(-abs(p.x) * 0.8);
  } else {
    float deep = -p.y;
    float down = (at.y - horizon) / (size.y - horizon);
    float away = 1.0 / (deep + 0.035);
    vec2 wave = vec2(p.x * away * 1.5, away * 2.6);
    float swell = noise(wave + vec2(time * 0.25, time * 0.9)) - 0.5;
    float chop = noise(wave * vec2(2.3, 3.1) - vec2(time * 0.5, -time * 1.4)) - 0.5;
    float tilt = swell * 0.65 + chop * 0.35;
    vec2 back = vec2(p.x + tilt * (0.03 + deep * 0.22), deep * 1.05 + abs(tilt) * (0.05 + deep * 0.5));
    colour = sky(back, 0.0);
    vec4 ground = land(vec2(back.x, deep * 1.25 + tilt * 0.035));
    colour = mix(colour, ground.rgb * 1.15, ground.a * 0.85);
    colour *= mix(vec3(0.66, 0.58, 0.72), vec3(0.20, 0.19, 0.34), smoothstep(0.0, 0.65, down));
    // The sun's road across the water.
    float road = sun / horizon * (0.62 + deep * 0.5);
    float spark = smoothstep(0.02, 0.30, swell * 0.5 + chop * 0.7 + 0.08);
    float shine = exp(-pow(p.x / road, 2.0) * 1.6) * spark * (0.55 + voice.y * 0.9);
    colour += vec3(1.0, 0.58, 0.27) * shine * exp(-down * 2.0) * mix(0.95, 0.30, narrow);
    // Calm and dark where the words are.
    colour = mix(colour, vec3(0.022, 0.030, 0.090), smoothstep(0.0, mix(0.50, 0.16, narrow), down) * mix(0.66, 0.84, narrow));
  }
  float vignette = 1.0 - 0.32 * pow(length((at / size - vec2(0.5, 0.55)) * vec2(1.15, 1.0)), 2.5) * 2.0;
  colour *= vignette;
  colour = colour / (1.0 + max(colour - 0.75, 0.0) * 0.55);
  colour += (hash(gl_FragCoord.xy + fract(time) * 61.0) - 0.5) / 160.0;
  gl_FragColor = vec4(colour, 1.0);
}`;

/** Returns null where the browser has no WebGL; the page then shows its plain dusk colours. */
function startSky(canvas) {
  const names = [
    "size",
    "sharp",
    "horizon",
    "sun",
    "time",
    "voice",
    "busy",
    "narrow",
    "shore",
    "tall",
  ];
  let gl = null;
  let at = null;
  let sharp = 1;
  let trees = null;
  function build() {
    at = null;
    gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false });
    if (!gl) return;
    const program = gl.createProgram();
    [
      [
        gl.VERTEX_SHADER,
        "attribute vec2 spot; void main() { gl_Position = vec4(spot, 0.0, 1.0); }",
      ],
      [gl.FRAGMENT_SHADER, SKY_SHADER],
    ].forEach(([kind, source]) => {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    });
    gl.bindAttribLocation(program, 0, "spot");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    at = Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)]));
  }
  function plant() {
    if (!at || !trees) return;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, trees);
    [
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    ].forEach(([setting, value]) => gl.texParameteri(gl.TEXTURE_2D, setting, value));
  }
  build();
  canvas.hidden = !at;
  if (!at) return null;
  // A phone takes the graphics away from a page left in the background, and gives them back later.
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    at = null;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    build();
    plant();
    canvas.hidden = !at;
  });
  return {
    resize(sky, scale, shore) {
      trees = shore;
      sharp = scale;
      canvas.width = Math.max(1, Math.round(sky.width * scale));
      canvas.height = Math.max(1, Math.round(sky.height * scale));
      plant();
    },
    draw(sky, time, voice, busy) {
      if (!at) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(at.size, sky.width, sky.height);
      gl.uniform1f(at.sharp, sharp);
      gl.uniform1f(at.horizon, sky.horizon);
      gl.uniform1f(at.sun, sky.sun);
      gl.uniform1f(at.time, time);
      gl.uniform4f(at.voice, voice[0], voice[1], voice[2], voice[3]);
      gl.uniform1f(at.busy, busy);
      gl.uniform1i(at.shore, 0);
      gl.uniform1f(at.tall, SHORE_TALL);
      gl.uniform1f(at.narrow, sky.width < 760 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

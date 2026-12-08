// Procedural sky: one full screen triangle, no geometry buffers at all.

struct SkyVSOut {
  @builtin(position) clip : vec4f,
  @location(0) dir : vec3f,
};

@vertex
fn vsSky(@builtin(vertex_index) vi : u32) -> SkyVSOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let ndc = p[vi];
  var out : SkyVSOut;
  out.clip = vec4f(ndc, 0.999, 1.0);
  let far = scene.invViewProj * vec4f(ndc, 1.0, 1.0);
  let world = far.xyz / far.w;
  out.dir = normalize(world - scene.camPosFov.xyz);
  return out;
}

const SUN_REF = 3.4;      // the sun intensity render.js runs at, so the sky dims with the sun

@fragment
fn fsSky(in : SkyVSOut) -> @location(0) vec4f {
  let d = normalize(in.dir);
  let up = clamp(d.z, 0.0, 1.0);
  let sunDir = normalize(scene.sunDirPow.xyz);
  let sun = max(dot(d, sunDir), 0.0);
  // The whole sky is sunlight, so turning the sun down darkens the sky too (R06).
  let day = clamp(scene.sunDirPow.w / SUN_REF, 0.0, 1.25);

  // zenith to horizon, then a warm band low in the sky on the sun's side
  var col = mix(vec3f(0.42, 0.60, 0.86), vec3f(0.030, 0.095, 0.30), pow(up, 0.55));
  let sunFlat = normalize(vec2f(sunDir.x, sunDir.y) + vec2f(1e-4, 0.0));
  let az = max(dot(normalize(d.xy + vec2f(1e-5, 0.0)), sunFlat), 0.0);
  col = mix(col, vec3f(0.95, 0.72, 0.46), pow(1.0 - up, 3.5) * pow(az, 2.5) * 0.85 * day);
  // a thin haze sitting exactly on the horizon line
  col = mix(col, vec3f(0.66, 0.75, 0.87), pow(1.0 - up, 14.0) * 0.80);

  // glow, then the disc itself
  col += vec3f(1.0, 0.80, 0.55) * (pow(sun, 8.0) * 0.30 + pow(sun, 120.0) * 1.30) * day;
  col += vec3f(9.5, 8.2, 6.0) * smoothstep(0.9986, 0.9996, sun) * day;

  // nebula banding from fbm so the sky is never a flat gradient, and stars in the dark part
  let n = fbm3(d * 2.6 + vec3f(0.0, 0.0, scene.params.x * 0.004), 4u);
  col += vec3f(0.04, 0.08, 0.15) * smoothstep(0.05, 0.80, n) * (0.25 + 0.75 * up);
  let cell = floor(d * 300.0);
  let star = fract(sin(dot(vec2f(cell.x + cell.z * 0.37, cell.y - cell.z * 0.21),
    vec2f(12.9898, 78.233))) * 43758.5453);
  let dark = 1.0 - smoothstep(0.15, 0.55, luminance(col));
  if (star > 0.9982 && up > 0.10) { col += vec3f(0.70, 0.82, 1.0) * dark * up; }

  // Below the horizon the island hangs over the cloud sea. Projecting the ray onto a plane
  // gives the parallax that makes it read as a surface far below instead of a backdrop.
  if (d.z < 0.0) {
    let proj = d.xy / max(-d.z, 0.05);
    let t = clamp(-d.z * 2.2, 0.0, 1.0);
    let drift = scene.params.x * 0.008;
    let swirl = fbm3(vec3f(proj * 0.55 + vec2f(drift, drift * 0.4), scene.params.x * 0.010), 4u);
    let puff = clamp(swirl * 1.45 + 0.45, 0.0, 1.0);
    let deck = vec3f(0.78, 0.85, 0.98) * (0.30 + 1.05 * puff) * (0.35 + 0.70 * day);
    // distant cloud deck sinks into the horizon haze, which keeps the noise from aliasing
    let fade = 1.0 - smoothstep(2.0, 7.0, length(proj));
    col = mix(col, deck, t * 0.95 * fade);
  }
  // Everything above is scattered sunlight, so dimming the sun dims the whole sky (R06).
  return vec4f(col * mix(0.30, 1.0, min(day, 1.0)), 1.0);
}

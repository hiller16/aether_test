// Shared structures and helpers. Concatenated with one pass module per shader module,
// so this file declares no entry points.

struct Scene {
  viewProj : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  sunViewProj : mat4x4<f32>,
  camPosFov : vec4f,      // xyz camera position, w fov in radians
  sunDirPow : vec4f,      // xyz direction to the sun, w intensity (R06 turns this down)
  camRight : vec4f,       // xyz camera right, w near plane
  camUp : vec4f,          // xyz camera up, w far plane
  params : vec4f,         // x time, y shadow texel, z flags (bit0 shadow), w exposure
  params2 : vec4f,        // x bloom strength, y bloom cut, z bloom spread, w unused
};

struct Mats {
  albedo : array<vec4<f32>, 16>,   // rgb albedo, w roughness
  params : array<vec4<f32>, 16>,   // x metalness, y emissive, z emissive gain, w spare
  ambient : vec4<f32>,             // rgb sky ambient, w ground bounce
  fog : vec4<f32>,                 // rgb fog colour, w density
  ghost : vec4<f32>,               // rgb of the placement preview, w alpha (green / red)
};

// One instance: where it is, how it is turned, and the two animation scalars.
// The locations match the instance vertex buffer (stride 48 B, offsets 0 / 16 / 32).
struct Inst {
  @location(4) posScale : vec4f,   // xyz world position of the cell centre, w uniform scale
  @location(5) quat : vec4f,       // orientation
  @location(6) misc : vec4f,       // x part base, y phase, z emissive factor, w flags
};

// The combined geometry lives in a storage buffer so a single draw can render every part: the
// instance carries the vertex offset of its own part, which the fixed function index step cannot.
// Two vec4 per vertex (32 B) matches src/mesh.js: a = (position.xyz, palette index),
// b = (normal.xyz, emissive / displacement hint).
struct VGeom {
  a : vec4f,
  b : vec4f,
};

@group(0) @binding(0) var<uniform> scene : Scene;
@group(0) @binding(1) var<uniform> mats : Mats;
@group(0) @binding(2) var shadowMap : texture_depth_2d;
@group(0) @binding(3) var shadowSampler : sampler_comparison;
@group(0) @binding(4) var rockNoise : texture_2d<f32>;
@group(0) @binding(5) var detailNoise : texture_2d<f32>;
@group(0) @binding(6) var cloudNoise : texture_2d<f32>;
@group(0) @binding(7) var noiseSampler : sampler;
@group(0) @binding(8) var<uniform> perm : array<u32, 128>;
@group(0) @binding(9) var hdrTex : texture_2d<f32>;
@group(0) @binding(10) var hdrSampler : sampler;
@group(0) @binding(11) var<storage, read> geom : array<VGeom>;

// The GPU field of src/field.js: one vec4 per logic cell (fluidRender, heatRender, prevFluid,
// radiance). The bind group always points this slot at the buffer a frame's dispatches leave the
// data in, so a shader never has to know which half of the ping-pong it is reading. Modules that
// do not want it declare nothing; the compute module redeclares 12..15 for its own use.
@group(0) @binding(12) var<storage, read> glowField : array<vec4<f32>>;

// World space is one unit per cell in x, y and z, so a voxel index is the floored position.
fn glowIndex(p : vec3f) -> u32 {
  let x = clamp(i32(floor(p.x)), 0, 31);
  let y = clamp(i32(floor(p.y)), 0, 31);
  let z = clamp(i32(floor(p.z)), 0, 7);
  return u32(x) + 32u * (u32(y) + 32u * u32(z));
}

// What a part actually emits. Instance misc.w packs the palette index with a selector:
//   sel 0  the CPU factor, which is also the ceiling every other mode is scaled by
//   sel 1  the fluid field, so a pipe run lights up where the GPU says fluid is
//   sel 2  the heat field, dilated by one voxel so the glow reaches past the machine
// sel >= 3 or an emissive ceiling of 0 turns a part off, which is what keeps the terrain, the
// cloud sea and the placement preview from picking up glow while they pass through the field.
fn emissiveOf(sel : f32, cpu : f32, p : vec3f) -> f32 {
  if (cpu <= 0.0 || sel < 0.5 || sel > 2.5) { return cpu; }
  let v = glowField[glowIndex(p)];
  if (sel < 1.5) { return cpu * clamp(v.x + max(v.x - v.z, 0.0) * 0.35, 0.0, 1.5); }
  return cpu * clamp(v.w * 1.15, 0.0, 1.5);
}

// A geometry vertex. material.x indexes the palette, material.y is an emissive/displacement hint.
struct VIn {
  @location(0) pos : vec3f,
  @location(1) nrm : vec3f,
  @location(2) mat : vec2f,
};

struct VSOut {
  @builtin(position) clip : vec4f,
  @location(0) world : vec3f,
  @location(1) normal : vec3f,
  @location(2) matEmissive : vec2f,   // palette index, emissive factor
  @location(3) depth : f32,
};

fn qrot(q : vec4f, v : vec3f) -> vec3f {
  let t = cross(q.xyz, v) * 2.0;
  return v + q.w * t + cross(q.xyz, t);
}

// 3D value noise built from the same permutation table the CPU generated.
// perm is the 512 byte permutation table of mesh.js packed into 128 u32 (little endian)
fn permAt(i : u32) -> u32 { return (perm[(i >> 2u) & 127u] >> ((i & 3u) * 8u)) & 255u; }

fn hash3(i : vec3i) -> f32 {
  let a = permAt(u32(i.x) * 7u + u32(i.y) * 37u + u32(i.z) * 113u);
  let b = permAt(u32(i.z) * 13u + u32(i.x) * 59u + u32(i.y) * 23u);
  return f32(a ^ (b << 3u)) / 255.0;
}

fn vnoise(p : vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  var n = mix(
    mix(mix(hash3(i), hash3(i + vec3i(1, 0, 0)), u.x),
        mix(hash3(i + vec3i(0, 1, 0)), hash3(i + vec3i(1, 1, 0)), u.x), u.y),
    mix(mix(hash3(i + vec3i(0, 0, 1)), hash3(i + vec3i(1, 0, 1)), u.x),
        mix(hash3(i + vec3i(0, 1, 1)), hash3(i + vec3i(1, 1, 1)), u.x), u.y), u.z);
  return n * 2.0 - 1.0;
}

fn fbm3(p : vec3f, oct : u32) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var freq = 1.0;
  var norm = 0.0;
  for (var i = 0u; i < oct; i = i + 1u) {
    sum = sum + vnoise(p * freq) * amp;
    norm = norm + amp;
    amp = amp * 0.5;
    freq = freq * 2.03;
  }
  return sum / norm;
}

const PI = 3.14159265;

fn distributionGGX(nDotH : f32, rough : f32) -> f32 {
  let a = rough * rough;
  let a2 = a * a;
  let d = max(nDotH * nDotH * (a2 - 1.0) + 1.0, 1e-5);
  return a2 / (PI * d * d);
}

fn geometrySmith(nDotV : f32, nDotL : f32, rough : f32) -> f32 {
  let r = rough + 1.0;
  let k = (r * r) / 8.0;
  return (nDotV / (nDotV * (1.0 - k) + k)) * (nDotL / (nDotL * (1.0 - k) + k));
}

fn fresnelSchlick(u : f32, f0 : vec3f) -> vec3f {
  return f0 + (vec3f(1.0) - f0) * pow(1.0 - u, 5.0);
}

// 3x3 PCF over the 2048 squared shadow map. No early return on the sampled path: a return that
// depends on the pixel would leave textureSampleCompare in non-uniform control flow.
fn shadowFactor(world : vec3f, nDotL : f32) -> f32 {
  if (scene.params.z < 0.5) { return 1.0; }        // shadow pass disabled (R07 comparison)
  let sp = scene.sunViewProj * vec4f(world, 1.0);
  let ndc = sp.xyz / max(sp.w, 1e-4);
  let uvRaw = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let inside = select(0.0, 1.0,
    uvRaw.x >= 0.0 && uvRaw.x <= 1.0 && uvRaw.y >= 0.0 && uvRaw.y <= 1.0);
  let uv = clamp(uvRaw, vec2f(0.0), vec2f(1.0));
  // Depth runs from near 1 to far 140 in an orthographic box around the island, so one unit of
  // NDC depth is about 0.068 m. The old 0.0016..0.0060 range was 11..40 texels of slack and
  // swallowed every part shorter than a belt deck, which is why nothing looked shadowed.
  let bias = max(0.00022, 0.00095 * (1.0 - nDotL));
  let t = scene.params.y;
  var sum = 0.0;
  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      sum = sum + textureSampleCompareLevel(shadowMap, shadowSampler, uv + vec2f(f32(x), f32(y)) * t,
        ndc.z - bias);
    }
  }
  return mix(1.0, sum / 9.0, inside);
}

fn luminance(c : vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

fn acesTonemap(c : vec3f) -> vec3f {
  return clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

fn toSrgb(c : vec3f) -> vec3f {
  return mix(c * 12.92, 1.055 * pow(max(c, vec3f(1e-5)), vec3f(1.0 / 2.4)) - 0.055,
    step(vec3f(0.0031308), c));
}

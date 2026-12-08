// Heat haze (plan 8, pass 13): rebuild the world position of the surface behind this pixel from
// the resolved depth, walk a short way back along the view ray through the heat field, and shift
// the HDR sample by the transverse gradient of the heat it passed through. Cold pixels therefore
// keep their exact sample and only the air above a hot machine moves (R09).
//
// binding 2 carries the resolved scene depth in this pass (see gpu.bgDistort), which is declared
// in common.wgsl as shadowMap; binding 12 is the field, binding 9 the HDR scene.

struct FMeta {
  dims : vec4f,     // x grid x, y grid y, z grid z, w voxel count
  heat : vec4f,     // x diffusion, y decay toward ambient, z machine boundary force, w ambient C
  fluid : vec4f,    // x diffusion, y boundary injection, z decay, w upwind inflow
  flow : vec4f,     // x flow reference, y heat reference, z haze gain, w unused
  haze : vec4f,     // x haze reach (m), y haze cut, z gradient footprint (m), w unused
};

// glowField (binding 12) comes from common.wgsl; only the field metadata is declared here.
@group(0) @binding(15) var<uniform> fm : FMeta;

const HAZE_GXU : u32 = 32u;
const HAZE_GYU : u32 = 32u;
const HAZE_PLANE : u32 = 1024u;
const HAZE_GXI : i32 = 32;
const HAZE_GYI : i32 = 32;
const HAZE_GZI : i32 = 8;

// The radiance channel (.w) is the heat dilated by one voxel, so the shimmer reaches past the
// machine that made it instead of stopping dead at its silhouette. One read, for the cheap test.
fn glowCell(p : vec3f) -> f32 {
  let x = clamp(i32(floor(p.x)), 0, HAZE_GXI - 1);
  let y = clamp(i32(floor(p.y)), 0, HAZE_GYI - 1);
  let z = clamp(i32(floor(p.z)), 0, HAZE_GZI - 1);
  return glowField[u32(x) + HAZE_GXU * (u32(y) + HAZE_GYU * u32(z))].w;
}

// Interpolated between cell centres. Without this the gradient would be zero everywhere except at
// the voxel borders, and a hot machine would shimmer in squares instead of as a whole.
fn glowIdx(x : i32, y : i32, z : i32) -> f32 {
  return glowField[u32(clamp(x, 0, HAZE_GXI - 1))
    + HAZE_GXU * (u32(clamp(y, 0, HAZE_GYI - 1)) + HAZE_GYU * u32(clamp(z, 0, HAZE_GZI - 1)))].w;
}

fn glowAt(p : vec3f) -> f32 {
  let b = vec3i(floor(p - vec3f(0.5)));
  let f = p - vec3f(b) - vec3f(0.5);
  let a = mix(glowIdx(b.x, b.y, b.z), glowIdx(b.x + 1, b.y, b.z), f.x);
  let bb = mix(glowIdx(b.x, b.y + 1, b.z), glowIdx(b.x + 1, b.y + 1, b.z), f.x);
  let c = mix(glowIdx(b.x, b.y, b.z + 1), glowIdx(b.x + 1, b.y, b.z + 1), f.x);
  let d = mix(glowIdx(b.x, b.y + 1, b.z + 1), glowIdx(b.x + 1, b.y + 1, b.z + 1), f.x);
  return mix(mix(a, bb, f.y), mix(c, d, f.y), f.z);
}

@vertex
fn vsHaze(@builtin(vertex_index) vi : u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[vi], 0.0, 1.0);
}

// Haze switched off: the pass still runs (one draw call, plan 8) but copies the frame through.
@fragment
fn fsPassthrough(@builtin(position) px : vec4f) -> @location(0) vec4f {
  let uv = px.xy / vec2f(1920.0, 1200.0);
  return textureSampleLevel(hdrTex, hdrSampler, uv, 0.0);
}

@fragment
fn fsHaze(@builtin(position) px : vec4f) -> @location(0) vec4f {
  let uv = px.xy / vec2f(1920.0, 1200.0);
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let z = textureLoad(shadowMap, vec2i(i32(px.x), i32(px.y)), 0);
  if (z >= 0.9999) { return textureSampleLevel(hdrTex, hdrSampler, uv, 0.0); }

  // Non linear depth back to a distance along the ray, then to the world point it shows. The
  // projection in src/mesh.js is the OpenGL one (z/w spans -1..1), so the inverse is
  // d = 2fn / ((f + n) - z(f - n)) rather than the WebGPU style formula.
  let far = scene.camUp.w;
  let near = scene.camRight.w;
  let lin = 2.0 * far * near / max((far + near) - z * (far - near), 1e-4);
  let pFar = scene.invViewProj * vec4f(ndc, 1.0, 1.0);
  let dir = normalize(pFar.xyz / pFar.w - scene.camPosFov.xyz);
  let surf = scene.camPosFov.xyz + dir * lin;
  let reach = max(fm.haze.x, 0.01);

  // Cheap reject for the bulk of the frame: neither end of the walk is anywhere near hot.
  if (glowCell(surf) <= fm.haze.y && glowCell(surf - dir * reach) <= fm.haze.y) {
    return textureSampleLevel(hdrTex, hdrSampler, uv, 0.0);
  }

  // Walk from the surface back toward the camera and collect the transverse heat gradient. The
  // samples stay behind the surface, so the machine that is hot does not distort itself away.
  let foot = max(fm.haze.z, 0.05);
  let rx = normalize(scene.camRight.xyz) * foot;
  let ru = normalize(scene.camUp.xyz) * foot;
  var gsx = 0.0;
  var gsy = 0.0;
  var wsum = 0.0;
  for (var i = i32(0); i < 4; i = i + 1) {
    let q = surf - dir * (reach * f32(i) / 3.0);
    let w = glowAt(q) - fm.haze.y;
    if (w <= 0.0) { continue; }
    gsx = gsx + (glowAt(q + rx) - glowAt(q - rx)) * w;
    gsy = gsy + (glowAt(q + ru) - glowAt(q - ru)) * w;
    wsum = wsum + w;
  }
  if (wsum <= 0.0) { return textureSampleLevel(hdrTex, hdrSampler, uv, 0.0); }

  // Weighted mean of the glow step across the footprint, then HAZE_GAIN pixels per unit step. The
  // sway term keeps the shimmer alive; clamping keeps a hard field edge from sliding the frame.
  let step = vec2f(gsx, -gsy) / max(wsum, 1e-4);
  let shim = 0.85 + 0.15 * sin(scene.params.x * 3.1 + surf.x * 1.7 + surf.y * 2.3);
  var shift = fm.flow.z * shim * (0.35 + min(wsum, 1.0));
  if (abs(step.x) * shift > 18.0) { shift = 18.0 / abs(step.x); }
  if (abs(step.y) * shift > 18.0) { shift = 18.0 / abs(step.y); }
  let off = vec2f(step.x / 1920.0, step.y / 1200.0) * shift;
  let s = textureSampleLevel(hdrTex, hdrSampler, uv + off, 0.0);
  // The air itself is slightly emissive where it is hottest, which is what makes a reactor read
  // as hot even before bloom picks the core up.
  return vec4f(s.rgb + vec3f(1.0, 0.45, 0.22) * min(wsum, 1.0) * 0.03, 1.0);
}

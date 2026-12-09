// Opaque scene geometry: buildings, terrain rocks, items, cloud sea, ghost preview.

// Sun intensity the frame is authored at (render.js), shared with sky.wgsl.
const SUN_REF = 3.4;

struct Out {
  @builtin(position) clip : vec4f,
  @location(0) world : vec3f,
  @location(1) normal : vec3f,
  @location(2) matEm : vec2f,      // palette index, emissive factor
  @location(3) fogDepth : f32,
};

fn rotY(v : vec3f, a : f32) -> vec3f {
  let c = cos(a);
  let s = sin(a);
  return vec3f(c * v.x + s * v.z, v.y, -s * v.x + c * v.z);
}

// Buildings and items: the instance carries the part offset, a spin phase (rollers, drill)
// and an optional material override.
@vertex
fn vsParts(@builtin(vertex_index) vi : u32, inst : Inst) -> Out {
  let base = u32(inst.misc.x);
  let v = geom[vi + base];
  var local = v.a.xyz * inst.posScale.w;
  local = rotY(local, inst.misc.y);
  var nrm = rotY(v.b.xyz, inst.misc.y);
  nrm = qrot(inst.quat, nrm);
  let world = qrot(inst.quat, local) + inst.posScale.xyz;
  var o : Out;
  o.clip = scene.viewProj * vec4f(world, 1.0);
  o.world = world;
  o.normal = normalize(nrm);
  // misc.w is the palette index plus the emissive selector (see common.wgsl: emissiveOf)
  let w = max(inst.misc.w - 1.0, 0.0);
  let sel = floor(w / 16.0);
  o.matEm = vec2f(select(v.a.w, w - sel * 16.0, inst.misc.w > 0.5),
    emissiveOf(sel, inst.misc.z, inst.posScale.xyz));
  o.fogDepth = length(world - scene.camPosFov.xyz);
  return o;
}

// Terrain rocks get the same noise displacement as the shadow pass, so their silhouettes and
// self shadows agree. The vertex normal is nudged along the noise gradient for a chunkier read.
@vertex
fn vsRock(@builtin(vertex_index) vi : u32, inst : Inst) -> Out {
  let v = geom[vi + u32(inst.misc.x)];
  let local = v.a.xyz * inst.posScale.w;
  let amp = 0.08 + 0.22 * v.b.w;
  let np = local * 1.3 + inst.posScale.xyz;
  let n = fbm3(np, 3u);
  let world = qrot(inst.quat, local + v.b.xyz * n * amp) + inst.posScale.xyz;
  var o : Out;
  o.clip = scene.viewProj * vec4f(world, 1.0);
  o.world = world;
  o.normal = normalize(qrot(inst.quat, v.b.xyz) + v.b.xyz * n * 0.35);
  o.matEm = vec2f(v.a.w, emissiveOf(floor(inst.misc.w), inst.misc.z, inst.posScale.xyz));
  o.fogDepth = length(world - scene.camPosFov.xyz);
  return o;
}

// Cloud sea billboard: the quad is expanded in the camera plane in world space.
@vertex
fn vsCloud(@builtin(vertex_index) vi : u32, inst : Inst) -> Out {
  let v = geom[vi + u32(inst.misc.x)];
  let s = inst.posScale.w;
  let world = inst.posScale.xyz + scene.camRight.xyz * (v.a.x * s) + scene.camUp.xyz * (v.a.y * s);
  var o : Out;
  o.clip = scene.viewProj * vec4f(world, 1.0);
  o.world = world;
  // normal.xy carries the quad local coordinate so the fragment can round the puff off, and
  // misc.x carries a per instance seed so no two puffs share the same silhouette.
  o.normal = vec3f(v.a.x, v.a.y, 0.0);
  o.matEm = vec2f(inst.misc.w, inst.misc.z);
  o.fogDepth = length(world - scene.camPosFov.xyz);
  return o;
}

struct FSIn {
  @location(0) world : vec3f,
  @location(1) normal : vec3f,
  @location(2) matEm : vec2f,
  @location(3) fogDepth : f32,
};

fn applyFog(col : vec3f, depth : f32, height : f32) -> vec3f {
  let d = mats.fog.w;
  let f = 1.0 - exp(-depth * d * exp(-max(height, 0.0) * 0.09));
  return mix(col, mats.fog.rgb, clamp(f, 0.0, 1.0));
}

@fragment
fn fsPbr(in : FSIn) -> @location(0) vec4f {
  let mi = min(u32(in.matEm.x), 15u);
  let base = mats.albedo[mi];
  let mp = mats.params[mi];
  let rough = clamp(base.w, 0.04, 1.0);
  let metal = mp.x;

  // triplanar rock detail keeps the surface from reading as flat plastic
  let detail = textureSampleLevel(rockNoise, noiseSampler, fract(in.world.xz * 0.12), 1.0).r;
  let sparkle = textureSampleLevel(detailNoise, noiseSampler, fract(in.world.xy * 1.7), 2.0).r;
  var albedo = base.rgb * (0.82 + 0.36 * mix(0.5, detail, step(0.5, mp.w)));
  albedo += sparkle * 0.05 * metal;

  var n = normalize(in.normal);
  let v = normalize(scene.camPosFov.xyz - in.world);
  // nothing is back face culled (procedural winding), so point the normal at the viewer
  if (dot(n, v) < 0.0) { n = -n; }
  let l = normalize(scene.sunDirPow.xyz);
  let h = normalize(v + l);
  let nDotV = max(dot(n, v), 1e-4);
  let nDotL = max(dot(n, l), 0.0);
  let nDotH = max(dot(n, h), 0.0);
  let vDotH = max(dot(v, h), 0.0);

  let f0 = mix(vec3f(0.04), albedo, metal);
  let f = fresnelSchlick(vDotH, f0);
  let d = distributionGGX(nDotH, rough);
  let g = geometrySmith(nDotV, nDotL, rough);
  let spec = (d * g) / (4.0 * nDotV * nDotL + 1e-5);
  let kD = (vec3f(1.0) - f) * (1.0 - metal);

  let shadow = shadowFactor(in.world, nDotL);
  let sunI = scene.sunDirPow.w;
  // Cook-Torrance: the specular lobe carries the Fresnel term, otherwise a rough dielectric
  // gets a white highlight far brighter than its diffuse colour and the whole frame washes out.
  var col = (kD * albedo / PI + f * spec) * sunI * shadow * nDotL;

  // hemispheric ambient: sky above, warm bounce from the island below
  let hemi = 0.5 + 0.5 * n.z;
  // Ambient is scattered sunlight too, so it follows the sun: turning sunI down has to darken
  // the frame as a whole (R06), not just the direct lobe.
  let day = mix(0.30, 1.0, min(sunI / SUN_REF, 1.0));
  // A surface in shadow is also cut off from the sky dome, so ambient follows the shadow map as
  // a cheap occlusion term. Without it the shadowed pixels only lose the direct lobe and the
  // whole island looks flatly lit.
  let amb = (mix(mats.ambient.rgb * 0.35, mats.ambient.rgb, hemi)
    + mats.fog.rgb * mats.ambient.w * (1.0 - hemi) * 0.25) * day * mix(1.0, 0.55, 1.0 - shadow);
  col += amb * albedo * (1.0 - metal * 0.7);

  // Cheap analytic sky for the specular reflection. Metals have no diffuse term at all, so
  // without something to reflect they read as holes cut in the frame.
  let refl = normalize(reflect(-v, n));
  let env = mix(mats.fog.rgb * vec3f(0.55, 0.62, 0.80), vec3f(0.36, 0.54, 0.80),
    clamp(refl.z * 0.5 + 0.5, 0.0, 1.0))
    + vec3f(1.0, 0.86, 0.62) * pow(max(dot(refl, l), 0.0), 40.0) * 0.55 * sunI * shadow;
  col += env * f * (1.0 - rough * 0.55);

  col += albedo * (mp.y * in.matEm.y) * (0.6 + 0.9 * sparkle);
  col = applyFog(col, in.fogDepth, in.world.z);
  return vec4f(col, 1.0);
}

@fragment
fn fsCloud(@location(0) world : vec3f, @location(1) normal : vec3f,
           @location(2) matEm : vec2f, @location(3) fogDepth : f32) -> @location(0) vec4f {
  // Each billboard is one puff. normal.xy is its local coordinate (-0.5..0.5) so the silhouette
  // rounds off instead of showing a square quad edge, matEm.x is a per instance seed so no two
  // puffs share a shape, and matEm.y was baked per instance for brightness and opacity - a stack
  // of identical quads converges to one flat sheet.
  let p = normal.xy;
  let mask = clamp(1.0 - dot(p, p) * 4.0, 0.0, 1.0);
  let uv = p * 1.7 + vec2f(matEm.x * 4.31, matEm.x * 7.13)
    + vec2f(scene.params.x * 0.05, scene.params.x * 0.019);
  var a = textureSampleLevel(cloudNoise, noiseSampler, uv, 0.0).r
    + 0.45 * textureSampleLevel(cloudNoise, noiseSampler, uv * 2.7 + vec2f(0.31, 0.17), 0.0).r;
  a = pow(clamp(a * 0.95 - 0.16, 0.0, 1.0), 1.25) * mask;
  let shade = 0.55 + 0.45 * textureSampleLevel(rockNoise, noiseSampler, uv * 1.7, 1.0).r;
  let puff = matEm.y;                          // 0.30 .. 0.75
  // Light the puff from the sun side instead of shading it flat, so the sea has a direction to
  // its light: the rim towards the sun reads bright, the far rim falls into grey.
  let lit = 0.74 + 0.62 * clamp(dot(p, scene.sunDirPow.xy) * 2.6 + 0.35, 0.0, 1.0);
  let col = mix(mats.fog.rgb * vec3f(0.34, 0.40, 0.56), vec3f(0.98, 1.00, 1.08), pow(shade, 1.9))
    * (0.24 + 0.17 * scene.sunDirPow.w)        // normalised, so sunI = 3.4 lands near 1.0
    * (0.10 + 1.55 * a) * (0.45 + 1.05 * puff) * lit;
  let edge = 1.0 - clamp(fogDepth / 190.0, 0.0, 1.0);
  return vec4f(col, a * edge * (0.30 + 0.70 * puff));
}

// Particles (plan 11, R15): one billboard per live slot. vsCloud already turns the quad into a
// camera facing puff and hands the kind over in matEm.x and the fade in matEm.y, so the pool only
// needs its own colouring: smoke stays dark and grey, sparks and embers go past 1.0 so the bloom
// threshold picks them up.
@fragment
fn fsParticle(@location(0) world : vec3f, @location(1) normal : vec3f,
              @location(2) matEm : vec2f, @location(3) fogDepth : f32) -> @location(0) vec4f {
  let p = normal.xy;
  let r2 = dot(p, p) * 4.0;
  let mask = clamp(1.0 - r2, 0.0, 1.0);
  if (mask <= 0.0) { discard; }
  let kind = u32(matEm.x);                      // 1 smoke, 2 spark, 3 dust, 4 ember
  let fade = clamp(matEm.y, 0.0, 1.0);
  var col = vec3f(0.42, 0.44, 0.48);
  var alpha = 0.30 * fade;
  if (kind == 2u) {                             // forge spark: white hot core, orange rim
    col = mix(vec3f(4.2, 1.5, 0.35), vec3f(6.0, 4.4, 2.0), 1.0 - r2);
    alpha = 0.95 * fade;
  } else if (kind == 3u) {                      // mine dust
    col = vec3f(0.62, 0.52, 0.40) * (0.8 + 0.4 * (1.0 - r2));
    alpha = 0.22 * fade;
  } else if (kind == 4u) {                      // reactor ember
    col = mix(vec3f(0.35, 1.6, 2.4), vec3f(1.6, 3.2, 4.0), 1.0 - r2);
    alpha = 0.70 * fade;
  } else {                                      // furnace smoke, lit from above
    col = mix(vec3f(0.20, 0.21, 0.24), vec3f(0.66, 0.68, 0.72), scene.sunDirPow.w * 0.35);
  }
  // smoke and dust wash out far away, the glowing kinds do not (WGSL has no ?: operator)
  let edge = select(1.0, 1.0 - clamp(fogDepth / 160.0, 0.0, 1.0), kind == 1u || kind == 3u);
  return vec4f(col * mask, alpha * mask * edge);
}

// Ghost preview: unlit, alpha blended, gently pulsing so it reads as a hologram.
@fragment
fn fsGhost(@location(0) world : vec3f, @location(1) normal : vec3f,
           @location(2) matEm : vec2f, @location(3) fogDepth : f32) -> @location(0) vec4f {
  let pulse = 0.75 + 0.25 * sin(scene.params.x * 5.0);
  return vec4f(mats.ghost.rgb * pulse * 1.6, mats.ghost.w);
}

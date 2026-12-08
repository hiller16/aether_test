// Depth only pass. Two entry points: the combined building/item geometry (rigid instance
// transform) and the terrain rocks (same plus the noise displacement, so the silhouette matches
// the colour pass). Geometry comes from the storage buffer, offset per instance by its part base.

@vertex
fn vsParts(@builtin(vertex_index) vi : u32, inst : Inst) -> @builtin(position) vec4f {
  let v = geom[vi + u32(inst.misc.x)];
  let p = qrot(inst.quat, v.a.xyz * inst.posScale.w) + inst.posScale.xyz;
  return scene.sunViewProj * vec4f(p, 1.0);
}

@vertex
fn vsRock(@builtin(vertex_index) vi : u32, inst : Inst) -> @builtin(position) vec4f {
  let v = geom[vi + u32(inst.misc.x)];
  let local = v.a.xyz * inst.posScale.w;
  let amp = 0.08 + 0.22 * v.b.w;
  let p = local + v.b.xyz * fbm3(local * 1.3 + inst.posScale.xyz, 2u) * amp;
  let world = qrot(inst.quat, p) + inst.posScale.xyz;
  return scene.sunViewProj * vec4f(world, 1.0);
}

// The same two entry points from the camera's point of view, for the depth prepass (plan 8,
// pass 4). The haze pass needs a single sampled depth, which a multisampled attachment cannot
// hand out, so the geometry is drawn once more into a plain depth32float texture.
@vertex
fn vsPartsCam(@builtin(vertex_index) vi : u32, inst : Inst) -> @builtin(position) vec4f {
  let v = geom[vi + u32(inst.misc.x)];
  let p = qrot(inst.quat, v.a.xyz * inst.posScale.w) + inst.posScale.xyz;
  return scene.viewProj * vec4f(p, 1.0);
}

@vertex
fn vsRockCam(@builtin(vertex_index) vi : u32, inst : Inst) -> @builtin(position) vec4f {
  let v = geom[vi + u32(inst.misc.x)];
  let local = v.a.xyz * inst.posScale.w;
  let amp = 0.08 + 0.22 * v.b.w;
  let p = local + v.b.xyz * fbm3(local * 1.3 + inst.posScale.xyz, 2u) * amp;
  let world = qrot(inst.quat, p) + inst.posScale.xyz;
  return scene.viewProj * vec4f(world, 1.0);
}

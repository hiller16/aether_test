// GPU field (plan 7.4): two visual fields on the logic grid, advanced by compute.
//
// One voxel per logic cell, four floats each:
//   x fluidRender  0..1 fluid glow of this cell
//   y heatRender   0..1 normalised heat of this cell ((C - AMB) / (HEAT_REF - AMB))
//   z prevFluid    the fluid value of the previous step, so a shader can see the front move
//   w radiance     the heat of the hottest neighbour (written by csEmit), the haze/glow channel
//
// Every dispatch reads one buffer and writes the other, so no thread ever reads a voxel it has
// already written and the result cannot depend on the workgroup size (G06). A frame runs the
// four dispatches below, which move the data an even number of times, so the finished field
// always ends up in fieldA and the render side only ever needs one read-only binding.

struct FMeta {
  dims : vec4f,     // x grid x, y grid y, z grid z, w voxel count
  heat : vec4f,     // x diffusion, y decay toward ambient, z machine boundary force, w ambient C
  fluid : vec4f,    // x diffusion, y boundary injection, z decay, w upwind inflow
  flow : vec4f,     // x flow reference (u/s), y heat reference (C), z haze gain, w unused
  haze : vec4f,     // x haze reach (m), y haze cut, z haze gradient footprint (m), w unused
};

// The field bindings live at 12/13/14 and the metadata at 15; 0..11 are the render
// bindings declared in common.wgsl and are not used here.
@group(0) @binding(12) var<storage, read> fieldSrc : array<vec4<f32>>;
@group(0) @binding(13) var<storage, read_write> fieldDst : array<vec4<f32>>;
@group(0) @binding(14) var<storage, read> simUp : array<f32>;
@group(0) @binding(15) var<uniform> fm : FMeta;

// Workgroup size is a constant so the test can rebuild the pipelines at 8, 16 and 64 (G06).
const WORKGROUP : u32 = 8u;
const GRID_XU : u32 = 32u;
const GRID_YU : u32 = 32u;
const PLANE : u32 = 1024u;          // GRID_X * GRID_Y
const PLANEI : i32 = 1024;          // the same stride for the signed neighbour walk
const GRID_XI : i32 = 32;
const GRID_YI : i32 = 32;
const GRID_ZI : i32 = 8;

// One component of a voxel picked by index, so a single neighbour walk serves both fields
// (0 = fluid, 1 = heat).
fn chan(v : vec4f, s : u32) -> f32 { return select(v.y, v.x, s == 0u); }

// Average of the face neighbours that exist. Cells outside the grid are simply not counted, so
// the island edge does not bleed negative space into the field.
fn nbAvg(s : u32, i : i32, x : i32, y : i32, z : i32) -> f32 {
  var sum = 0.0;
  var num = 0.0;
  if (x > 0) { sum = sum + chan(fieldSrc[u32(i - 1)], s); num = num + 1.0; }
  if (x < GRID_XI - 1) { sum = sum + chan(fieldSrc[u32(i + 1)], s); num = num + 1.0; }
  if (y > 0) { sum = sum + chan(fieldSrc[u32(i - GRID_XI)], s); num = num + 1.0; }
  if (y < GRID_YI - 1) { sum = sum + chan(fieldSrc[u32(i + GRID_XI)], s); num = num + 1.0; }
  if (z > 0) { sum = sum + chan(fieldSrc[u32(i - PLANEI)], s); num = num + 1.0; }
  if (z < GRID_ZI - 1) { sum = sum + chan(fieldSrc[u32(i + PLANEI)], s); num = num + 1.0; }
  return sum / max(num, 1.0);
}

// The largest face neighbour: the upwind side of a pipe run, since the CPU only uploads the
// magnitude of a flow, never its direction.
fn nbMax(s : u32, i : i32, x : i32, y : i32, z : i32) -> f32 {
  var m = 0.0;
  if (x > 0) { m = max(m, chan(fieldSrc[u32(i - 1)], s)); }
  if (x < GRID_XI - 1) { m = max(m, chan(fieldSrc[u32(i + 1)], s)); }
  if (y > 0) { m = max(m, chan(fieldSrc[u32(i - GRID_XI)], s)); }
  if (y < GRID_YI - 1) { m = max(m, chan(fieldSrc[u32(i + GRID_XI)], s)); }
  if (z > 0) { m = max(m, chan(fieldSrc[u32(i - PLANEI)], s)); }
  if (z < GRID_ZI - 1) { m = max(m, chan(fieldSrc[u32(i + PLANEI)], s)); }
  return m;
}

fn coord(i : u32) -> vec3i {
  return vec3i(i32(i % GRID_XU), i32((i / GRID_XU) % GRID_YU), i32(i / PLANE));
}

// pass 5 (twice per frame): fluid glow. Diffusion and upwind inflow move it along the run, the
// per tick cellFlow is the boundary that keeps a fed pipe lit, and decay is what kills a pipe
// whose flow stopped (G03).
@compute @workgroup_size(WORKGROUP)
fn csFluid(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= u32(fm.dims.w)) { return; }
  let p = fieldSrc[i];
  let c = coord(i);
  var f = p.x;
  // A cell with no flow neither carries fluid in nor out, so the upwind term is scaled by its own
  // drive. Without that gate a stopped pipe is refilled by the lit neighbour behind it and never
  // fades, which is exactly what G03 asks it to do.
  let drive = min(simUp[i * 3u + 2u] / fm.flow.x, 1.0);
  f = f + fm.fluid.x * (nbAvg(0u, i32(i), c.x, c.y, c.z) - f);
  f = f + fm.fluid.w * drive * max(0.0, nbMax(0u, i32(i), c.x, c.y, c.z) - f);
  f = f + fm.fluid.y * (drive - f);
  f = f * (1.0 - fm.fluid.z);
  fieldDst[i] = vec4f(clamp(f, 0.0, 1.0), p.y, p.x, p.w);
}

// pass 6: heat. A machine cell is a boundary condition (its CPU temperature), everything else
// diffuses and slides back toward ambient. With the numbers in field.js ten steps reach about
// a third of the source one cell away and nothing measurable four cells away (G02).
@compute @workgroup_size(WORKGROUP)
fn csHeat(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= u32(fm.dims.w)) { return; }
  let p = fieldSrc[i];
  let c = coord(i);
  var h = p.y;
  h = h + fm.heat.x * (nbAvg(1u, i32(i), c.x, c.y, c.z) - h);
  h = h - fm.heat.y * h;
  let cpu = simUp[i * 3u + 1u];
  if (cpu > fm.heat.w) {
    let want = (cpu - fm.heat.w) / max(fm.flow.y - fm.heat.w, 1.0);
    h = h + fm.heat.z * (min(want, 1.2) - h);
  }
  fieldDst[i] = vec4f(p.x, clamp(h, 0.0, 1.2), p.z, p.w);
}

// pass 7: put the two channels into the shape the renderer wants. The glow channel is the heat
// dilated by one voxel, so a hot machine lights the air around it and the haze pass has a soft
// edge to displace with; a dead band keeps an idle pipe run from shimmering.
@compute @workgroup_size(WORKGROUP)
fn csEmit(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= u32(fm.dims.w)) { return; }
  let p = fieldSrc[i];
  let c = coord(i);
  let glow = max(p.y, nbMax(1u, i32(i), c.x, c.y, c.z));
  var f = p.x;
  if (f < 0.02) { f = 0.0; }
  fieldDst[i] = vec4f(f, p.y, p.z, clamp(glow, 0.0, 1.2));
}

// Bloom chain (plan section 8, passes 8..12): threshold + downsample, two separable 9-tap
// blurs, two wider upsample passes. Every pass is a full screen triangle drawn at the size of
// its own render target; the uv comes from the interpolated vertex position and the tap
// offsets from textureDimensions of the sampled texture, so one shader module serves all
// five resolutions without a destination size uniform.

struct FsVSOut {
  @builtin(position) clip : vec4f,
  @location(0) uv : vec2f,
};

const BLUR_W = array<f32, 5>(0.2270270, 0.1945946, 0.1216216, 0.0540541, 0.0162162);

@vertex
fn vsFs(@builtin(vertex_index) vi : u32) -> FsVSOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o : FsVSOut;
  o.clip = vec4f(p[vi], 0.0, 1.0);
  o.uv = (p[vi] + vec2f(1.0, 1.0)) * 0.5;
  return o;
}

fn srcTexel() -> vec2f {
  let d = textureDimensions(hdrTex);
  return vec2f(1.0 / f32(d.x), 1.0 / f32(d.y));
}

// spread widens the footprint without changing the tap count, which is what the upsample
// passes need to reach further than the level they were blurred at.
fn blur9(dir : vec2f, uv : vec2f, spread : f32) -> vec3f {
  let stepT = dir * srcTexel() * spread;
  var s = textureSampleLevel(hdrTex, hdrSampler, uv, 0.0).rgb * BLUR_W[0];
  for (var i = i32(1); i <= 4; i = i + 1) {
    let o = stepT * f32(i);
    s = s + (textureSampleLevel(hdrTex, hdrSampler, uv + o, 0.0).rgb
           + textureSampleLevel(hdrTex, hdrSampler, uv - o, 0.0).rgb) * BLUR_W[i];
  }
  return s;
}

// 8: keep only what is above the cut, keeping the hue, at half resolution.
@fragment
fn fsBright(in : FsVSOut) -> @location(0) vec4f {
  let c = textureSampleLevel(hdrTex, hdrSampler, in.uv, 0.0).rgb;
  let l = luminance(c);
  let k = max(l - scene.params2.y, 0.0) / max(l, 1e-4);
  return vec4f(c * k, 1.0);
}

// 9 and 10: the two quarter resolution separable blurs.
@fragment
fn fsDownH(in : FsVSOut) -> @location(0) vec4f {
  return vec4f(blur9(vec2f(1.0, 0.0), in.uv, 1.0), 1.0);
}

@fragment
fn fsDownV(in : FsVSOut) -> @location(0) vec4f {
  return vec4f(blur9(vec2f(0.0, 1.0), in.uv, 1.0), 1.0);
}

// 11 and 12: back up a level with a wider footprint so the halo reaches past the bright core.
@fragment
fn fsUpH(in : FsVSOut) -> @location(0) vec4f {
  return vec4f(blur9(vec2f(1.0, 0.0), in.uv, scene.params2.z), 1.0);
}

@fragment
fn fsUpV(in : FsVSOut) -> @location(0) vec4f {
  return vec4f(blur9(vec2f(0.0, 1.0), in.uv, scene.params2.z), 1.0);
}

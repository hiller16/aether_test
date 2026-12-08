// Final pass: ACES tonemap, vignette, film grain, slight cool grade in the shadows.
// Full screen triangle; the HDR resolve texture is the only input in M2.

@vertex
fn vsComposite(@builtin(vertex_index) vi : u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[vi], 0.0, 1.0);
}

@fragment
fn fsComposite(@builtin(position) px : vec4f) -> @location(0) vec4f {
  let uv = px.xy / vec2f(1920.0, 1200.0);
  var col = textureSampleLevel(hdrTex, hdrSampler, uv, 0.0).rgb * scene.params.w;
  // binding 6 carries the bloom result in the composite bind group (see gpu.bgComposite)
  let glow = textureSampleLevel(cloudNoise, hdrSampler, uv, 0.0).rgb;
  col += glow * scene.params2.x * scene.params2.w * scene.params.w;

  let d = distance(uv, vec2f(0.5, 0.5));
  col *= 1.0 - 0.38 * pow(d * 1.32, 2.4);

  // dither hides the banding of a 8 bit frame buffer without a noise texture
  let grain = fract(sin(dot(px.xy, vec2f(12.9898, 78.233))) * 43758.5453);
  col += (grain - 0.5) * 0.012;

  col = acesTonemap(col);
  col = toSrgb(col);
  col = mix(col * vec3f(0.96, 0.98, 1.05), col, smoothstep(0.0, 0.55, luminance(col)));
  return vec4f(col, 1.0);
}

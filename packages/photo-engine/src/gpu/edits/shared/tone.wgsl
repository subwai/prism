// Applies the tone sliders to the scene's light, as `tone.rs` does.

override SHADOWS_STOPS: f32;
override SHADOWS_RANGE_START: f32;
override SHADOWS_RANGE_END: f32;
override HIGHLIGHTS_STOPS: f32;
override HIGHLIGHTS_RANGE_START: f32;
override HIGHLIGHTS_RANGE_END: f32;
override HIGHLIGHTS_AT_WHITE: f32;

// How many stops highlights and shadows add to an area.
fn stops_to_add(tone: Tone, area_stops: f32) -> f32 {
  let in_shadows = 1.0 - smoothstep(SHADOWS_RANGE_START, SHADOWS_RANGE_END, area_stops);
  let below_white = area_stops - tone.white_stops;
  let in_highlights = smoothstep(HIGHLIGHTS_RANGE_START, HIGHLIGHTS_RANGE_END, area_stops)
    * (1.0 - (1.0 - HIGHLIGHTS_AT_WHITE) * smoothstep(-1.0, 0.0, below_white));
  return tone.shadows * SHADOWS_STOPS * in_shadows
    + tone.highlights * HIGHLIGHTS_STOPS * in_highlights;
}

// Brightens or darkens a color by how bright the area around it is, in stops.
fn change_highlights_and_shadows(tone: Tone, color: vec3f, area_stops: f32) -> vec3f {
  return color * exp2(stops_to_add(tone, area_stops + tone.exposure));
}

// The rest of the sliders. They turn the scene's light into that of a finished photo.
fn finish_tone(tone: Tone, color: vec3f) -> vec3f {
  return apply_keeping_hue(tone.curve, color * tone.exposure_gain);
}

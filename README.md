# The Last Golden Hour

A living impressionist oil painting rendered in real-time Three.js — a child explorer
crossing an enormous African savanna as the sun sets.

## Run

Serve the folder over HTTP (ES modules + import map need it):

```
python3 -m http.server 8734 --bind 127.0.0.1
# then open http://127.0.0.1:8734/
```

## Interaction

- Drag to look around (bounded, gentle orbit — the composition always holds)
- Scroll / pinch to draw closer
- Opening 6-second dolly-in; first drag cancels it

## Details

- **25-second seamless loop** — every motion is periodic (11 strides per loop,
  sin-based cloud drift, birds crossing exactly once per loop).
- Fully procedural: terrain with winding path + dry riverbed, ~21k instanced
  wind-blown grass blades, branching acacias with clustered canopies, rocks,
  shrubs, hills and a mesa, an elephant family, giraffes, a zebra herd, birds,
  and drifting dust.
- Custom GLSL painterly materials per surface family (cloth, skin, bark,
  foliage, rock, elephant hide, giraffe spots, zebra stripes…) built on a
  shared brushstroke/FBM/palette-knife shader library with impasto lighting
  modulation and distance-based atmospheric perspective.
- Query params for stills: `?still=1&t=9` jumps to the composed frame at
  loop-time `t` seconds.
- `final.png` is a rendered frame from the default composition.

No external assets beyond the Three.js CDN build.

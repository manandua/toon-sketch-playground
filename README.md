# toon sketch playground

**live:** https://manandua.github.io/toon-sketch-playground/

**framer:** copy `framer/ToonSketchPlayground.tsx` into a framer code file
(assets → code → create code file), then drag the component onto your page.
it embeds the live app and fills whatever frame you give it. property controls:
app url, corner radius, optional orange border. deploy updates with
`git push` — the framer embed picks them up automatically.

Draw with your mouse; every stroke becomes a chunky 3D "oil pastel" tube with toon
shading. Strokes float at slightly different depths, idle with a gentle breathing
wiggle, and in Play mode your cursor acts like wind — strokes scatter and spring
back home. Orbit the scene, export it as a GLB.

## Run it

Any static server works (ES modules need http://, not file://):

```bash
cd toon-sketch-playground
python3 -m http.server 8000
# then open http://localhost:8000
```

## Controls

- **Draw mode** (default): draw with mouse or touch. A quick tap makes a chunky dot.
- **Play mode**: drag to orbit, scroll to zoom, hover to blow strokes around.
  After 5s of stillness the scene slowly auto-rotates.
- **Magic mode**: procedurally replicates your strokes into a random pattern —
  chains that continue from each stroke's end (gentle curves spiral, straight
  lines march across the canvas, tight curls become kaleidoscope rings),
  N-fold mandalas, depth-scattered fields, or wallpaper tiling. Click Magic
  again to re-roll a different pattern. Orbit and wind work; clones breathe.
  GLB export includes the pattern while you're in Magic.
- **Tab** cycles Draw / Play / Magic (also the toolbar toggle). Picking any
  color, brush or tool hops you straight back to Draw.
- **Layout**: Draw / Move / Magic switcher top-left; undo / redo / clear icons
  top-right; everything else lives in the bottom bar (download, frames,
  colors, sizes, tools, record + play).
- **Keyframes**: the Frame 1 / 2 buttons in the bottom bar. Draw Frame 1, press 2 —
  key 1 becomes a 5% onion skin, only key 1's colors stay enabled, and you get
  the same number of strokes ("3 strokes left"). Hit ✓ Finish to lock both keys
  and animate: tube strokes morph their actual curves between the drawings,
  text/fills crossfade, unmatched strokes shrink away. The ← ↑ ↓ → arrows (or
  arrow keys) set the direction the drawing sways as it loops. ✎ Edit (or Esc)
  unlocks; press R to record the animation.
- **Ctrl/Cmd+Z** or ↩ Undo removes the last stroke; **Ctrl/Cmd+Shift+Z** (or
  Ctrl/Cmd+Y, or ↪ Redo) brings it back. ✕ Clear asks once, then wipes — and is
  fully redoable. Drawing something new clears the redo history.
- **Select tool** (arrow): click any stroke — including text — to select it
  (it glows and pulses). Pick a swatch or the custom color to recolor it;
  press Delete/Backspace to remove it; click empty space to deselect.
- **Swatches**: 7 fixed oil-pastel colors + a rainbow custom color picker.
- **Tools**: freehand, rectangle, oval, text. Shapes are dragged into place, use
  the current color/brush, and always get rounded corners (Shift constrains to
  square/circle). Freehand corners are softened too — no sharp miters anywhere.
- **Paint bucket**: draw a closed stroke (freehand blob, rect, oval — anything
  that encloses a region), pick the bucket, click inside it, and the region
  fills with the current color as a paint slab tucked behind its outline. The
  fill breathes in sync with the stroke that contains it. Clicking somewhere
  that isn't enclosed shows a hint instead.
- **Text**: click the canvas, type, press Enter (Esc cancels). Fonts: Lato or
  SF Pro Rounded. Text height follows the brush size; letters become real 3D
  extruded toon geometry (holes in o/a/e handled).
- **S / M / L**: brush size.
- **⏺ Rec** (or **R**): records the canvas (including live drawing) to a video
  download. The cursor hides while recording.
- **⬇ GLB**: downloads `sketch.glb` (strokes at rest). Toon shading exports as a
  standard material; colors are preserved.

## Code layout

- `js/pipeline.js` — pure 2D point pipeline: resample → corner-aware smoothing.
  Phase 2 (lathe bottles, $1 recognizer) reuses this unchanged.
- `js/stroke.js` — `Stroke` (tube/dab geometry, home transform, idle params,
  spring physics) and `Sketch` registry (add / undo / clear / exportGLB).
  `buildGeometry` is the single swap point for future primitives.
- `js/interaction.js` — screen→world unprojection + `WindField` cursor repulsor.
- `js/main.js` — scene, modes, toolbar, frame loop.

No build step, no dependencies beyond Three.js via CDN import map.

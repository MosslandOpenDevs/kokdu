# Kokdu · 꼭두

<!-- opendevs-badges:start -->
![Status: Alpha](https://img.shields.io/badge/Status-Alpha-64748b?style=flat)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748b?style=flat)](https://github.com/MosslandOpenDevs/kokdu/blob/main/LICENSE)
<!-- opendevs-badges:end -->

**Turn layered illustrations into 2D characters that breathe, blink and wave.**

**English** · [한국어](README.ko.md)　|　[Quick start](#quick-start) · [Your own character](#your-own-character) · [Web integration](#web-integration) · [Test results](#test-results) · [License](#license)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/kokdu.png">
  <img src="docs/assets/kokdu.gif" width="1120" alt="Hoodie Girl shown as the original illustration, 14 separate parts, a 28-bone rig with meshes, and an animated character waving and tilting her head.">
</picture>

Kokdu is a 2D character rigging tool. Give it an original illustration and layers prepared with [Ming-Image 0.2 Design-Layer](https://huggingface.co/inclusionAI/Ming-Image-0.2-Design-Layer). Kokdu estimates joint locations, builds a skeleton and weighted meshes, then adds gestures and facial motion. It produces a browser preview and a `.skel.json` file with embedded textures.

**Status · 0.1.0 in alpha development**<br>
The animation above shows the [Hoodie Girl sample](samples/hoodie_girl/) playing in the Kokdu runtime.

The Hoodie Girl sample layers were separated from the source image using the Ming-Image 0.2 Design-Layer AI model.

## Quick start

The sample includes the original illustration and separated PNGs. **No Ming installation, model download or dedicated GPU is required** to run it.

### 1. Install dependencies

Use Node.js 20.10 or later, pnpm 10.28.0 and Python 3.10 or later. We recommend Python 3.12 for reproducing the sample. [requirements.txt](requirements.txt) pins packages by Python version. The optional browser check needs Chrome or Chromium. Run these commands from the project root.

```sh
pnpm install --frozen-lockfile
pnpm build:runtime
python -m pip install -r requirements.txt
```

For an isolated Python environment, run `python -m venv .venv` before installing. Activate it with `.\.venv\Scripts\Activate.ps1` in PowerShell or `source .venv/bin/activate` on macOS and Linux.

### 2. Build the parts and rig

```sh
python tools/parts.py samples/hoodie_girl results/hoodie_girl
node tools/rig.mjs results/hoodie_girl
```

The first command extracts full-resolution parts and estimates joint positions. The second builds the rig, adds motion and checks each body clip. After changing only the motion code, run `pnpm build:runtime` and repeat the second command.

### 3. Open the preview

**Open `results/hoodie_girl/index.html` in a browser.** It embeds the character data. Keep `skel-runtime.iife.js` beside it.

1. Click **손인사** (wave). Watch the character lower her arm and resume breathing.
2. Turn on **뼈대** (bones) and **메시** (mesh). Select `arm_lower_r` in the weights menu to highlight the area influenced by the forearm in red.
3. Toggle **말하기** (talk) and move the pointer to guide the gaze. Try **어두운 배경** (dark background) to inspect the edges of the clothes and hair.
4. Use **PNG 저장** to save a pose or **영상 녹화** to record a WebM clip. Visible rig overlays appear in both captures.

## Your own character

Start with a standing character facing forward, arms clear of the torso, on a transparent or solid background. Separate the layers before running Kokdu. See the [Ming layer specification](samples/hoodie_girl/ming/spec.txt) and [complete sample manifest](samples/hoodie_girl/sample.json).

```text
local-inputs/my_character/
├── sample.json
├── source.png
└── ming/
    ├── 01_layer.png
    ├── 02_layer.png
    └── ...
```

In `sample.json`, set `name` to the character name, `source` to the illustration filename and `ming` to the layer directory. **List the layers from front to back.** Each layer should use the same framing as the illustration. The resolution can differ.

The preview and character JSON preserve the original `name`. The output filename replaces spaces and unsupported characters with `_`. For example, `O'Neil 민지` becomes `O'Neil_민지.skel.json`. Check `file` in `rig.json` for the exact filename.

| Part | Names for `part` | Preparation |
|---|---|---|
| Head and torso | `head`, `torso` | Joint estimation requires both parts on separate layers. |
| Limbs | `arm`, `leg` | Add `"split": "lr"` for a pair on one layer. For separate layers use `arm_l`, `arm_r`, `leg_l` and `leg_r`. |
| Face | `eye`, `brow`, `mouth` | Separate eye and mouth layers enable blinking and talking. Add `"split": "lr"` when both eyes or both brows share one layer. For separate layers use `eye_l`, `eye_r`, `brow_l` and `brow_r`. |
| Hair and clothing | `hair_front`, `hair_back`, `skirt` | Check that the hair layers sit on the intended sides of the head in the draw order. |
| Background | `background` | Use `"skip": true` to exclude it. |

These are the last five entries in the sample's `layers` array. Left and right refer to the viewer's perspective.

```json
[
  { "file": "07_layer.png", "part": "arm", "split": "lr" },
  { "file": "08_layer.png", "part": "skirt" },
  { "file": "09_layer.png", "part": "leg", "split": "lr" },
  { "file": "10_layer.png", "part": "hair_back" },
  { "file": "11_layer.png", "part": "background", "skip": true }
]
```

Part names must remain unique after splitting. For example, a layer named `arm` with `"split": "lr"` already produces `arm_l`, so adding a separate `arm_l` would create a duplicate. Missing `head` or `torso` layers and unsupported part names stop extraction before it writes the textures.

Use separate input and output directories for each character. Git ignores `local-inputs/` and `results/`.

```sh
python tools/parts.py local-inputs/my_character results/my_character
node tools/rig.mjs results/my_character
```

## Rigging and gestures

Kokdu uses the separated layers to estimate boundaries and takes visible detail from the original illustration. It fills hidden areas with color-matched pixels from the Ming layers. The centerline and width of each limb guide joint placement. Multiple bones bend a continuous arm or leg mesh. Springs add secondary motion to hair and clothing.

The sample's `body` state machine starts in `idle`. Trigger a gesture by name to play it once and return to `idle`.

| Clip | Duration | Movement |
|---|---:|---|
| `idle` | 2.0 s loop | Breathe with small arm and head movements. |
| `wave` | 1.8 s | Raise one arm and wave, leading with the shoulder and following with the elbow and wrist. |
| `head_tilt` | 1.6 s | Tilt the head to one side, hold briefly and return. |
| `cheer` | 1.2 s | Lift both arms and hop. |
| `slump` | 1.5 s | Lower the head and shoulders. |
| `flinch` | 0.5 s | Make a small, quick movement of the upper body and head. |

The wave requires at least one upper arm bone. Face and gaze run on tracks separate from the body motion. The preview shows the talk button and blink instructions only when the corresponding clips exist. In the sample, automatic blinking pauses while the character talks.

## Web integration

Place `Hoodie_Girl.skel.json` and `skel-runtime.iife.js` together. Save this example as `results/hoodie_girl/demo.html` to try the wave button on a minimal page.

```html
<!doctype html>
<meta charset="utf-8">
<title>Kokdu</title>
<canvas id="actor" style="display:block; width:320px; height:420px"></canvas>
<button id="wave" disabled>Wave</button>
<script src="./skel-runtime.iife.js"></script>
<script type="module">
  const canvas = document.querySelector('#actor');
  const button = document.querySelector('#wave');
  const player = await SkelRuntime.Player.load(canvas, './Hoodie_Girl.skel.json', {
    stateMachine: 'body',
    origin: { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 }
  });
  const { width, height } = player.data.parts.source;
  player.scale = 0.94 * Math.min(canvas.clientWidth / width, canvas.clientHeight / height);
  button.disabled = !player.animations.includes('wave');
  button.onclick = () => player.fire('wave');
</script>
```

This example fetches the character JSON separately. Start a local server from the project root, then open the [demo page](http://127.0.0.1:8000/demo.html).

```sh
python -m http.server 8000 --bind 127.0.0.1 --directory results/hoodie_girl
```

| Call | Effect |
|---|---|
| `player.fire('head_tilt')` | Tilt the head. |
| `player.fire('talk')` / `player.fire('quiet')` | Start or stop talking. |
| `player.stateMachine('body').set('look', 0.5)` | Set gaze from −1 (left) through 0 (center) to 1 (right). |
| `player.pause()` / `player.resume()` | Pause or resume playback. |
| `player.dispose()` | Stop the render loop when removing the character. |

Canvas2D is the default renderer. Pass `renderer: 'webgl'` to [Player](src/runtime/player.ts) or use the [PixiJS v8 adapter](src/runtime/pixi.ts).

## Output and checks

The sample writes to `results/hoodie_girl/`. The browser check below generates its own report and screenshots.

| File | What to inspect |
|---|---|
| `parts/*.png`, `parts.json` | Part images, hidden area, joint coordinates and reconstruction error |
| `*.skel.json`, `rig.json` | Playable character, rig summary and motion checks |
| `index.html`, `skel-runtime.iife.js` | Offline preview and web runtime |
| `checks/parts_sheet.png`, `checks/joints.png`, `checks/rig.png` | Individual parts, joint placement and the rig overlay |
| `checks/reassembled.png`, `checks/setup.png`, `checks/difference_x8.png` | Reassembled parts, setup pose and differences from the source amplified 8× |
| `checks/motion_*.png`, `checks/frames_body.png`, `checks/frames_face.png` | Sampled poses and facial motion |
| `checks/browser.json`, `checks/browser_*.png` | Gesture controls, return to idle, rig display and capture results |

### Run checks

If structural validation fails, the rig builder records the errors in `rig.json` under `validation.errors`, leaves any existing preview in place and exits with code 1. Motion issues such as flipped triangles or empty frames produce warnings by default. To make these checks fail an automated build, run the following command after part extraction.

```sh
node tools/rig.mjs --strict results/hoodie_girl
```

Run the runtime and part extraction tests from the project root.

```sh
pnpm typecheck
pnpm test
python -B -m unittest discover -s tests -p "test_*.py"
```

`pnpm test` rebuilds the runtime and runs the [test suite](tests/). Character generation and the browser check run separately. Build the sample first, then run **one** of the following commands.

**Node.js 22 or later**

```sh
node tools/browser-check.mjs results/hoodie_girl
```

**Node.js 20 (20.10 or later)** requires the [WebSocket flag](https://nodejs.org/api/globals.html#class-websocket).

```sh
node --experimental-websocket tools/browser-check.mjs results/hoodie_girl
```

If the check cannot find Chrome, set the `CHROME` environment variable to the browser executable path. Chrome selects an available local port for each run. The check removes temporary capture downloads with the browser profile and keeps the report and screenshots in `checks/`. The `browser.json` report records the active facial and gaze states and WebGL compositing results for one and two translucent layers. It marks the WebGL check as `skipped` if WebGL is unavailable.

### Test results

Verified on Windows on December 18, 2026 with a fresh install excluding local dependencies and build artifacts. The environment used Node.js 20.19.5, pnpm 10.28.0 and Python 3.12.6.

| Check | Hoodie Girl result |
|---|---|
| Type checking and automated tests | Type check passed. All 87 tests passed on each of Node.js 20.19.5, 22.11.0 and 24.15.0. Both Python tests passed on 3.12.6. |
| Input | 896 × 1200 illustration, 11 layers at 448 × 592 including the background |
| Rig | 14 parts, 28 bones, 7 meshes, 6 springs |
| Reconstruction | Mean absolute error of 0.39 / 255 per color channel |
| Motion | 30 samples per body clip across 6 clips, zero flipped or collapsed triangles and zero empty frames |
| Browser | All 5 gestures returned to idle. Speech, gaze, rig overlays, PNG and WebM capture and WebGL transparency checks passed. |
| Reproducibility | Two runs in the same environment produced 34 byte-identical files, including the parts, character JSON, preview HTML and browser runtime. |

For each new character, check `validation.ok` and `motion.<clip>.passed` in `rig.json`. The geometry checks can miss visible seams. Inspect the shoulder at the top of the wave and the collar during the head tilt against both light and dark backgrounds.

### Troubleshooting

- If **the runtime is missing**, run `pnpm build:runtime` from the project root to create `dist-runtime/`.
- If **joints look misplaced**, compare `checks/joints.png` with `checks/parts_sheet.png`. After correcting the left and right assignments or the layer order, rerun both the part extraction and rigging steps.
- If **the preview is blank after moving files**, check that `skel-runtime.iife.js` is beside `index.html`. Open the separate `demo.html` example through the local server so it can fetch the JSON.

## Limitations

- Only one front-facing, full-body illustration has been tested. Overlapping limbs, profile views and cropped figures may lead to incorrect joint placement.
- Layer roles are assigned manually. Blinks compress the eye textures vertically. A thin 1–2 pixel remnant may appear where the chin meets the collar during a head tilt.

## Code guide

| Location | Purpose |
|---|---|
| [tools](tools/) | [Part extraction](tools/parts.py), [bone placement](tools/rig.mjs), [mesh binding and motion presets](tools/puppet.mjs), [motion checks](tools/motion-audit.mjs), [preview generation](tools/preview.mjs) and [page template](tools/player.html) |
| [src/core](src/core/) | Bones, meshes, weights, physics and the [Skel data format](src/core/types.ts) |
| [src/core/character](src/core/character/) | [Gestures](src/core/character/motions.ts), [face and gaze](src/core/character/expressions.ts) and [reactions](src/core/character/reactions.ts) |
| [src/runtime](src/runtime/) | [Playback](src/runtime/playback.ts), [expression controls](src/runtime/expressionControls.ts), [state transitions](src/runtime/stateMachine.ts), [Canvas2D and WebGL](src/runtime/player.ts), [PixiJS](src/runtime/pixi.ts) |
| [samples](samples/) | Input examples and a character for runtime tests |

Name gestures after the visible pose or movement, as in `wave` and `head_tilt`.

## License

Kokdu and its web runtime (`@kokdu/runtime`) are licensed under the [MIT License](LICENSE).

The Hoodie Girl sample illustration and its 11-layer specification come from the examples in inclusionAI’s MIT-licensed [Ming-Image](https://github.com/inclusionAI/Ming-Image) repository. The 11 layer images were separated from that illustration with Ming-Image 0.2 Design-Layer. The [original notice](samples/hoodie_girl/LICENSE) is included in the sample folder.

---

Authoring: **AI-assisted · human-reviewed** · [AI-Generated Content Labelling Policy v1.0](https://github.com/mossland/Disclosure-and-Materials/blob/main/disclosures/2026/2026-09-16_ai-content-labelling-policy.md)

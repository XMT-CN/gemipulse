# Custom Pet Pack Specification (Pet Pack v1)

GemiPulse v3.2 supports **Pet Packs** — portable folders containing a `pet.json` manifest and image/spritesheet assets. You can create your own companions, load them via **Pet Studio** inside the Antigravity GemiPulse sidecar (and the Sidecar-managed macOS floating overlay `gemipulse-pet`), or share them as GitHub repositories.

## Folder Structure

Place each pack under `~/.gemini/config/gemipulse/pets/<pack-id>/`:

```text
~/.gemini/config/gemipulse/pets/
└── my-cool-pet/
    ├── pet.json          # Required manifest
    ├── idle.png          # Required for "single" / "states"
    ├── idle2.png         # Optional blink / soft head-tilt idle frame
    ├── walk1.png         # Optional roaming walk stride A
    ├── walk2.png         # Optional roaming walk stride B
    ├── wave.png          # Optional greeting / poke alternation / drag pose
    ├── happy.png         # Optional upbeat / celebrate pose
    ├── thinking.png      # Optional reasoning pose
    ├── sleep.png         # Optional resting / low-quota pose
    └── sheet.png         # Required for "spritesheet"
```

> **Legacy fallback**: Placing a single `custom-pet.png` / `.gif` / `.webp` / `.svg` directly in `~/.gemini/config/gemipulse/` is still supported for quick one-off replacements.

---

## `pet.json` Schema

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Yes | Unique slug (`[a-z0-9][a-z0-9_-]{0,47}`), matching the folder name. |
| `name` | `string` | Yes | Display name shown in Pet Studio. |
| `nameEn` | `string` | No | Optional English subtitle/name. |
| `version` | `string` | No | SemVer string (e.g. `"1.0.0"`). |
| `author` | `string` | No | Creator name or GitHub handle. |
| `description` | `string` | No | Short summary of the pet. |
| `accentColor` | `string` | No | Hex accent color (e.g. `"#6366f1"`). |
| `type` | `string` | Yes | One of: `"builtin-svg"`, `"single"`, `"states"`, `"spritesheet"`. |
| `scale` | `number` | No | Default display scale (`0.6` – `1.6`, default `1.0`). |
| `image` | `string` | Cond. | Relative image path (required when `type` is `"single"`). |
| `states` / `assets` | `object` | Cond. | Map of pose/state name → relative image path (required when `type` is `"states"`). |
| `spritesheet` | `object` | Cond. | Spritesheet config (required when `type` is `"spritesheet"`). |
| `phrases` | `object` | No | Map of state name → `string[]` speech-bubble lines. |

---

## The 4 Pet Types

### 1. `builtin-svg`
Reserved for built-in vector/canvas rigs rendered directly by `pet-rig.js`.

### 2. `single`
Uses one static or animated image (`.svg`, `.png`, `.gif`, `.webp`) across all states, paired with CSS/JS motion and custom `phrases`.

```json
{
  "id": "example-star-slime",
  "name": "Star Slime",
  "type": "single",
  "image": "idle.svg"
}
```

### 3. `states`
Maps specific agent activity states and animation keyframes to dedicated images (high-resolution `.png`, `.gif`, or `.webp` per pose). Missing keys automatically fall back to `idle`.

Multi-pose packs can supply `idle2` (natural blink/head-tilt every few seconds), `walk1` + `walk2` (alternating walking stride during desktop roaming), and `wave` (alternating click-poke & drag greeting):

```json
{
  "id": "cyber-fox",
  "name": "Cyber Fox",
  "type": "states",
  "states": {
    "idle": "idle.png",
    "idle2": "idle2.png",
    "walk1": "walk1.png",
    "walk2": "walk2.png",
    "wave": "wave.png",
    "happy": "happy.png",
    "thinking": "thinking.png",
    "sleep": "sleep.png"
  }
}
```

### 4. `spritesheet`
Renders a uniform grid spritesheet (`.png` / `.webp`) by stepping through frames on a canvas or CSS background.

```json
{
  "id": "pixel-knight",
  "name": "Pixel Knight",
  "type": "spritesheet",
  "spritesheet": {
    "src": "sheet.png",
    "frameWidth": 64,
    "frameHeight": 64,
    "columns": 8,
    "rows": 6,
    "fps": 8,
    "stateRows": {
      "idle": 0,
      "working": 1,
      "thinking": 2,
      "celebrate": 3,
      "sleepy": 4,
      "petted": 5
    }
  }
}
```

#### Spritesheet Grid Layout
- Frames are arranged left-to-right (`0` to `columns - 1`) and top-to-bottom (`0` to `rows - 1`).
- Each row index in `stateRows` corresponds to an agent state. If `stateRows` is omitted, row `0` is used as the default loop.
- Keep frames uniform (`frameWidth × frameHeight`) with transparent backgrounds for best results.

---

## Standard Pose & State Keys

| Key | Trigger |
| :--- | :--- |
| `idle` | Default resting pose when no active turn is running. |
| `idle2` | Optional blink / soft head-tilt frame flashed briefly (`~220ms`) during `idle`. |
| `walk1` / `walk2` | Optional alternating stride frames during desktop roaming (`~210ms` cadence). |
| `wave` | Optional greeting pose used on click-poke alternation and dragging. |
| `happy` / `celebrate` / `done` | Turn or task burst completed, or click-poke interaction. |
| `working` | Active Antigravity turn / tool calls detected recently. |
| `thinking` | Reasoning / long model turn in progress. |
| `sleep` / `sleepy` | Extended inactivity or low remaining quota. |
| `petted` | Alias for click/poke interaction when `happy`/`wave` is omitted. |

---

## Phrases (`phrases`)

Provide an array of short lines per state. GemiPulse picks one at random for the speech bubble when entering that state or when clicked:

```json
"phrases": {
  "idle": ["Ready when you are!", "All systems nominal."],
  "thinking": ["Reasoning carefully..."],
  "working": ["Crunching tokens...", "Running tools!"],
  "happy": ["Task complete!"],
  "sleep": ["Resting..."]
}
```

---

## Sharing on GitHub

1. Create a repo containing `pet.json`, your artwork, and a `README.md` with a preview image.
2. Users can install your pack by cloning or downloading it into `~/.gemini/config/gemipulse/pets/<pack-id>/`, or by uploading a pack/image directly in **Pet Studio** inside the GemiPulse sidecar.
3. See [`examples/custom-pet-pack/`](../examples/custom-pet-pack/) for a working starter pack.

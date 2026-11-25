# Example Custom Pet Pack: Star Slime

A minimal **Pet Pack v1** starter you can copy, customize, and load into **GemiPulse**.

## Install Locally

Copy this folder into your GemiPulse configuration directory:

```bash
mkdir -p ~/.gemini/config/gemipulse/pets/example-star-slime
cp -R examples/custom-pet-pack/* ~/.gemini/config/gemipulse/pets/example-star-slime/
```

Then open **Pet Studio (桌宠定制)** in the GemiPulse Antigravity sidecar (or optional `GemiPulse.app`) and select **Star Slime**.

## Customize

1. Replace `idle.svg` with your own `.svg`, `.png`, `.gif`, or `.webp` artwork.
2. Edit `pet.json` to change `id`, `name`, `phrases`, or upgrade `type` to `"states"` or `"spritesheet"` — see [`docs/CUSTOM_PETS.md`](../../docs/CUSTOM_PETS.md) for the full Pet Pack v1 specification.

# DAMAR — Damar Notch character and visual assets

The **Damar Notch** character (golden flame hood, midnight-navy robe, DAMAR flame emblem), its sprites in
`visuals/` and the vector character engine (`../argon-character-engine.js`) are DAMAR's own design, all rights
reserved by the DAMAR Owner. They are not derived from any third-party character artwork.

Provenance check 2026-11-21: none of the files in `visuals/` is byte-identical to any image in
Louis-CFM/coucou (revisions `b1bc09de7f7c24a80bd8eca5729b8bee60f66402` and `ab98143461dcd80330c310fa6808bc2cee78e8db`),
and no function of the character engine appears in coucou's `design/prototype/notch-buddy.html` at either revision.
Coucou's name, character, icons and sounds are not used here.

Authorship (confirmed by the DAMAR Owner, 2026-11-21): the Damar Notch character was designed by the DAMAR Owner,
with image-generation assistance from Google Gemini (Argon). Keep the Owner's design files and prompt/revision history
as provenance records.

Origin confirmed by the DAMAR Owner (2026-11-22): the Damar Notch character and sprites were designed by the Owner with Gemini (Argon).

## Inventory by group (2026-11-29)

Sizes and sha256 of every file are recorded in the audit notes, not here. What the repository itself shows:

- `visuals/*.png` (6 files): covered by the 2026-11-21 provenance check and the Owner authorship statement above.
- `visuals/notch-v3/` (11 webp): Damar Notch v3 sprites, added 2026-11-24 (commit 5d939d44). Added after the
  2026-11-21 byte check; provenance beyond the commit record is not yet documented.
- `visuals/notch-rig/` (11 poses, 207 webp parts plus one `rig.json` per pose): cut from the v3 art, added
  2026-11-24 (commit 5be5dfd3). Provenance beyond the commit record is not yet documented.
- `visuals/notch-3d/damar-notch-base-3d.glb`: the Owner's base character model, exported from the Owner's Blender
  file (commit d9e4e324, 2026-11-25).

No comparison against an upstream hash list exists for these groups.

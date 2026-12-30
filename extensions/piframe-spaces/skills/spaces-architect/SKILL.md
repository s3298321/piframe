---
name: spaces-architect
description: Architectural drafting, renovation planning, As-Built baseline management, load-bearing safety, standard dimensions, ergonomic clearances, utility rough-ins, quantity takeoffs, and closed-polygon wall coordinate hygiene for piframe-spaces tools. Load this skill whenever the user asks to design, measure, edit, remodel, furnish, wire, plumb, compare, or inspect a floor plan, apartment, house, office, room, wall, door, window, or renovation scenario.
---

# Architectural Drafting & Renovation Guide (`piframe-spaces`)

Use this skill whenever creating or modifying floor plans, walls, openings, rooms, utilities, furniture, or renovation scenarios with `spaces_*` tools. All data is stored locally in `<vault>/.pi/piframe-extension-data/piframe-spaces/` using integer **millimeters (mm)** on the 2D XY plane and vertical `elevationMm`.

---

## 1. Check Live Context First

- Call `spaces_get_context` whenever the user refers to *"this space"*, *"this floor"*, *"this wall"*, *"this room"*, or *"what's selected"*.
- Outside `piframe` desktop, it returns `{ mode: "cli", vaultPath }` — inspect available spaces with `spaces_list` and load geometry with `spaces_get_floor`.
- Use `spaces_measure_summary` before and after layout changes to verify net room areas, wall finish areas (net of openings on both faces), wall core lengths, and 3D utility run lengths.

---

## 2. As-Built Lock & Scenario Branching Workflow

1. **Survey first, then lock As-Built:** Build the existing conditions inside the initial `As-Built` scenario. Once accurate, recommend or apply `spaces_set_scenario_lock({ spaceId, scenarioId, locked: true })` so baseline measurements cannot be accidentally altered.
2. **Never edit a locked As-Built for "what-if" options:** Always branch a renovation option with `spaces_create_scenario({ spaceId, name, sourceScenarioId })`.
3. **Handle locked or archived errors cleanly:**
   - If a tool returns `ESCENARIO_LOCKED`, explain why and offer the two sanctioned actions: branch a new scenario with `spaces_create_scenario`, or unlock the scenario with `spaces_set_scenario_lock({ ..., locked: false })` if the user truly wants to correct the baseline.
   - If a tool returns `EARCHIVED`, remember archived snapshots are permanently read-only and cannot be unlocked — branch a new editable copy with `spaces_create_scenario` using `sourceScenarioId`.
4. **Compare every renovation against As-Built:** Call `spaces_diff_scenario({ spaceId, scenarioId })` after structural or layout edits to summarize added/removed/modified elements and verify `loadBearingAlert`.
5. **Promote only when executed/finalized:** Calling `spaces_promote_scenario` makes the target scenario the new `As-Built` and permanently archives the previous `As-Built` with a date stamp. Confirm with the user before promoting.

---

## 3. Load-Bearing Safety Rules

- **Always set `core.loadBearing` accurately** (`true` for exterior masonry/concrete, reinforced concrete shear walls, and structural interior spines; `false` for drywall/stud/light partition walls).
- **Finish-only wall splits are safe:** Use `spaces_split_wall` when only part of a wall gets a new finish (e.g., tile in a wet zone vs paint in a living area). Child walls preserve `splitFromWallId`, so `spaces_diff_scenario` recognizes 100% span coverage and does **not** raise a false demolition alert.
- **Structural warnings are mandatory:** Whenever `spaces_diff_scenario` reports `loadBearingAlert: true` (or before deleting, shortening, or punching large openings into a `loadBearing: true` wall), **stop and explicitly warn the user** that modifying a load-bearing wall requires review and engineering calculations from a licensed structural engineer (e.g., steel/LVL beam, temporary shoring, permits). Never silently delete a load-bearing wall.

---

## 4. Standard Architectural Measurements (mm)

Use realistic defaults when the user does not specify exact dimensions — and tell the user which values are assumed standards:

- **Floor & ceiling defaults:**
  - Finished ceiling height: `2700 mm` (standard residential; `2400 mm` minimum in hallways/wet zones, `3000+ mm` lofts/offices).
  - Structural slab thickness: `250 mm`.
- **Wall core thicknesses:**
  - Exterior / load-bearing walls: **`200–250 mm`** (`concrete` `200 mm`, `reinforced-concrete` `220 mm`, `brick` `250 mm`, `stone` `300 mm`).
  - Interior non-load-bearing partitions: **`100–120 mm`** (`drywall` `100 mm`, `metal-stud` `100 mm`, `wood-frame` `120 mm`, `aerated-concrete` `150 mm`).
- **Openings (doors & windows):**
  - Standard interior door: **`800–900 × 2100 mm`**, `sillHeightMm: 0` (`800 mm` for bathrooms/storage, `900 mm` for main rooms/entry).
  - Double / balcony door: `1400–1600 × 2100 mm`, `sillHeightMm: 0`.
  - Standard window: **`1200 × 1400 mm`**, **`sillHeightMm: 900 mm`** (check `sillHeightMm + heightMm <= wallHeight`).
  - Floor-to-ceiling window: `sillHeightMm: 0`, `heightMm: 2400–2600 mm`.
- **Utility mounting elevations (`elevationMm`):**
  - Power outlets (`outlet`, `double-outlet`) & Ethernet jacks: **`300 mm`** above finished floor (countertop kitchen outlets: `1100 mm`).
  - Light switches (`switch`, `dimmer`) & GFCI outlets: **`1100 mm`** above finished floor.
  - Thermostats / intercoms: `1450 mm`.
  - Breaker panel: `1500 mm`.
  - Plumbing rough-ins: cold/hot water `550 mm`, drain `450 mm`, shutoff valve `600 mm`.
  - Wall-mounted AC unit: `2200 mm`; supply/exhaust vents: `2500 mm`; ceiling lights: `floor.ceilingHeightMm`.

---

## 5. Ergonomic Clearances (mm)

Check clearances when placing furniture and doors so spaces remain walkable and usable:

- **Primary walkways / corridors:** **`>= 900 mm`** clear width (`>= 1000–1200 mm` preferred in main halls).
- **Bedside clearance:** **`>= 600 mm`** on each accessible side of a double/king bed (and at least `600–750 mm` at the foot).
- **Dining chair pull-out:** **`800–900 mm`** from dining table edge to wall or adjacent furniture (`>= 1050 mm` if also a traffic path).
- **Kitchen aisle:** `>= 1000–1200 mm` between opposite counters/island so dishwasher and oven doors can open cleanly.
- **Bathroom clearances:** `>= 600 mm` in front of toilet and vanity; `>= 800 mm` shower entry; keep door swings clear of fixtures.
- **Living room:** `400–500 mm` between sofa front and coffee table; `>= 750–900 mm` behind seating when walked around.
- **Door swings:** Leave at least `100 mm` latch-side nib wall (`offsetMm >= 100`) where possible, and verify the swinging leaf does not collide with beds, toilets, or tall cabinets.

---

## 6. Closed-Polygon Wall Coordinate Hygiene

Clean coordinates guarantee reliable room auto-detection, accurate mitered wall finish takeoffs, and valid 3D geometry:

1. **Snap shared corners to exact coordinates:** Adjacent walls meeting at a corner or T-junction must share identical `{ x, y }` endpoints (e.g., `(4000, 0)` to `(4000, 4000)` meeting `(0, 0)` to `(8000, 0)` at exactly `(4000, 0)`). Avoid gaps or overshoots of even a few millimeters.
2. **Keep wall direction consistent for left/right finishes:** Remember `leftFinish` and `rightFinish` are oriented relative to the vector from `start` to `end` (walking from `start` toward `end`, `left` is on your left). Put exterior/facade finishes consistently on one side and interior finishes on the other.
3. **Pass `autoDetectRooms: true` on `spaces_upsert_walls`** after drawing or updating closed room loops. Existing rooms matched by centroid/overlap automatically keep their IDs, names, categories, and finishes; follow up with `spaces_upsert_rooms` to name new rooms and set `floorFinish`/`ceilingFinish`.
4. **Respect opening bounds:** For every opening, ensure `offsetMm >= 0`, `offsetMm + widthMm <= wallLength`, and `sillHeightMm + heightMm <= wallHeight`. Never call `spaces_split_wall` at an offset inside an opening span.
5. **Re-project wall-mounted utilities via `wallId`:** When placing outlets, switches, or wall sconces, pass `wallId`, `wallSide`, and `wallOffsetMm` (or `x, y` to project automatically) so utilities stay attached when walls move or split.
6. **Batch mutations:** Group walls, openings, rooms, utilities, or furniture into single `spaces_upsert_*` calls per floor to keep history clean and minimize redraws.

---

## 7. Navigating the Workspace (`piframe` desktop)

- Inside `piframe`, use `spaces_navigate` (`{ spaceId?, scenarioId?, floorId?, viewMode?, selection? }`) to focus the user's viewport on the space, floor, `2d`/`split`/`3d` view, or specific entity you just created or modified.
- In standalone CLI mode, `spaces_navigate` returns an unavailable error — simply summarize the changes and measurements clearly in text instead.

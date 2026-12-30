# piframe-spaces

Local-only, file-backed architectural floor plan, utility rough-in, and 3D interior design workspace for **piframe** and standalone **Pi CLI**.

## Features

- **Net-interior 2D drafting (`PlanCanvas2D`):** Millimeter-accurate walls with mitered corners, per-face finishes (`leftFinish` / `rightFinish`), core materials (`loadBearing`, `fireRated`), wall splitting preserving lineage (`splitFromWallId`), doors/windows/archways with swing arcs, automatic closed-room polygon detection, parametric furniture, trace underlay calibration (`.png`, `.jpg`, `.jpeg`, `.webp`), and measurement rulers (`cm`, `mm`, `m`, `ft-in`).
- **Interactive 3D & X-ray viewer (`SceneViewer3D`):** Real-time Three.js interior scene with procedural PBR materials, wall-cutaway mode, first-person walkthrough, custom `.glb` furniture model assets, and X-ray visibility toggles for in-wall, under-floor, and in-ceiling electrical, plumbing, HVAC, lighting, and network points/runs.
- **Lineage-aware Diff Mode:** Compare any renovation scenario against `As-Built` in 2D, 3D, and summary counts. Detects added, removed, and modified elements, highlights uncovered load-bearing spans (`loadBearingAlert`), and recognizes finish-only `splitFromWallId` splits without false demolition alerts.
- **Quantity takeoffs:** Live net room areas/perimeters, wall finish areas net of openings per face, wall core lengths, and 3D utility run lengths.
- **Ask Pi integration:** Send selected walls, rooms, openings, utilities, or furniture directly to piframe side chat with structured metadata and tool hints.
- **Bidirectional Pi CLI parity:** `dist/piframe/pi-extension.mjs` bundles the store, geometry, measurement, and diff engines with zero third-party runtime imports, so vanilla `pi` CLI edits the exact same vault files as the desktop workspace.

## Storage Location

All data is stored as atomic JSON files inside the open vault (git-committable, zero SQLite, zero network calls):

```text
<vault>/.pi/piframe-extension-data/piframe-spaces/
├── index.json
└── spaces/
    └── <spaceId>/
        ├── space.json
        ├── scenarios/
        │   └── <scenarioId>.json
        └── assets/               # Optional trace images & custom .glb models
```

Coordinates are integer **millimeters (mm)** on the 2D XY plane (`+X` right, `+Y` down) plus vertical `elevationMm` relative to finished floor.

## 2D, Split & 3D Views

Use the top bar mode switcher to jump between:

- **2D:** High-precision drafting canvas with grid snapping, wall-face hover selection, door swings, room area labels, and trace calibration bar.
- **Split:** Side-by-side 2D editor and 3D viewport with a draggable divider.
- **3D:** Full Three.js interior view supporting three camera modes:
  - **Orbit:** Inspect the full model from any angle.
  - **Cutaway:** Clip exterior/tall walls for dollhouse interior inspection.
  - **Walk:** First-person walkthrough at eye height (`WASD` or Arrow keys to move).

## Scenarios & As-Built Lock

Each space maintains one active **As-Built** baseline scenario (`asBuiltScenarioId`) plus any number of renovation scenarios branched from it:

- **Lock baseline:** Locking a scenario (`isLocked: true`) blocks edits in both the UI and Pi tools (`ESCENARIO_LOCKED`). Branch a new editable scenario to explore options safely.
- **Promote to As-Built:** When a renovation is built or approved, promoting it makes it the new `As-Built` and permanently archives the previous `As-Built` with a date stamp (`isArchived: true`, permanently read-only; returns `EARCHIVED` on write attempts).
- **Split safely:** Splitting a wall to assign different finishes across part of its span sets `splitFromWallId` on the resulting segments so Diff mode verifies 100% span coverage and avoids false load-bearing demolition warnings.

## Pi CLI Tools & Skill

`piframe-spaces` exposes 26 tools to both piframe side chat and vanilla `pi` CLI:

| Category | Tools |
| --- | --- |
| Context & Read | `spaces_get_context`, `spaces_list`, `spaces_get_floor`, `spaces_measure_summary`, `spaces_navigate` |
| Spaces | `spaces_create_space`, `spaces_update_space`, `spaces_delete_space` |
| Scenarios & Diff | `spaces_create_scenario`, `spaces_set_scenario_lock`, `spaces_promote_scenario`, `spaces_delete_scenario`, `spaces_diff_scenario` |
| Floors | `spaces_upsert_floor`, `spaces_delete_floor` |
| Walls & Openings | `spaces_upsert_walls`, `spaces_split_wall`, `spaces_delete_walls`, `spaces_upsert_openings`, `spaces_delete_openings` |
| Rooms | `spaces_upsert_rooms`, `spaces_delete_rooms` |
| Utilities | `spaces_upsert_utilities`, `spaces_delete_utilities` |
| Furniture | `spaces_upsert_furniture`, `spaces_delete_furniture` |

It also bundles an on-demand Pi Skill at `skills/spaces-architect/SKILL.md` with architectural drafting standards, ergonomic clearances, As-Built/scenario workflow guidance, and load-bearing safety checks.

## Keyboard Shortcuts

Shortcuts automatically pause while typing in inputs, when a dialog is open, or when the Spaces workspace is parked behind another view.

| Shortcut | Action |
| --- | --- |
| `V` | Select tool |
| `W` | Wall drafting tool |
| `O` | Opening tool (opens Openings catalog) |
| `R` | Room polygon tool |
| `F` | Furniture tool (opens Furniture catalog) |
| `U` | Utility Point tool (opens Utilities catalog) |
| `P` | Utility Run tool (opens Utilities catalog) |
| `M` | Measure tool |
| `T` | Trace underlay tool |
| `Enter` | Finish active wall chain, room polygon, or utility run |
| `Escape` | Cancel active drawing/calibration, or clear selection and return to Select |
| `Shift` (hold) | Axis/angle constraint in 2D canvas |
| `Space` (hold) | Pan in 2D canvas |
| `Delete` / `Backspace` | Delete selected entity (when scenario is editable) |
| `Cmd/Ctrl + Z` | Undo |
| `Cmd/Ctrl + Shift + Z` or `Cmd/Ctrl + Y` | Redo |
| `W` `A` `S` `D` / Arrow keys | Move around in 3D **Walk** mode |

## Dev Fixture

`dev-fixtures/vault/` seeds a realistic ~68 m² 2-bedroom apartment (`space-apt-demo`) automatically during `npm run dev` via `scripts/dev-env.mjs`:

- **`scen-as-built` (locked):** 240 mm reinforced-concrete load-bearing exterior walls, 100–120 mm interior partitions, 6 net-interior rooms (Kitchen, Living Room, Bathroom, Hallway, Primary Bedroom, Office / 2nd Bedroom), 11 doors/windows/archways, wall-mounted and ceiling utility points, 3D in-wall/under-floor/in-ceiling runs, and parametric furniture.
- **`scen-open-kitchen` (editable):** Branches from `scen-as-built`, removes the non-load-bearing kitchen partition wall (`loadBearingAlert: false`), adds a stone kitchen island and 3 bar stools, upgrades kitchen backsplash finishes to sage porcelain tile, and adds under-floor island power, cold/hot supply, and sloped drain runs.

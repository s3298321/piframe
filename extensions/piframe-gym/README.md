# piframe-gym

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` local workspace for strength & gym training — covering **Daily Workouts**, **Programs & Mesocycles**, an **Exercise Library**, **Body & Readiness Metrics**, and **Progress Analytics** backed by plain, git-committable files in your vault.

- **Vanilla `pi` TUI compatible:** Registers `./dist/piframe/pi-extension.mjs` (zero external runtime npm dependencies) and ships an on-demand Pi skill under `./skills/gym-coach`, storing data lazily under `<vault>/.pi/piframe-extension-data/piframe-gym/`. Vanilla `pi` ignores the `"piframe"` manifest field completely.
- **File-backed & local-only:** Stores training profile in `profile.json`, custom/overridden exercises in `exercises.json`, daily weigh-ins & circumferences in `metrics.json`, training programs in `programs/<slug>--<id>.json`, and daily workout logs in `workouts/<YYYY-MM-DD>.json`. No network APIs or SQLite.
- **Goal-agnostic strength engine:** Presets for **Hypertrophy / Mass Gain**, **Strength**, **Fat Loss / Cut**, **Body Recomposition**, and **General Fitness**, with `kg`/`lb`, `cm`/`in`, `RIR`/`RPE`, fractional weekly muscle volume (`1.0×` primary, `0.5×` secondary, `0.5×` drop, `0×` warmup), 4 progression models (`double_progression`, `linear_load`, `rpe_based`, `custom`), dynamic Epley e1RM & PRs, and 7-day rolling body-weight trends.
- **Gym workspace (`./dist/piframe/workspace.mjs`):**
  - Unified transparent glass shell with vertical scrollable date rail, compact Body & Readiness strip, and inline workout set logging with previous-session hints and one-click **Fill Suggested**
  - Origin-animated in-root sheets for **Programs** (mesocycle builder + live weekly volume preview + week scheduling), **Exercises** (~55 curated + custom exercises, PR cards, SVG progression charts, session history), and **Progress** (body-weight trend chart, weekly muscle-volume landmark bars, measurement deltas, PR leaderboard)
  - Live sync with Pi tool calls (`gym.changed`), workspace navigation (`gym_navigate`, `gym_get_active_context`), and Bond (dark) / Panda (light) theme integration

## Installation

- **In piframe:** Open **Settings → Extensions** and install `npm:piframe-gym`.
- **Via Pi CLI:**
  ```bash
  pi install npm:piframe-gym
  ```

## Development

```bash
npm install
npm run build      # Builds dist/piframe/{workspace,main,pi-extension}.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```

## License

MIT

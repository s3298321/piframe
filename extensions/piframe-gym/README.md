# piframe-gym

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` local workspace for strength & gym training — covering **Daily Workouts**, **Programs**, an **Exercise Library** with per-exercise weight & repetition history, and timestamped **Progress Snapshots** backed by plain, git-committable files in your vault.

- **Vanilla `pi` TUI compatible:** Registers `./dist/piframe/pi-extension.mjs` (zero external runtime npm dependencies) and ships an on-demand Pi skill under `./skills/gym-coach`, storing data lazily under `<vault>/.pi/piframe-extension-data/piframe-gym/`. Vanilla `pi` ignores the `"piframe"` manifest field completely.
- **File-backed & local-only:** Stores unit preferences in `settings.json`, custom/overridden exercises in `exercises.json`, timestamped metric snapshots in `snapshots.json`, training programs in `programs/<slug>--<id>.json`, and daily workouts in `workouts/<YYYY-MM-DD>.json`. No network APIs or SQLite.
- **Gym workspace (`./dist/piframe/workspace.mjs`):**
  - **Daily Timeline:** Vertical infinite-scroll date rail matching `piframe-diet`, one-click start from the active program's workouts, and fast inline set logging (weight × reps with previous-session reference and dynamic PR detection)
  - **Programs:** Single active program at a time defining workouts and ordered exercises (sets & reps filled per session)
  - **Exercises:** ~55 curated + custom exercises shared across programs, with PR cards, zero-dependency SVG progression charts (`Top Weight`, `e1RM`, `Session Volume`), and clickable session history
  - **Progress:** Record timestamped metric snapshots (weight, optional body measurements/volumes, body fat %, custom metrics, notes), inspect individual snapshots, and track any metric over time
  - Live sync with Pi tool calls (`gym.changed`), workspace navigation (`gym_navigate`, `gym_get_active_context`), and Bond (dark) / Panda (light) theme integration

## Development

```bash
npm install
npm run build      # Builds dist/piframe/{workspace,main,pi-extension}.mjs
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```

## License

MIT

---
name: gym-coach
description: Workflows and evidence-based strength & hypertrophy coaching for piframe-gym — managing training objectives (mass gain/hypertrophy, strength, cut, recomp, maintenance), exercise library, multi-week mesocycle programs, post-workout logging, double progression, RIR/RPE autoregulation, deload timing, fractional weekly muscle volume, PR tracking, and 7-day body weight & circumference trends. Load this skill whenever the user asks about workouts, gym training, progressive overload, splits/programs, muscle volume, PRs, body weight trends, or logging a gym session.
---

# Strength & Gym Coach Guide (`piframe-gym`)

Use this skill whenever helping the user plan training programs, log or review workouts, track progressive overload, balance weekly muscle-group volume, or interpret body weight and measurement trends. All data lives locally under `<vault>/.pi/piframe-extension-data/piframe-gym/`.

---

## 1. Check Live Context & Training Profile First

1. Call `gym_get_active_context` whenever the user refers to *"today"*, *"this workout"*, *"this program"*, *"this exercise"*, or *"what I'm looking at"* — it returns `view` (`day`, `programs`, `exercises`, `progress`), `selectedDate`, `programId`, and `exerciseId` (or `{ mode: "cli" }` outside desktop).
2. Call `gym_get_profile` to respect the user's:
   - **Objective:** `hypertrophy` (mass gain), `strength`, `cut`, `recomp`, or `maintenance`.
   - **Units:** `weightUnit` (`kg` / `lb`), `lengthUnit` (`cm` / `in`), and `effortMetric` (`rir` or `rpe`, where `RPE = 10 - RIR`).
   - **Volume Landmarks:** Per-muscle weekly `[min, max]` effective set targets.
   - **Weight Rate Target:** e.g. `+0.25 kg/wk` for lean mass gain, `-0.5 kg/wk` for a cut, `0` for recomp/maintenance.

---

## 2. Conversational Post-Workout Logging (Desktop-First Workflow)

Because `piframe` runs on desktop while workouts happen in the gym, users often dictate or paste their session afterward:

1. Call `gym_list_exercises` (with `query` or `muscle`) to resolve exercise names to canonical IDs (avoid creating duplicates if a built-in exercise already exists; create a custom exercise with `gym_create_exercise` only when truly missing).
2. Separate `warmup` sets (`type: "warmup"`, excluded from effective volume and PRs) from `working`, `drop`, and `failure` sets.
3. Log the session in one call using `gym_create_workout` with `status: "completed"` (omitted `set.completed` defaults to `true`), OR update a planned session with `gym_update_workout` + `gym_complete_workout`.
4. Remember dumbbell `perHand` exercises store the **single-dumbbell weight** (the app automatically doubles it for tonnage and e1RM). For `bodyweight` exercises (e.g. Pull-Up, Weighted Dip), `weight` is **added weight** (`0` for pure bodyweight). For `assisted` exercises, `weight` is **counterweight assistance** (lower = stronger).
5. After logging, inspect the returned enriched session (`setPrBadges`, `stats`) and call out any **new PRs** or standout progressions, then navigate the user to the date via `gym_navigate({ view: "day", date })`.

---

## 3. Program & Mesocycle Design

1. Inspect existing programs (`gym_list_programs`) and current weekly volume (`gym_get_progress_summary`).
2. When authoring or revising a split (`gym_create_program` / `gym_update_program`):
   - Assign sensible compound-first ordering, rep ranges (`6–10` / `8–12` for main hypertrophy compounds, `10–15` / `12–20` for isolations; `3–6` for strength compounds), target RIR (`1–3` for hypertrophy, `2–3` for heavy compounds), and rest times (`120–180s` compounds, `60–90s` isolations).
   - Inspect the returned `weeklyVolume` (which counts `1.0×` primary muscles and `0.5×` secondary muscles) against `profile.volumeLandmarks` to catch under-dosed muscles (commonly side delts, rear delts, hamstrings, calves) or excessive junk volume.
   - Include a `deloadWeek` (typically week 5–8 of a mesocycle) when building multi-week blocks.
3. Use `gym_schedule_program_week` to schedule planned sessions for the upcoming week, or `gym_start_program_workout` to load a single day onto `date`.

---

## 4. Progressive Overload, Autoregulation & Deloads

- Inspect `gym_get_exercise_history` before prescribing targets — it includes historical sets, dynamic PRs, and `suggestion` computed from the program's progression model (`double_progression`, `linear_load`, `rpe_based`, or `custom`).
- **Double progression (hypertrophy default):** Stay at the same weight until every working set reaches `repRangeMax` at/within target RIR, then add one plate increment (`2.5 kg` barbell / `2 kg` DB / `5 lb`) and drop back to `repRangeMin`.
- **Deload signals:** If performance (e1RM or reps at equal weight) drops across 2+ consecutive sessions while RIR is low or soreness/fatigue in `gym_list_body_metrics` is elevated (`soreness >= 4`, `energy <= 2`), recommend a deload week (`~60%` sets, `~85%` load, `3–4 RIR`).

---

## 5. Interpreting Body Weight & Measurements

- **Never overreact to a single daily weigh-in.** Always evaluate `bodyWeightTrend.latest7dAvg` and `bodyWeightTrend.weeklyRate` from `gym_get_progress_summary`.
- For **Hypertrophy / Mass Gain**, compare `weeklyRate` against `targetWeeklyWeightChange` (typically `+0.2` to `+0.35 kg/wk` for lean mass gain) alongside circumference deltas (`chest`, `arms`, `thighs` rising while `waist` grows slowly or holds steady).
- Use `gym_log_body_metrics` to record daily weight, readiness (`sleepHours`, `energy`, `soreness`, `motivation`), and periodic tape measurements.

---

## 6. Navigating the Desktop Workspace

- After creating or reviewing a workout, program, exercise, or progress report in `piframe` desktop, call `gym_navigate({ view, date?, programId?, exerciseId? })` so the user lands directly on what you updated.
- In vanilla `pi` CLI mode, `gym_navigate` returns a graceful unavailable error — simply present a crisp summary in text.

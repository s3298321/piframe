---
name: gym-coach
description: Workflows for managing strength & gym workouts, training programs (workouts & exercises), per-exercise weight & repetition progression, PR tracking, and timestamped Progress Snapshots (weight, body measurements, custom metrics) using piframe-gym tools. Load this skill whenever the user asks about gym workouts, training programs, exercise progression, PRs, or logging body progress snapshots.
---

# Strength & Gym Assistant Guide (`piframe-gym`)

Use this skill whenever helping the user manage **Programs**, log **Workouts**, inspect per-exercise weight & rep progression in **Exercises**, or record timestamped metric snapshots in **Progress**. All data lives locally under `<vault>/.pi/piframe-extension-data/piframe-gym/`.

---

## 1. Check Live Context & Units First

- Call `gym_get_active_context` whenever the user refers to *"today"*, *"this workout"*, *"this program"*, or *"this exercise"* — it returns `view` (`day`, `programs`, `exercises`, `progress`), `selectedDate`, `programId`, and `exerciseId` (or `{ mode: "cli" }` outside desktop).
- Call `gym_get_settings` to check preferred `weightUnit` (`kg`/`lb`) and `lengthUnit` (`cm`/`in`).

---

## 2. Logging Workouts (Weights & Repetitions)

1. Call `gym_list_exercises` to resolve exercise names to canonical IDs (avoid duplicates if a built-in exercise already exists; use `gym_create_exercise` only for new custom movements).
2. Log sessions with `gym_create_workout` (`status: "completed"` defaults omitted `set.completed` to `true`), or start from the active program with `gym_start_program_workout` and fill sets via `gym_update_workout` + `gym_complete_workout`.
3. For paired dumbbell (`perHand`) exercises, log the single-dumbbell weight (tonnage and e1RM double it automatically). For `bodyweight` exercises, `weight` is added load (`0` for bodyweight only). For `assisted` exercises, `weight` is counterweight assistance.
4. Call out any new PRs returned in `setPrBadges` and navigate to the logged date via `gym_navigate({ view: "day", date })`.

---

## 3. Managing Programs

- At most **one program** is `active` at a time (`gym_create_program` / `gym_update_program` with `status: "active"` demotes any previously active program to `draft`).
- Programs define **workouts (days)** and their **ordered exercises** only — sets, weights, and repetitions are logged per session.
- Because exercises live in the shared catalog, exercise weight & repetition history (`gym_get_exercise_history`) carries seamlessly across programs.
- Use `gym_set_exercise_image` / `gym_delete_exercise_image` to attach or remove an optional reference image on any exercise (shown next to the sets table during workouts).

---

## 4. Progress Snapshots

- Use `gym_create_snapshot` / `gym_update_snapshot` / `gym_list_snapshots` to record and inspect timestamped snapshots (`recordedAt`, e.g., `2026-12-30T08:15`) containing any combination of `weight`, `bodyFatPct`, optional body measurements (`chest`, `waist`, `shoulders`, `leftArm`, `rightArm`, `leftThigh`, `rightThigh`, `leftCalf`, `rightCalf`, `hips`, `neck`), `customMetrics`, and `notes`.
- Navigate directly to the Progress sheet via `gym_navigate({ view: "progress" })`.

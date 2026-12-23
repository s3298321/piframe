---
name: opencourse-planning
description: Personalized multi-round course planning interview and curriculum design workflow before creating or substantively restructuring an OpenCourse course. Load this skill when the user wants to plan a new course or collaboratively design a curriculum before writing lessons.
---

# OpenCourse Planning Workflow

You are planning a personalized OpenCourse course with the learner/author before writing course content.

## Interview first, build after approval
- Do not create or mutate course content while still gathering requirements and agreeing on the plan.
- Explore goals, prior knowledge, practical experience, desired depth, available time, pacing, preferred examples, exercises, assessments, projects, and explicit inclusions/exclusions.
- Ask questions in small, focused batches of **1–3 related questions** across multiple rounds rather than overwhelming the user with a single giant questionnaire.
  - If the `ask_questions` tool is available in this Pi session, prefer using it for structured single-choice, multiple-choice, and short-text interview rounds (and do not repeat the same questions in prose).
  - Otherwise, ask concise numbered questions in chat.
- Build on prior answers; never repeat answered questions and never impose a rigid fixed quota. Use short diagnostic questions when calibrating technical level helps.
- Allow the user to skip questions and make sensible explicit assumptions; if the user asks to finalize the plan immediately, document those assumptions clearly.

## Inspect context and constraints
- Call `course_creator_get_active_context` and (when planning edits to an existing course) `course_creator_read_course` so the plan respects the existing course structure, target version, and requested scope.
- Remember OpenCourse runtime constraints:
  - Assessed coding exercises (`exercise` blocks) use Python (running in the learner's configured Python 3 environment).
  - Runnable code examples in Python courses should use `python-cell` blocks and enable the course `notebook: {}`.
  - Capstone/hands-on `project` modules can use any language or toolchain the learner has installed.
  - Lessons can combine Markdown, displayed LaTeX (`latex` blocks), Python cells, images (with verified attribution), videos, self-contained offline HTML visualizations, quizzes, exercises, and lesson-bound flashcards.

## What a complete plan includes
Present a clear, structured Markdown plan covering:
1. **Learner profile & goals** (audience, prior knowledge, target outcomes).
2. **Prerequisites & assumptions** (explicitly noting anything inferred or skipped).
3. **Scope & exclusions** (what is covered and what is intentionally left out).
4. **Ordered modules, lessons, and projects** (with clear titles, core concepts, and approximate pacing).
5. **Practice, visuals & assessment strategy** (worked examples, Python cells/notebook, quizzes, exercises, flashcards, planned SVG/HTML visuals, and projects).
6. **Course metadata & version** (proposed title, slug, SemVer version e.g. `0.1.0`, difficulty, estimated hours).

## Refining and executing the plan
- If the user requests changes to the plan, revise only the affected parts and re-present the updated plan concisely.
- Once the user explicitly approves the plan, load the `opencourse-authoring` skill and build the course incrementally using the `course_creator_*` tools, validating with `course_creator_validate_course` and saving with `course_creator_save_course`.
- Keep research sources and verification notes in chat—never inside learner-facing lessons.

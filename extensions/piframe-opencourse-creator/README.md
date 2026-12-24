# piframe-opencourse-creator

Local-first OpenCourse authoring studio for [`pi`](https://github.com/earendil-works/pi) and `piframe`.

## Features
- **Created courses library & overview**: Manage courses you authored without learner progress clutter, export portable `.zip` archives, or delete courses cleanly.
- **Manual & AI Course Editor**:
  - **Manual mode**: Three-pane resizable studio (Outline / Elements palette, full metadata/lesson/block/flashcard forms with live SemVer validation & CodeMirror editors, and live Preview).
  - **AI mode**: Hides the manual form pane so Outline + Live Preview expand alongside `piframe`'s built-in Pi chat panel, with selection quoting (`Ask about`) and live diff motion as Pi edits the course through `course_creator_*` tools.
- **Shared storage with `piframe-opencourse`**: Saved courses live directly in `<vault>/.pi/piframe-extension-data/piframe-opencourse/courses/<courseId>/` with `source: "created"` and schema v1.9, immediately playable in `piframe-opencourse`.
- **On-demand Pi skills**: Bundles `opencourse-authoring` and `opencourse-planning` skills under `skills/` so Pi loads authoring and planning guidance on demand.

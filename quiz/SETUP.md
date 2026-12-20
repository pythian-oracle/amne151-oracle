# Sphinx quiz — Term 2 setup

The live quiz now runs on this site’s own server and database. Firebase is no longer used.

## Run locally

```bash
npm install
npm start
```

Open `http://127.0.0.1:3000/`. Presenter tools (`/quiz/host.html` and `/quiz/scorebook.html`) ask for the presenter secret. On this machine, if `SPHINX_HOST_SECRET` is unset, the server prints a local-only secret at startup.

Published hosting uses Postgres (`DATABASE_URL`) and the generated `SPHINX_HOST_SECRET`.

## Modes

| Mode | URL |
|------|-----|
| Self-quiz | `…/quiz/self.html?quiz=lecture-review-1` |
| Weekly self-study | `…/quiz/self.html` (unlocked after the live session, or by the presenter) |
| Presenter | `…/quiz/host.html` |
| Scorebook | `…/quiz/scorebook.html` |
| Student | QR / `…/quiz/play.html?room=XXXX` |

### Live session

- Host signs in, then chooses **section**, **week (1–12)**, and **quiz**.
- Students join with their **full name**. The same name reconnects after a refresh and matches across weeks in that section.
- Scores use the existing Sphinx math: 1000 base + up to 500 speed on graded short/MC items.
- **End session** saves attendance and weekly scores, then unlocks that week for self-study. It does not wipe the term records.
- Projector **Show student names** toggles real names on the answer wall and leaderboard.

### Scorebook

- Per section or all sections: students × Weeks 1–12, attendance, scores, totals.
- Rename sections (for example 201 / 203 / 204).
- CSV export is UTF-8 with BOM for Apple Numbers / Canvas.
- Self-study practice never writes attendance or live weekly scores.

## Question JSON types

Shared file: `quiz/quizzes/<id>.json`. Formats remain `short` (legacy `type`), `open`, `mc`, `cloud`, plus Hard Mode gates.

## Adding a quiz

1. Add `quiz/quizzes/my-quiz.json`
2. Restart the server (the catalog is read from that folder)
3. Presenter: pick it when opening a room, or assign it to a week on the scorebook page
4. Self: `self.html?quiz=my-quiz`

Do not rerun `build_lr3.py` unless you are regenerating quiz content on purpose.

## Dev checks

```bash
npm test
```

# Sphinx quiz — Term 2 setup

The live quiz uses a Postgres-backed API. Firebase is no longer used.

## Hosting split

Students and the presenter open the **frontend on GitHub Pages**:

`https://pythian-oracle.github.io/amne151-oracle/`

That site serves the Oracle pages and the quiz HTML/JS/CSS. Quiz JSON with answer keys is **not** loaded from GitHub Pages. `quiz/play.js` and `quiz/self.js` always call the API through `quiz/api.js`.

The **API and database** stay on Grok Build:

`https://amne-oracle.apps.grok.bot`

When the page hostname is `pythian-oracle.github.io`, `quiz/api.js` sends `/api/*` requests to that Grok Build origin. On `localhost`, `127.0.0.1`, or `amne-oracle.apps.grok.bot`, the same helper uses same-origin `/api/*`.

Join links and QR codes are built with relative URLs such as `new URL("play.html", window.location.href)`, so a Pages room opens as:

`https://pythian-oracle.github.io/amne151-oracle/quiz/play.html?room=XXXX`

The Grok Build API allowlists `https://pythian-oracle.github.io` for CORS and CSRF. Presenter sign-in returns a signed session token; Pages stores it in `sessionStorage` and sends `Authorization: Bearer <token>` because third-party cookies are blocked. CSV export fetches the scorebook with that Bearer header and downloads a Blob.

If GitHub Pages publishes the whole repository, `quiz/quizzes/*.json` would be downloadable and those files contain answer keys. Keep Pages from publishing that folder, or publish only the static frontend files the pages actually load. The Grok Build server is API-only in production: it serves `/api/*` plus `GET /` and `GET /health`, and returns 404 for HTML, CSS, JS, and other static paths.

Student browsers must be able to call the Grok Build API. A private Grok Bot sign-in gate in front of `https://amne-oracle.apps.grok.bot` will block those cross-origin requests.

## Run locally

```bash
npm install
npm start
```

`npm start` runs the API only. `GET http://127.0.0.1:3000/` returns `{"ok":true,"service":"amne151-sphinx-api"}`. Open the frontend from GitHub Pages, or serve the repo files with a static server and point that local page at the API. Presenter tools ask for the presenter secret. On this machine, if `SPHINX_HOST_SECRET` is unset, the server prints a local-only secret at startup. `npm test` starts the API with a test-only static flag so Playwright can load the quiz pages locally.

Published hosting uses Postgres (`DATABASE_URL`) and the generated `SPHINX_HOST_SECRET`.

## Modes

| Mode | URL |
|------|-----|
| Self-quiz | `…/quiz/self.html?quiz=lecture-review-1` |
| Weekly self-study | `…/quiz/self.html` lists only quizzes the presenter has unlocked. Direct links such as `…/quiz/self.html?quiz=lecture-review-1&weekly=1&week=1&section=1` work when that week is unlocked. |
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

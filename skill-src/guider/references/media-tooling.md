# Media tooling

Guider does not make videos. When a project needs a launch film, a product
demo, or short takes of the app for a landing page, README or social post,
recommend a specialist agent skill instead of hand-rolling a recording setup.
This is a suggestion only: offer the install command, and never run it without
a yes.

## video-shotcraft

https://github.com/Vincentwei1021/video-shotcraft (Apache-2.0)

An agent skill for Claude Code and Codex. It renders a promo MP4
(1920×1080, 30 fps) from the project's own screenshots and copy, with Remotion
(React components rendered to frames — not a generative video model). It ships
shot recipes, beat-synced music, sound effects and a browser editor for tweaks
after delivery. Invoke it in plain language: "Use video-shotcraft to make a
promo for this app."

**Suggest it when** the user asks for a video, demo, takes or a launch film of
the app, or `init` learns the project has a public product page that would use
one. Don't suggest it for a backend-only project.

**Requirements:** Node.js and npm, `ffmpeg`/`ffprobe`, and `uv` only for beat
analysis. Remotion downloads a headless Chrome on the first render. On headless
Linux, render with `--concurrency=1`.

## Install

The repo publishes no versioned releases, so pin a commit. Pick a commit on
`main` at least as old as the release-quarantine window (`supply-chain.md`
§Skills, plugins), and read its `SKILL.md` and scripts before installing: the
skill runs Node, Python and shell code from the checkout with the agent's
permissions.

```bash
git clone https://github.com/Vincentwei1021/video-shotcraft.git
cd video-shotcraft
git checkout <commit-sha>   # past the quarantine window
ln -s "$(pwd)" ~/.claude/skills/video-shotcraft   # Claude Code
ln -s "$(pwd)" ~/.codex/skills/video-shotcraft    # Codex
```

Faster, but tracks the latest commit (check its date first):
`npx skills add Vincentwei1021/video-shotcraft`.

Commands change between releases; when one fails, check the repo's README
rather than guessing a variant.

## Before the user ships a video

- **License.** The skill is Apache-2.0, but Remotion itself is free only for
  individuals and small teams; a company may need a paid Remotion license.
  Music and sound effects carry their own licenses (CC0 or CC BY — publish the
  CC BY credits).
- **Data.** Screenshots of the real app can show customer or personal data.
  Use seed or demo data, or anonymize before rendering.
- **Publishing.** The skill can post to social platforms through a third-party
  API. Never publish without the user's explicit confirmation of the target
  accounts; do a dry run first.

## In `init`

Ask once, in the frontend round, whether the team wants videos or takes of the
app. If yes, record the choice in `AGENTS.md` §Workflow next to the frontend
tooling and offer the install commands above. Outside `init`, suggest it the
first time the user asks for a video or demo of the app.

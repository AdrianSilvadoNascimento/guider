import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { colors, mono } from "./theme";

// Shown as released; `@latest` keeps the commands valid across versions.
const VERSION = "v2.1.0";
const COMMAND = "npx @adrianfsf/guider@latest skills install guider --claude --project";
const UPDATE = "npx @adrianfsf/guider@latest skills update guider";

type Line = { at: number; text: React.ReactNode };

const Dim: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span style={{ color: colors.muted }}>{children}</span>
);

// Frame at which each output line appears (30 fps).
const TYPE_START = 15;
const CHARS_PER_FRAME = 1.6;
const TYPE_END = TYPE_START + Math.ceil(COMMAND.length / CHARS_PER_FRAME);
// The update command starts typing once the install output has settled.
const UPDATE_START = TYPE_END + 130;
const UPDATE_END = UPDATE_START + Math.ceil(UPDATE.length / CHARS_PER_FRAME);

const Ok: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span style={{ color: colors.accent2 }}>{children}</span>
);

const OUTPUT: Line[] = [
  { at: TYPE_END + 22, text: <Dim>Release quarantine: 1 day(s), from .npmrc min-release-age.</Dim> },
  {
    at: TYPE_END + 30,
    text: (
      <>
        <Ok>✓ Installed</Ok> <b>guider</b> {VERSION} <Dim>→ ./.claude/skills/guider</Dim>
      </>
    ),
  },
  { at: TYPE_END + 60, text: <Dim># then, inside Claude Code or Codex:</Dim> },
  { at: TYPE_END + 80, text: <span style={{ color: colors.warn, fontWeight: 700 }}>/guider init</span> },
  { at: TYPE_END + 115, text: <Dim># later, from the project root:</Dim> },
  {
    at: UPDATE_END + 22,
    text: (
      <>
        <Ok>✓</Ok> <b>guider</b> {VERSION} is up to date <Dim>→ ~/.claude/skills/user/guider</Dim>
      </>
    ),
  },
  {
    at: UPDATE_END + 30,
    text: (
      <>
        <Ok>✓ Updated</Ok> <b>guider</b> v2.0.0 → {VERSION} <Dim>→ ./.claude/skills/guider</Dim>
      </>
    ),
  },
  {
    at: UPDATE_END + 40,
    text: (
      <>
        <Ok>✓ Refreshed 2 agent hook script(s)</Ok> <Dim>in scripts/guider-hooks/</Dim>
      </>
    ),
  },
];

// One typed shell prompt with a blinking cursor while it types.
const Prompt: React.FC<{ frame: number; text: string; start: number; end: number }> = ({ frame, text, start, end }) => {
  const typed = text.slice(0, Math.max(0, Math.floor((frame - start) * CHARS_PER_FRAME)));
  const cursorOn = Math.floor(frame / 15) % 2 === 0;
  return (
    <div style={{ whiteSpace: "pre-wrap" }}>
      <span style={{ color: colors.accent2 }}>$ </span>
      {typed.replace(/-/g, "\u2011")}
      {frame < end + 8 && cursorOn ? <span style={{ background: colors.text }}>&nbsp;</span> : null}
    </div>
  );
};

const Spinner: React.FC<{ frame: number; label: string }> = ({ frame, label }) => (
  <div style={{ color: colors.accent }}>
    {"⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[Math.floor(frame / 2) % 10]} <span style={{ color: colors.text }}>{label}</span>
  </div>
);

const Output: React.FC<{ frame: number; lines: Line[] }> = ({ frame, lines }) => (
  <>
    {lines.filter((l) => frame >= l.at).map((l, i) => (
      <div key={i} style={{ opacity: interpolate(frame, [l.at, l.at + 6], [0, 1], { extrapolateRight: "clamp" }) }}>
        {l.text}
      </div>
    ))}
  </>
);

export const InstallDemo: React.FC = () => {
  const frame = useCurrentFrame();
  const fadeIn = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: "clamp" });

  return (
    <AbsoluteFill style={{ background: colors.bg, padding: 32, opacity: fadeIn }}>
      <div
        style={{
          flex: 1,
          borderRadius: 14,
          border: `1px solid ${colors.border}`,
          background: colors.panel,
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div style={{ display: "flex", gap: 8, padding: "14px 18px", borderBottom: `1px solid ${colors.border}` }}>
          {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
            <div key={c} style={{ width: 14, height: 14, borderRadius: 7, background: c }} />
          ))}
          <div style={{ marginLeft: 12, fontFamily: mono, fontSize: 15, color: colors.muted }}>~/my-project</div>
        </div>
        <div style={{ padding: "20px 26px", fontFamily: mono, fontSize: 19, lineHeight: 1.6, color: colors.text }}>
          <Prompt frame={frame} text={COMMAND} start={TYPE_START} end={TYPE_END} />
          {frame >= TYPE_END + 8 && frame < TYPE_END + 22 ? <Spinner frame={frame} label="Installing guider..." /> : null}
          <Output frame={frame} lines={OUTPUT.filter((l) => l.at < UPDATE_START)} />
          {frame >= UPDATE_START ? <Prompt frame={frame} text={UPDATE} start={UPDATE_START} end={UPDATE_END} /> : null}
          {frame >= UPDATE_END + 8 && frame < UPDATE_END + 22 ? <Spinner frame={frame} label="Updating guider..." /> : null}
          <Output frame={frame} lines={OUTPUT.filter((l) => l.at >= UPDATE_START)} />
        </div>
      </div>
    </AbsoluteFill>
  );
};

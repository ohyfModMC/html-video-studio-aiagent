#!/usr/bin/env bash
# ============================================================
#  html-video-studio  ->  other AI agents (Claude Code / Cursor / generic)
#  Usage:  bash install-agents.sh      (macOS / Linux / Git Bash)
#  Links SKILL.md / USAGE.md where those tools look. Safe to re-run.
# ============================================================
set -u
STUDIO="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${HOME:-$USERPROFILE}"
echo "Studio: $STUDIO"

link_or_copy() { # $1 target  $2 destination
  if [ -e "$2" ] || [ -L "$2" ]; then
    echo "exists: $2"
  elif ln -s "$1" "$2" 2>/dev/null; then
    echo "linked: $2"
  else
    cp "$1" "$2" && echo "copied: $2"
  fi
}

# ---- 1. Claude Code: user-level skill ----
CC="$HOME_DIR/.claude"
if [ -d "$CC" ]; then
  mkdir -p "$CC/skills/html-video-studio"
  link_or_copy "$STUDIO/SKILL.md" "$CC/skills/html-video-studio/SKILL.md"
  echo "Claude Code skill installed. In Claude Code run:  /skills   (should list html-video-studio)"
else
  echo "[skip] $CC not found - install Claude Code first."
  echo "       Manual: mkdir -p $CC/skills/html-video-studio && cp SKILL.md there"
fi

# ---- 2. Generic agents: CLAUDE.md -> AGENTS.md in the studio root ----
if [ ! -e "$STUDIO/CLAUDE.md" ]; then
  printf '@AGENTS.md\n' > "$STUDIO/CLAUDE.md" && echo "created $STUDIO/CLAUDE.md"
else
  echo "exists: $STUDIO/CLAUDE.md"
fi

# ---- 3. Report ----
cat <<EOF

Done. What each tool reads:
  Claude Code      ~/.claude/skills/html-video-studio/SKILL.md   (auto)
  Claude Code      ./CLAUDE.md  (in this folder, auto)
  Cursor           .cursor/rules/html-video-studio.mdc           (optional, see agents/cursor)
  Codex / others   ./AGENTS.md  (in this folder, auto)
  Any agent        agents/claude-code/html-video-studio.md       (paste or point to it)

Smoke test for any agent:
  node $STUDIO/bin/render.mjs check
  node $STUDIO/bin/render.mjs render examples/avg-demo/tiny.json
EOF

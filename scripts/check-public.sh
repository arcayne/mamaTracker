#!/bin/sh
# Refuses content that must not be in this public repository (see AGENTS.md).
#
#   scripts/check-public.sh staged            what is staged for the next commit
#   scripts/check-public.sh tree <commit>     everything in one commit
#   scripts/check-public.sh message <file>    a commit message
#   scripts/check-public.sh ident <text>      an author or committer line
#
# The hooks in .githooks/ run it. Switch them on once per clone:
#   git config core.hooksPath .githooks
#
# Two lists of patterns are checked:
# 1. The shapes below: machine paths, private email addresses, addresses of a live backend, keys.
# 2. Your own words, one extended regular expression per line, in .public-check.local at the
#    repository root. That file is git-ignored, because the list is itself private: real names,
#    your project reference, anything else that must never appear. It is matched without regard
#    to case. Lines starting with # are comments. Do not use \b: not every git supports it.

set -u
cd "$(git rev-parse --show-toplevel)" || exit 2

SHAPES='/Users/[A-Za-z0-9._-]+/|/home/[a-z0-9._-]+/'
SHAPES="$SHAPES"'|[A-Za-z0-9._%+-]+@(gmail|googlemail|hotmail|outlook|live|icloud|proton|protonmail|yahoo)\.'
SHAPES="$SHAPES"'|[a-z]{20}\.supabase\.co|[a-z0-9-]+\.pages\.dev'
SHAPES="$SHAPES"'|1:[0-9]{10,}:android:[0-9a-f]{10,}'
SHAPES="$SHAPES"'|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}'
SHAPES="$SHAPES"'|sb_secret_[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{30,}|APA91b|"private_key": *"-----BEGIN'

LOCAL=""
if [ -f .public-check.local ]; then
  LOCAL=$(grep -v -E '^[[:space:]]*(#|$)' .public-check.local | paste -s -d '|' -)
fi

# This file holds the patterns themselves, so it is left out of the scans.
SKIP=':!scripts/check-public.sh'
found=0

report() {
  echo "check-public: $1" >&2
  echo "$2" | cut -c1-160 | sed 's/^/  /' >&2
  found=1
}

scan_git() { # $1 = label, rest = git grep arguments that select what to read
  label=$1
  shift
  hits=$(git grep -n -I -E -e "$SHAPES" "$@" -- . "$SKIP" 2>/dev/null)
  [ -n "$hits" ] && report "$label holds a machine path, a private address, a live backend address or a key:" "$hits"
  if [ -n "$LOCAL" ]; then
    hits=$(git grep -n -I -i -E -e "$LOCAL" "$@" -- . "$SKIP" 2>/dev/null)
    [ -n "$hits" ] && report "$label holds a word from .public-check.local:" "$hits"
  fi
}

scan_text() { # $1 = label, $2 = text
  hits=$(printf '%s\n' "$2" | grep -n -E -e "$SHAPES")
  [ -n "$hits" ] && report "$1 holds a machine path, a private address, a live backend address or a key:" "$hits"
  if [ -n "$LOCAL" ]; then
    hits=$(printf '%s\n' "$2" | grep -n -i -E -e "$LOCAL")
    [ -n "$hits" ] && report "$1 holds a word from .public-check.local:" "$hits"
  fi
}

case "${1:-}" in
  staged) scan_git "The staged content" --cached ;;
  tree) scan_git "Commit $2" "$2" ;;
  message) scan_text "The commit message" "$(grep -v '^#' "$2")" ;;
  ident) scan_text "The author or committer" "$2" ;;
  *)
    echo "usage: scripts/check-public.sh staged | tree <commit> | message <file> | ident <text>" >&2
    exit 2
    ;;
esac

if [ "$found" -ne 0 ]; then
  echo "check-public: this repository is public. Take that out, or keep it in a git-ignored file. See AGENTS.md." >&2
  exit 1
fi
exit 0

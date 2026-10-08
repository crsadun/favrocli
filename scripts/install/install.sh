#!/bin/bash
# Installs this command line tool on macOS or Linux from the unzipped folder:
# checks Node.js, copies the files, puts the folder on the PATH and tests the
# result. It installs into your home folder, so run it without sudo:
#
#   bash install.sh [--dir <folder>] [--yes] [--no-path]
#
# --yes accepts every default. --no-path skips the PATH change, for a test run.
# This installer ships with favrocli. It finds the tool from the
# .cjs file next to it. It runs on the bash 3.2 that macOS ships.
set -eu

MIN_NODE=20
SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OS="$(uname -s)"
DIR=""
YES=0
NO_PATH=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="${2:-}"; shift 2 ;;
    --yes | -y) YES=1; shift ;;
    --no-path) NO_PATH=1; shift ;;
    -h | --help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

BUNDLE=""
for file in "$SOURCE"/*.cjs; do
  if [ -f "$file" ]; then BUNDLE="$file"; break; fi
done
if [ -z "$BUNDLE" ]; then
  echo "No .cjs file next to install.sh. Run the installer from the unzipped folder." >&2
  exit 1
fi
TOOL="$(basename "$BUNDLE" .cjs)"
PACKAGE="${TOOL}cli"

# read -p writes the prompt to stderr, so ask works inside $( ).
ask() {
  if [ "$YES" = 1 ]; then printf '%s\n' "$2"; return; fi
  local answer=""
  read -r -p "$1 [$2] " answer </dev/tty || answer=""
  printf '%s\n' "${answer:-$2}"
}

confirm() {
  if [ "$YES" = 1 ]; then return 0; fi
  local answer=""
  read -r -p "$1 [Y/n] " answer </dev/tty || answer=""
  case "$answer" in "" | [Yy]* | [Jj]*) return 0 ;; *) return 1 ;; esac
}

fail() {
  echo
  echo "The test failed: $1" >&2
  exit 1
}

node_major() {
  if command -v node >/dev/null 2>&1; then
    node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
  else
    echo 0
  fi
}

# Homebrew is often installed but not on the PATH of a new shell yet.
find_brew() {
  if command -v brew >/dev/null 2>&1; then command -v brew; return; fi
  for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -x "$candidate" ]; then echo "$candidate"; return; fi
  done
}

install_node() {
  local major brew
  major="$(node_major)"
  if [ "$major" -ge "$MIN_NODE" ]; then
    echo "Node.js $(node --version) found."
    return
  fi
  if [ "$major" -gt 0 ]; then
    echo "Node.js $(node --version) is too old. $PACKAGE needs Node.js $MIN_NODE or newer."
  else
    echo "Node.js is not installed. $PACKAGE needs Node.js $MIN_NODE or newer."
  fi
  brew="$(find_brew || true)"
  if [ -n "$brew" ] && confirm "Install Node.js with Homebrew (brew install node) now?"; then
    "$brew" install node
    eval "$("$brew" shellenv)"
    hash -r
    if [ "$(node_major)" -ge "$MIN_NODE" ]; then
      echo "Node.js $(node --version) installed."
      return
    fi
    echo "The Homebrew install did not give a usable Node.js."
  fi
  if [ "$OS" = Darwin ]; then
    echo "Install Node.js LTS with the macOS installer from https://nodejs.org/en/download,"
    echo "then run this installer again. The macOS installer asks for an administrator password."
    echo "On a managed Mac without administrator rights, ask your IT support."
    if [ "$YES" != 1 ]; then open "https://nodejs.org/en/download" 2>/dev/null || true; fi
  else
    echo "Install Node.js $MIN_NODE or newer with your package manager or from"
    echo "https://nodejs.org/en/download, then run this installer again."
  fi
  exit 1
}

if [ "$(id -u)" = 0 ]; then
  echo "Do not run the installer with sudo. It installs into your home folder and needs no administrator rights." >&2
  exit 1
fi

# --- 1. Node.js --------------------------------------------------------------
echo "Installing $PACKAGE."
echo
install_node

# --- 2. Copy -----------------------------------------------------------------
DEFAULT_DIR="$HOME/tools/$PACKAGE"
if [ -z "$DIR" ]; then DIR="$(ask "Install folder" "$DEFAULT_DIR")"; fi
case "$DIR" in
  "~") DIR="$HOME" ;;
  "~/"*) DIR="$HOME/${DIR#\~/}" ;;
esac
if ! mkdir -p "$DIR" 2>/dev/null || [ ! -w "$DIR" ]; then
  echo "You have no write access to $DIR." >&2
  echo "Choose a folder in your home folder, for example $DEFAULT_DIR. Do not run the installer with sudo." >&2
  exit 1
fi
DIR="$(cd "$DIR" && pwd)"

if [ "$DIR" != "$SOURCE" ]; then
  for name in "$TOOL.cjs" "$TOOL" "$TOOL.ps1" README.md INSTALL.md CHANGELOG.md; do
    if [ -f "$SOURCE/$name" ]; then cp "$SOURCE/$name" "$DIR/$name"; fi
  done
fi
# A zip made on Windows carries no execute bit.
chmod 755 "$DIR/$TOOL"
if [ -f "$DIR/$TOOL.ps1" ]; then chmod 755 "$DIR/$TOOL.ps1"; fi
# Files from a downloaded zip carry the macOS quarantine mark.
if [ "$OS" = Darwin ]; then xattr -dr com.apple.quarantine "$DIR" 2>/dev/null || true; fi
echo "Copied $PACKAGE to $DIR."

# --- 3. PATH -----------------------------------------------------------------
SHELL_NAME="$(basename "${SHELL:-/bin/sh}")"
case "$SHELL_NAME" in
  zsh) RC="$HOME/.zshrc" ;;
  bash) if [ "$OS" = Darwin ]; then RC="$HOME/.bash_profile"; else RC="$HOME/.bashrc"; fi ;;
  fish) RC="fish" ;;
  *) RC="$HOME/.profile" ;;
esac

if [ "$NO_PATH" = 1 ]; then
  echo "Skipped the PATH change (--no-path)."
elif [ "$RC" = fish ]; then
  fish -c "fish_add_path -U '$DIR'"
  echo "Added $DIR to the fish PATH."
elif [ -f "$RC" ] && grep -qF "$DIR" "$RC"; then
  echo "$RC puts $DIR on the PATH already."
else
  printf '\n# Added by the %s installer\nexport PATH="%s:$PATH"\n' "$PACKAGE" "$DIR" >>"$RC"
  echo "Added $DIR to the PATH in $RC."
fi

# --- 4. Test -----------------------------------------------------------------
echo
echo "Testing the install..."
"$DIR/$TOOL" version || fail "$TOOL version returned exit code $?."
"$DIR/$TOOL" help --llm >/dev/null 2>&1 || fail "$TOOL help --llm returned exit code $?."

if [ "$NO_PATH" != 1 ]; then
  # Ask a new shell, because only a new shell reads the changed startup file.
  case "$SHELL_NAME" in
    zsh) FOUND="$(zsh -lic "command -v $TOOL" </dev/null 2>/dev/null | tail -n 1 || true)" ;;
    bash)
      if [ "$OS" = Darwin ]; then FLAGS=-lic; else FLAGS=-ic; fi
      FOUND="$(bash "$FLAGS" "command -v $TOOL" </dev/null 2>/dev/null | tail -n 1 || true)"
      ;;
    fish) FOUND="$(fish -lc "command -v $TOOL" </dev/null 2>/dev/null || true)" ;;
    *) FOUND="$("${SHELL:-/bin/sh}" -lc "command -v $TOOL" </dev/null 2>/dev/null || true)" ;;
  esac
  if [ -z "$FOUND" ]; then
    fail "a new terminal does not find $TOOL on the PATH. Add $DIR to the PATH yourself."
  elif [ "$FOUND" != "$DIR/$TOOL" ]; then
    echo "Warning: a new terminal finds another $TOOL first: $FOUND"
    echo "Remove that one from the PATH, or call $DIR/$TOOL with the full path."
  fi
fi
echo "The test passed."

# --- 5. Next steps -----------------------------------------------------------
echo
echo "$PACKAGE is installed in $DIR."
if [ "$NO_PATH" != 1 ]; then
  echo "Open a new terminal window. A window that is open now keeps the old PATH."
fi
echo "Then check the install with: $TOOL version"
echo
case "$TOOL" in
  favro)
    echo "Log in with your Favro email and a personal API token."
    echo "  In Favro, click your avatar, then My profile > API tokens, and create a token."
    echo "  Then run: favro login"
    ;;
esac
echo
echo "For every option, run: $TOOL help"
echo "For an LLM agent (Claude Code, Copilot, Codex), write this in its instructions:"
echo "  Use the $TOOL command. Run \"$TOOL help --llm\" first: it is the contract."

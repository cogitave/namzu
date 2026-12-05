#!/bin/sh
# Install the namzu terminal agent.
#
#   curl -fsSL https://raw.githubusercontent.com/bahadirarda/namzu/main/install.sh | sh
#
# The repository URL is the one advertised, because it is the one that serves
# this file. A short vanity URL is a nicer thing to type and would be a claim
# about hosting nobody has set up; when it exists, it can be added here.
#
# POSIX sh on purpose: this runs before namzu exists, on whatever shell the
# machine has, and a bashism here is a failure on the one path that has no
# fallback. Verified with `sh -n` in CI.
#
# What it does, in order, refusing rather than guessing at every step:
#
#   1. Finds a Node runtime and checks it is new enough.
#   2. Installs @namzu/cli globally.
#   3. If the global prefix is not writable, retries into a user-owned prefix
#      instead of asking for a privilege escalation the caller did not offer.
#   4. Verifies the binary actually answers before claiming success.
#
# Step 4 is the point. An installer that ends at "the package manager exited 0"
# reports success for a binary that is not on PATH, which is the failure mode
# this script exists to remove.

set -eu

NAMZU_PKG="@namzu/cli"
NAMZU_MIN_NODE=22
NAMZU_MIN_NODE_MINOR=13
# Pin with: NAMZU_VERSION=2.0.0 sh install.sh
NAMZU_VERSION="${NAMZU_VERSION:-latest}"
# Where a fallback install lands when the global prefix is not writable.
NAMZU_PREFIX="${NAMZU_PREFIX:-$HOME/.namzu}"

say() { printf '%s\n' "$*"; }
err() { printf 'install: %s\n' "$*" >&2; }

die() {
	err "$*"
	exit 1
}

have() { command -v "$1" >/dev/null 2>&1; }

# The directory under `$1` that actually holds the binary, or nothing.
#
# Checked rather than computed. npm puts executables in `$prefix/bin` on unix
# and in `$prefix` itself on Windows, and the shipped `namzu` is `namzu`,
# `namzu.cmd` or `namzu.ps1` depending on the platform — so a single hard-coded
# path is wrong somewhere. It was: the "not on PATH" message below named
# `$NAMZU_PREFIX/bin` unconditionally, which is correct only on the fallback
# branch, so a successful GLOBAL install that was not on PATH sent the operator
# to an empty directory. That is the one place this script stopped verifying and
# started guessing, and it fired exactly when someone needed it to be right.
bin_dir_under() {
	for candidate in "$1/bin" "$1"; do
		for exe in namzu namzu.cmd namzu.ps1; do
			if [ -e "$candidate/$exe" ]; then
				printf '%s' "$candidate"
				return 0
			fi
		done
	done
	return 1
}

# Major version of `node -v` output (`v20.11.1` -> `20`).
node_major() {
	"$1" -v 2>/dev/null | sed 's/^v//; s/\..*$//'
}

# Put `$1` on PATH for new terminals, in the profile of the user's login shell.
#
# One marked block, written once: rerunning this script finds the marker and
# leaves the file alone. Says which file it changed. Never touches a profile it
# has no reason to (an unknown shell gets ~/.profile, which login shells read).
NAMZU_MARK_BEGIN='# >>> namzu >>>'
NAMZU_MARK_END='# <<< namzu <<<'

append_block() {
	# $1 file, $2 directory, $3 style (posix|fish)
	if [ -f "$1" ] && grep -F "$NAMZU_MARK_BEGIN" "$1" >/dev/null 2>&1; then
		say "namzu: ${1} already puts it on PATH."
		return 0
	fi
	mkdir -p "$(dirname "$1")" 2>/dev/null || return 1
	{
		printf '\n%s\n' "$NAMZU_MARK_BEGIN"
		if [ "$3" = fish ]; then
			printf 'set -gx PATH "%s" $PATH\n' "$2"
		else
			printf 'export PATH="%s:$PATH"\n' "$2"
		fi
		printf '%s\n' "$NAMZU_MARK_END"
	} >>"$1" 2>/dev/null || return 1
	say "namzu: added ${2} to PATH in ${1}."
}

add_to_profile() {
	case "${SHELL:-}" in
	*/fish)
		append_block "$HOME/.config/fish/conf.d/namzu.fish" "$1" fish || say "namzu: could not write the fish profile."
		;;
	*/zsh)
		append_block "${ZDOTDIR:-$HOME}/.zshrc" "$1" posix || say "namzu: could not write ${ZDOTDIR:-$HOME}/.zshrc."
		;;
	*/bash)
		append_block "$HOME/.bashrc" "$1" posix || say "namzu: could not write $HOME/.bashrc."
		if [ -f "$HOME/.bash_profile" ] || [ "$(uname -s 2>/dev/null)" = Darwin ]; then
			append_block "$HOME/.bash_profile" "$1" posix || say "namzu: could not write $HOME/.bash_profile."
		fi
		;;
	*)
		append_block "$HOME/.profile" "$1" posix || say "namzu: could not write $HOME/.profile."
		;;
	esac
}

# ---------------------------------------------------------------- node

have node || die "no Node runtime on PATH.
  namzu runs on Node ${NAMZU_MIN_NODE}.${NAMZU_MIN_NODE_MINOR} or newer. Get it from https://nodejs.org (the LTS
  installer), or with nvm:
    nvm install 22
  Then run this again."

NODE_MAJOR="$(node_major node)"
case "$NODE_MAJOR" in
'' | *[!0-9]*)
	die "could not read a version from 'node -v'.
  Got: $(node -v 2>&1 || echo '<no output>')"
	;;
esac

NODE_MINOR="$(node -v | sed 's/^v[0-9]*\.//; s/\..*$//')"
if [ "$NODE_MAJOR" -lt "$NAMZU_MIN_NODE" ] || { [ "$NODE_MAJOR" -eq "$NAMZU_MIN_NODE" ] && [ "$NODE_MINOR" -lt "$NAMZU_MIN_NODE_MINOR" ]; }; then
	die "Node $(node -v) is too old.
  namzu needs Node ${NAMZU_MIN_NODE}.${NAMZU_MIN_NODE_MINOR} or newer. Get a current one from https://nodejs.org
  (the LTS installer), or with nvm:
    nvm install 22
  Then run this again."
fi

have npm || die "found Node but no npm on PATH.
  npm ships with Node; a PATH that has one and not the other is usually a
  partial install. Reinstall Node, then run this again."

say "namzu: Node $(node -v), installing ${NAMZU_PKG}@${NAMZU_VERSION}"

# ---------------------------------------------------------------- install

# `--global` first. It is what most machines want and what puts `namzu` on PATH
# without touching the caller's shell profile.
if NAMZU_NPM_OUTPUT="$(npm install --global --no-fund --no-audit "${NAMZU_PKG}@${NAMZU_VERSION}" 2>&1)"; then
	INSTALL_MODE=global
else
	# npm's raw output for this attempt (an EACCES stack trace, an update
	# banner) is held back: when the user-owned fallback succeeds it is noise,
	# and it is printed only if that fallback fails too.
	NAMZU_GLOBAL_OUTPUT="$NAMZU_NPM_OUTPUT"
	# The common cause is an unwritable global prefix. Retry into a user-owned
	# one rather than re-running under sudo: a curl-to-shell script that
	# escalates privilege on failure is a script nobody should pipe into sh.
	say "namzu: the global npm folder is not writable, installing into ${NAMZU_PREFIX} instead."
	# The default prefix is the Namzu home, which keeps conversations: it is
	# made owner-only when this creates it. An existing folder keeps its mode.
	if [ "$NAMZU_PREFIX" = "$HOME/.namzu" ] && [ ! -e "$NAMZU_PREFIX" ]; then
		mkdir -m 700 "$NAMZU_PREFIX" 2>/dev/null || :
	fi
	mkdir -p "$NAMZU_PREFIX"
	if NAMZU_NPM_OUTPUT="$(npm install --global --prefix "$NAMZU_PREFIX" --no-fund --no-audit \
		"${NAMZU_PKG}@${NAMZU_VERSION}" 2>&1)"; then
		INSTALL_MODE=prefix
		# Same reasoning as the failure path: locate it, do not compute it.
		# Falling back to `$NAMZU_PREFIX/bin` keeps the old behaviour when the
		# probe finds nothing, so the verification below still gets a chance to
		# report honestly instead of this line silently exporting nothing.
		PATH="$(bin_dir_under "$NAMZU_PREFIX" || printf '%s' "$NAMZU_PREFIX/bin"):$PATH"
		export PATH
	else
		[ -z "$NAMZU_GLOBAL_OUTPUT" ] || printf '%s\n' "$NAMZU_GLOBAL_OUTPUT" >&2
		[ -z "$NAMZU_NPM_OUTPUT" ] || printf '%s\n' "$NAMZU_NPM_OUTPUT" >&2
		die "install failed both globally and into ${NAMZU_PREFIX}.
  Re-run the install by hand to see why:
    npm install --global ${NAMZU_PKG}@${NAMZU_VERSION}"
	fi
fi

# ---------------------------------------------------------------- verify

# The binary has to answer. Exiting 0 from the package manager says the files
# landed, not that `namzu` resolves or runs.
if ! have namzu; then
	# Where it went depends on which branch ran, and the global branch's prefix
	# is npm's to report rather than ours to assume.
	if [ "$INSTALL_MODE" = prefix ]; then
		NAMZU_ROOT="$NAMZU_PREFIX"
	else
		NAMZU_ROOT="$(npm prefix --global 2>/dev/null || true)"
	fi

	NAMZU_BIN=''
	[ -n "$NAMZU_ROOT" ] && NAMZU_BIN="$(bin_dir_under "$NAMZU_ROOT" || true)"

	if [ -n "$NAMZU_BIN" ]; then
		die "installed, but 'namzu' is not on PATH.
  The binary is in ${NAMZU_BIN}. Add it to your PATH:
    export PATH=\"${NAMZU_BIN}:\$PATH\""
	fi

	# Nothing found. Say that, rather than naming a directory to cover the gap —
	# sending someone to a path that does not hold the binary is the failure this
	# branch exists to avoid, and doing it while sounding certain is worse than
	# admitting the install landed somewhere this script cannot see.
	die "installed, but 'namzu' is not on PATH and the binary could not be located.
  npm reported its global prefix as: ${NAMZU_ROOT:-<npm did not answer>}
  Find it and add its directory to your PATH:
    npm ls --global --parseable ${NAMZU_PKG}"
fi

# stderr is kept, not discarded: when the check fails it is the only reason.
NAMZU_ERRFILE="$(mktemp 2>/dev/null)" || NAMZU_ERRFILE=/dev/null
if ! NAMZU_INSTALLED="$(namzu --version 2>"$NAMZU_ERRFILE")" || [ -z "$NAMZU_INSTALLED" ]; then
	NAMZU_REASON="$(cat "$NAMZU_ERRFILE" 2>/dev/null || true)"
	[ "$NAMZU_ERRFILE" = /dev/null ] || rm -f "$NAMZU_ERRFILE"
	die "'namzu' is on PATH but did not answer --version.
${NAMZU_REASON:+  It said:
$NAMZU_REASON
}  Run 'namzu doctor' to see what it says about itself."
fi
[ "$NAMZU_ERRFILE" = /dev/null ] || rm -f "$NAMZU_ERRFILE"

say "namzu ${NAMZU_INSTALLED} installed."

if [ "$INSTALL_MODE" = prefix ]; then
	# The directory that was actually put on PATH above, so the line written to
	# the profile is the line this run proved works.
	NAMZU_BIN="$(bin_dir_under "$NAMZU_PREFIX" || printf '%s' "$NAMZU_PREFIX/bin")"
	say ""
	say "It went to ${NAMZU_PREFIX}, which is not on your PATH by default."
	if [ "${NAMZU_NO_MODIFY_PATH:-}" = 1 ]; then
		say "NAMZU_NO_MODIFY_PATH=1 is set, so no shell profile was changed."
		say "Add this to your shell profile:"
	else
		add_to_profile "$NAMZU_BIN"
		say "New terminals will find 'namzu'. For this terminal, run:"
	fi
	say ""
	say "    export PATH=\"${NAMZU_BIN}:\$PATH\""
fi

say ""
say "Next: run 'namzu doctor' to check credentials and sandboxing,"
say "or just 'namzu' to open the terminal agent."

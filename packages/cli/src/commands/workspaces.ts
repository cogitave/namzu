import { spawn } from 'node:child_process'
import { openCliAccounts, storedAccountSignedIn } from '../integrations/accounts/open.js'
import { type HostPtyModule, buildPtyEnv, loadHostPty } from '../terminal/pty.js'
import { backgroundFromColorFgBg } from '../tui/theme-detect.js'
import { type ThemeSetting, resolveTheme } from '../tui/theme-palettes.js'
import { applyPalette } from '../tui/theme.js'
import { CLI_VERSION } from '../version.js'
import { WorkspacesHost } from '../workspaces/host.js'
import type { ConversationQuery, HostAccount, SessionRequest } from '../workspaces/host.js'
import { type MouseMode, resolveMouseMode } from '../workspaces/mouse.js'
import { colorLevel } from '../workspaces/palette.js'
import { createPeerSource } from '../workspaces/peers.js'
import type { PeerSource } from '../workspaces/peers.js'
import { DEFAULT_PREFIX, parsePrefix } from '../workspaces/prefix.js'
import type { SessionSpec } from '../workspaces/session.js'
import {
	type WorkspacesStore,
	fileStore,
	legacySpacesFilePath,
	workspacesFilePath,
} from '../workspaces/store.js'
import type { CommandDef } from './types.js'

export const AGENTS_HELP = `Usage: namzu agents [options]

The agents screen: every workspace (project folder) with its sessions, and under each
session the agents, teammates, workflows and background shell tasks it is running. A row
shows what it is doing, whether it needs you, and how long ago it changed. "namzu
workspaces" opens the same screen. The options after "agents" go to the first session,
so "namzu agents --model <name>" starts it on that model.

Keys:
  up / down         move over workspaces, sessions and agents
  enter             open the session full screen (on a workspace: fold it)
  right             open the session
  left              on an agent, go to its parent; in a session's empty message box,
                    come back to this screen
  ctrl+e            fold or unfold the agents under a session
  type              filter the rows live; enter starts a new session in the focused
                    workspace with what you typed as its first message
  esc               return to the session you came from (twice to clear typed text)
  ?                 the shortcuts grid
  ctrl+c, twice     exit and end every session
  ctrl+b p          the tiled panes; ctrl+b a comes back (see "namzu workspaces --help")

Sessions run in this terminal, so they end when you exit.
Set tui.workspacesScreen to "sidebar" to keep the earlier sidebar screen for now; it is on
its way out.
`

export const WORKSPACES_HELP = `Usage: namzu workspaces [options]

(preview) "namzu workspaces" opens the agents screen (see "namzu agents --help"); ctrl+b p
there shows the tiled panes described below, and ctrl+b a comes back. With
tui.workspacesScreen set to "sidebar" it opens the panes directly. Run Namzu sessions side
by side. The sidebar lists your workspaces (project
folders) on top, each with one dot for the most urgent thing in it, and the sessions
of the selected workspace below. Beside it the workspace shows a tab bar and, under it, the
tab's panes: each pane is a full Namzu in its own terminal, so one that stops does not
affect the others. The options after "workspaces" go to the first session, so
"namzu workspaces --model <name>" starts it on that model.

Dots: red needs approval, blue finished and not seen yet, yellow working, green idle.

Keys (press ctrl+b first; change it with tui.workspacesPrefix in your config):
  ctrl+b            send a literal ctrl+b to the session (press it twice)
  v / -             split the pane side by side / top over bottom
  h j k l           focus the pane left, below, above, right
  H J K L           swap the pane with its neighbour in that direction
  tab / shift+tab   next / previous pane
  x                 close the pane (the last pane closes the tab)
  z                 zoom the pane, or bring the layout back
  r                 resize mode: h/l width, j/k height, esc done
  c / T / X         new tab / rename tab / close tab
  n / p, 1-9        next / previous tab, tab by number
  N / W / D         new workspace from a folder / rename workspace / close workspace
  P                 rename the pane
  w                 sidebar: up/down to pick a session, right to open it full screen,
                    enter to type in it, esc to leave
  b                 hide or show the sidebar
  q                 quit

In a session, press the left arrow on an empty message box to come back to the
sidebar (from full screen it returns to this screen; from a pane it moves the keys to
the sidebar). The same arrow in a plain "namzu" opens this screen with the
conversation as one of the panes.

Your workspaces, tabs and panes are remembered. Start "namzu workspaces" again and they come
back listed; each session starts, and resumes its conversation, when you first open its
tab. A conversation that is open in another terminal is not opened a second time.
Closing a pane removes it from the layout but keeps the conversation: "namzu resume"
reaches it.

The mouse works too: click a pane to focus it, a tab to open it, "+" to add a tab, a
workspace or a session in the sidebar; drag a border between panes to resize them; scroll
the sidebar, or the history of the pane under the pointer.
`

export interface WorkspacesDeps {
	readonly stdin: NodeJS.ReadStream
	readonly stdout: NodeJS.WriteStream
	readonly stderr: { write(text: string): unknown }
	readonly env: NodeJS.ProcessEnv
	readonly cwd: string
	readonly entry: string
	readonly loadPty: () => Promise<HostPtyModule>
	/** Where the layout is remembered; the file under the Namzu home by default. */
	readonly store?: WorkspacesStore
	/** The accounts a new session can start on. */
	readonly accounts?: () => readonly HostAccount[]
	/** Whether a conversation is open in another terminal; the real check reads live records and the writer lease. */
	readonly inUseElsewhere?: (query: ConversationQuery) => Promise<boolean>
	/** Runs one plain session on this terminal and resolves with its exit code. */
	readonly runPlain: (file: string, args: string[]) => Promise<number>
}

export function realDeps(): WorkspacesDeps {
	return {
		stdin: process.stdin,
		stdout: process.stdout,
		stderr: process.stderr,
		env: process.env,
		cwd: process.cwd(),
		entry: process.argv[1] as string,
		loadPty: () => loadHostPty(),
		runPlain: (file, args) =>
			new Promise((resolve) => {
				const child = spawn(file, args, { stdio: 'inherit' })
				child.on('error', () => resolve(1))
				child.on('exit', (code) => resolve(code ?? 1))
			}),
	}
}

/** The accounts a session can start on: those added with /auth, signed in, other than the usual sign-in. */
export function storedAccounts(): readonly HostAccount[] {
	try {
		const { registry } = openCliAccounts({ defaultProviders: [] })
		return registry
			.list()
			.filter((account) => storedAccountSignedIn(account))
			.map((account) => ({
				id: account.id,
				label: account.label,
				provider: account.provider,
				...(account.source.kind === 'codex-home' ? { codexHome: account.source.dir } : {}),
			}))
	} catch {
		return []
	}
}

/**
 * What to run for one session. A restored session reopens its conversation on the
 * account it last ran on (the conversation's own record can be a switch behind); a
 * new one names the account it was started on. A
 * session on a Codex account gets that account's home in its environment, so the
 * tools it runs sign in as that account too.
 */
export function sessionSpec(
	request: SessionRequest,
	deps: Pick<WorkspacesDeps, 'env' | 'entry'>,
	accounts: readonly HostAccount[],
	args: readonly string[],
): SessionSpec {
	const byId = request.account ? accounts.find((a) => a.id === request.account) : undefined
	const byLabel = request.accountLabel
		? accounts.filter((a) => a.label === request.accountLabel && a.codexHome)
		: []
	const home = (byId ?? (byLabel.length === 1 ? byLabel[0] : undefined))?.codexHome
	const argv = request.resume
		? [deps.entry, '--resume', request.resume, ...(byId ? ['--account', byId.id] : [])]
		: request.first
			? [...args]
			: [
					deps.entry,
					...(byId ? ['--account', byId.id] : []),
					// What was typed in the agents screen's box is the new session's first message; `--` keeps a message that starts with a dash from being read as an option.
					...(request.prompt ? ['--', request.prompt] : []),
				]
	return {
		file: process.execPath,
		args: argv,
		cwd: request.cwd,
		env: buildPtyEnv(deps.env, {
			NAMZU_WORKSPACE_SLOT: request.slot,
			// A session reads this to know its terminal belongs to this host: its own ← then asks the host to leave it.
			NAMZU_WORKSPACE_HOST_PID: String(process.pid),
			...(home ? { CODEX_HOME: home } : {}),
			// A session started on an account runs on that account's provider and model. A
			// provider or model chosen for the host through the environment would contradict it.
			...(byId ? { NAMZU_PROVIDER: null, NAMZU_MODEL: null } : {}),
		}),
	}
}

/** True when a live terminal reports this conversation, or its writer lease is held. */
export async function conversationInUse(
	query: ConversationQuery,
	peers: PeerSource | undefined,
	env: NodeJS.ProcessEnv,
): Promise<boolean> {
	try {
		for (const record of peers?.records() ?? []) {
			if (record.conversationId !== query.conversationId) continue
			try {
				process.kill(record.pid, 0)
				return true
			} catch {
				// That terminal is gone.
			}
		}
	} catch {
		// Records unreadable: fall through to the lease.
	}
	try {
		const { openSessionScope } = await import('../integrations/sessions/store.js')
		const { readSessionLease, isLeaseLive, asSessionId } = await import('@namzu/sdk')
		const scope = await openSessionScope(query.cwd, { env, readOnly: true })
		const lease = await readSessionLease(
			scope.paths.sessionDir({ sessionId: asSessionId(query.conversationId) }),
		)
		return isLeaseLive(lease, Date.now())
	} catch {
		return false
	}
}

export async function runWorkspaces(
	rawArgs: readonly string[],
	prefixSetting: string | undefined,
	deps: WorkspacesDeps,
	pointer: {
		readonly mouse?: MouseMode
		readonly copyOnSelect?: boolean
		/** The `tui.theme` setting; the chrome is drawn in the colours of that theme. */
		readonly theme?: ThemeSetting
		/** The `tui.workspacesScreen` setting: `sidebar` keeps the earlier screen. */
		readonly screen?: 'agents' | 'sidebar'
	} = {},
): Promise<number> {
	if (!deps.stdin.isTTY || !deps.stdout.isTTY) {
		deps.stderr.write('namzu workspaces needs an interactive terminal.\n')
		return 1
	}
	const args = [deps.entry, ...rawArgs]
	let binding: HostPtyModule
	try {
		binding = await deps.loadPty()
	} catch (error) {
		const reason = (error instanceof Error ? error.message : String(error)).split('\n')[0]
		deps.stderr.write(
			`Workspaces needs a terminal component that is not available here (${reason}). Starting a single session instead. Run "namzu doctor" to see how to get it.\n`,
		)
		return deps.runPlain(process.execPath, args)
	}
	// The host runs without the conversation screen, so nothing else has chosen the theme yet.
	applyPalette(resolveTheme(pointer.theme ?? 'dark', backgroundFromColorFgBg(deps.env.COLORFGBG)))
	const prefix =
		(prefixSetting !== undefined ? parsePrefix(prefixSetting) : undefined) ?? DEFAULT_PREFIX
	const peers = createPeerSource(deps.env)
	const store =
		deps.store ??
		fileStore(
			workspacesFilePath(deps.env),
			(message) => deps.stderr.write(`${message}\n`),
			legacySpacesFilePath(deps.env),
		)
	const restored = store.load()
	const accounts = deps.accounts ?? storedAccounts
	const host = new WorkspacesHost({
		input: deps.stdin,
		output: deps.stdout,
		binding,
		spec: (request) => sessionSpec(request, deps, accounts(), args),
		accounts,
		store,
		...(restored ? { restored } : {}),
		freshFirst: rawArgs.length > 0,
		inUseElsewhere: deps.inUseElsewhere ?? ((query) => conversationInUse(query, peers, deps.env)),
		folder: { cwd: deps.cwd, name: deps.cwd.split(/[\\/]/u).filter(Boolean).pop() ?? 'session' },
		prefix,
		colors: colorLevel(deps.env),
		mouse: resolveMouseMode(deps.env, pointer.mouse),
		...(pointer.copyOnSelect !== undefined ? { copyOnSelect: pointer.copyOnSelect } : {}),
		...(peers ? { peers } : {}),
		agentsScreen: pointer.screen !== 'sidebar',
		version: CLI_VERSION,
	})
	const stop = (): void => host.quit()
	process.on('SIGTERM', stop)
	process.on('SIGHUP', stop)
	host.start()
	try {
		return await host.done
	} finally {
		process.off('SIGTERM', stop)
		process.off('SIGHUP', stop)
	}
}

const runFromConfig: CommandDef['handler'] = async ({ ctx, rawArgs }) =>
	runWorkspaces(
		rawArgs,
		ctx.config.tui?.workspacesPrefix ?? ctx.config.tui?.spacesPrefix,
		realDeps(),
		{
			...(ctx.config.tui?.theme !== undefined ? { theme: ctx.config.tui.theme } : {}),
			...(ctx.config.tui?.mouse !== undefined ? { mouse: ctx.config.tui.mouse } : {}),
			...(ctx.config.tui?.copyOnSelect !== undefined
				? { copyOnSelect: ctx.config.tui.copyOnSelect }
				: {}),
			...(ctx.config.tui?.workspacesScreen !== undefined
				? { screen: ctx.config.tui.workspacesScreen }
				: {}),
		},
	)

export const workspacesCommand: CommandDef = {
	name: 'workspaces',
	description: 'Run Namzu sessions side by side in one terminal (preview)',
	passThrough: true,
	help: WORKSPACES_HELP,
	handler: runFromConfig,
}

export const agentsCommand: CommandDef = {
	name: 'agents',
	description: 'Open the agents screen: workspaces, their sessions and each session’s agents',
	passThrough: true,
	help: AGENTS_HELP,
	handler: runFromConfig,
}

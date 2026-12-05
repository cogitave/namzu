import { type LazyCommandDef, lazyCommand } from './lazy.js'
import type { createWorktreeCommand } from './worktree.js'

/**
 * The commands `namzu` registers, as definitions that do not import their
 * handlers. The name, description and `passThrough` here are what
 * `namzu --help` prints; `commands/__tests__/manifest.test.ts` loads each real
 * definition and fails when one of these has drifted from it.
 */

export const acpCommand = lazyCommand(
	{
		name: 'acp',
		description: 'Speak the agent-client protocol over this process’s stdio',
		passThrough: true,
	},
	async () => (await import('./acp.js')).acpCommand,
)

export const computerCommand = lazyCommand(
	{
		name: 'computer',
		description: 'Check and set up the computer Pals run on (Windows)',
		passThrough: true,
	},
	async () => (await import('./computer.js')).computerCommand,
)

export const agentsCommand = lazyCommand(
	{
		name: 'agents',
		description: 'Open the agents screen: workspaces, their sessions and each session’s agents',
		passThrough: true,
	},
	async () => (await import('./workspaces.js')).agentsCommand,
)

export const workspacesCommand = lazyCommand(
	{
		name: 'workspaces',
		description: 'Run Namzu sessions side by side in one terminal (preview)',
		passThrough: true,
	},
	async () => (await import('./workspaces.js')).workspacesCommand,
)

export const archiveCommand = lazyCommand(
	{
		name: 'archive',
		description: 'List, archive or restore conversations in this project',
		passThrough: true,
	},
	async () => (await import('./archive.js')).archiveCommand,
)

export const costCommand = lazyCommand(
	{
		name: 'cost',
		description: 'Show spend across conversations by day and model, from the session logs',
		passThrough: true,
	},
	async () => (await import('./cost.js')).costCommand,
)

export const peersCommand = lazyCommand(
	{
		name: 'peers',
		description: 'List and message live terminals, and manage your Namzu network of machines',
		passThrough: true,
	},
	async () => (await import('./peers.js')).peersCommand,
)

export const watchCommand = lazyCommand(
	{
		name: 'watch',
		description: 'Follow a running or finished session from another terminal, read-only',
		passThrough: true,
	},
	async () => (await import('./watch.js')).watchCommand,
)

export const sendCommand = lazyCommand(
	{
		name: 'send',
		description: 'Say something to a running session from another terminal',
		passThrough: true,
	},
	async () => (await import('./send.js')).sendCommand,
)

export const debugCommand = lazyCommand(
	{
		name: 'debug',
		description:
			'Look at how Namzu itself behaves; `startup` shows what the last starts spent time on',
		passThrough: true,
	},
	async () => (await import('./debug.js')).debugCommand,
)

export const doctorCommand = lazyCommand(
	{
		name: 'doctor',
		description: 'Run health checks against the local Namzu environment',
		passThrough: true,
	},
	async () => (await import('./doctor.js')).doctorCommand,
)

export const execCommand = lazyCommand(
	{
		name: 'exec',
		description: 'Run a single prompt headlessly: print the reply, or stream events with --json',
		passThrough: true,
	},
	async () => (await import('./exec.js')).execCommand,
)

export const learnCommand = lazyCommand(
	{
		name: 'learn',
		description: 'Learn from what conversations kept, now; list or undo what was learned',
		passThrough: true,
	},
	async () => (await import('./learn.js')).learnCommand,
)

export const learningCommand = lazyCommand(
	{
		name: 'learning',
		description: 'Inspect learning experiments and the observations they start from',
		passThrough: true,
	},
	async () => (await import('./learn.js')).learningCommand,
)

export const authCommand = lazyCommand(
	{
		name: 'auth',
		description: 'Sign in or out of a provider, and see which credentials are stored',
		passThrough: true,
	},
	async () => (await import('./auth.js')).authCommand,
)

export const mcpCommand = lazyCommand(
	{ name: 'mcp', description: 'Manage user tool servers', passThrough: true },
	async () => (await import('./mcp.js')).mcpCommand,
)

export const drainCommand = lazyCommand(
	{
		name: 'drain',
		description: 'Continue a turn another process left behind (one pass, then exit)',
		passThrough: true,
	},
	async () => (await import('./drain.js')).drainCommand,
)

export const evalCommand = lazyCommand(
	{ name: 'eval', description: 'Run eval suites and set an exit code', passThrough: true },
	async () => (await import('./eval.js')).evalCommand,
)

export const historyCommand = lazyCommand(
	{
		name: 'history',
		description: "Print a session's persisted messages as JSON (for host UIs)",
		passThrough: true,
	},
	async () => (await import('./host-queries.js')).historyCommand,
)

export const pluginCommand = lazyCommand(
	{
		name: 'plugin',
		description:
			'Check a plugin folder, install plugins from folders and files, and list, inspect, update and remove them',
		passThrough: true,
	},
	async () => (await import('./plugin.js')).pluginCommand,
)

export const extensionCommand = lazyCommand(
	{
		name: 'extension',
		description: 'Add, read and control extensions: signed programs that list what they ask for',
		passThrough: true,
	},
	async () => (await import('./extension.js')).extensionCommand,
)

export const hooksCommand = lazyCommand(
	{
		name: 'hooks',
		description: 'Say what runs by itself in a folder: hooks, where from, and whether they are on',
		passThrough: true,
	},
	async () => (await import('./hooks.js')).hooksCommand,
)

export const configCommand = lazyCommand(
	{
		name: 'config',
		description: 'List, read and change the settings Desktop shows, in your user config file',
		passThrough: true,
	},
	async () => (await import('./config.js')).configCommand,
)

export const skillsCommand = lazyCommand(
	{
		name: 'skills',
		description: 'List skills available to a working directory',
		passThrough: true,
	},
	async () => (await import('./skills.js')).skillsCommand,
)

export const providersCommand = lazyCommand(
	{
		name: 'providers',
		description: 'List providers and their models',
		passThrough: true,
	},
	async () => (await import('./providers.js')).providersCommand,
)

export const updateCommand = lazyCommand(
	{
		name: 'update',
		description: 'Update the active global Namzu installation',
		passThrough: true,
	},
	async () => (await import('./update.js')).updateCommand,
)

export const serveCommand = lazyCommand(
	{
		name: 'serve',
		description: 'Print a note on why Namzu needs no server and how sessions run',
	},
	async () => (await import('./serve.js')).serveCommand,
)

export const indexCommand = lazyCommand(
	{
		name: 'index',
		description: 'Inspect or control the semantic code index',
		passThrough: true,
	},
	async () => (await import('./index-project.js')).indexCommand,
)

export const stateCommand = lazyCommand(
	{
		name: 'state',
		description: 'Inspect local Namzu state, or move what an earlier Namzu left in a project',
		passThrough: true,
	},
	async () => (await import('./state.js')).stateCommand,
)

export const scheduleCommand = lazyCommand(
	{
		name: 'schedule',
		description: 'Scheduled jobs that run while namzu is closed, and the service that runs them',
		passThrough: true,
	},
	async () => (await import('./schedule.js')).scheduleCommand,
)

export const browserCommand = lazyCommand(
	{
		name: 'browser',
		description: 'Browser profiles for the browser tools: sign in, list, status, install, remove',
		passThrough: true,
	},
	async () => (await import('./browser.js')).browserCommand,
)

export const githubCommand = lazyCommand(
	{
		name: 'github',
		description:
			'Run Namzu from GitHub Actions: install workflows that answer mentions and review pull requests',
		passThrough: true,
	},
	async () => (await import('./github.js')).githubCommand,
)

/** `pal` is built per launch, from the command that resumes a conversation. */
export function createLazyPalCommand(
	resumeCommand?: readonly [string, ...string[]],
): LazyCommandDef {
	return lazyCommand(
		{
			name: 'pal',
			description: 'Create and operate persistent Pals with their own local virtual computers',
			passThrough: true,
		},
		async () => (await import('./pal.js')).createPalCommand(resumeCommand),
	)
}

/** `worktree` is built per launch, from the function that opens a conversation in a worktree. */
export function createLazyWorktreeCommand(
	open: Parameters<typeof createWorktreeCommand>[0],
): LazyCommandDef {
	return lazyCommand(
		{
			name: 'worktree',
			description: 'Create, fork, list and resume managed Git worktrees',
			passThrough: true,
		},
		async () => (await import('./worktree.js')).createWorktreeCommand(open),
	)
}

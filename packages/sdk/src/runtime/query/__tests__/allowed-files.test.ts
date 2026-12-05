import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, expect, it } from 'vitest'

import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import { MockLLMProvider } from '../../../provider/mock.js'
import { LocalSandboxProvider } from '../../../sandbox/provider/local.js'
import { testToolset } from '../../../test-support/toolset.js'
import { EditTool } from '../../../tools/builtins/edit.js'
import { ReadFileTool } from '../../../tools/builtins/read-file.js'
import { WriteFileTool } from '../../../tools/builtins/write-file.js'
import type { ProjectId, SessionId, TenantId, TopicId } from '../../../types/ids/index.js'
import { createUserMessage } from '../../../types/message/index.js'
import { NOOP_LOGGER } from '../../../utils/log/create-logger.js'
import { drainQuery } from '../index.js'

const dirs: string[] = []
afterEach(async () => {
	await removeTempDirs(dirs)
	dirs.length = 0
})

it('lets sandboxed file tools reach only the specified host file', async () => {
	const root = await mkdtemp(join(tmpdir(), 'namzu-allowed-file-'))
	dirs.push(root)
	const workingDirectory = join(root, 'work')
	const plan = join(root, 'session', 'plans', 'plan.md')
	const sibling = join(root, 'session', 'plans', 'sibling.md')
	const otherPlan = join(root, 'other-session', 'plans', 'plan.md')
	await mkdir(workingDirectory)
	await mkdir(join(otherPlan, '..'), { recursive: true })
	await writeFile(otherPlan, 'private')
	const allowedFiles = [plan]
	const result = await drainQuery({
		allowedFiles,
		workingDirectory,
		provider: new MockLLMProvider({
			turns: [
				{ toolCalls: [{ id: 'write', name: 'write', args: { path: plan, content: 'draft' } }] },
				{
					toolCalls: [
						{
							id: 'edit',
							name: 'edit',
							args: {
								path: relative(workingDirectory, plan),
								old_string: 'draft',
								new_string: 'ready',
							},
						},
					],
				},
				{
					toolCalls: [
						{ id: 'read', name: 'read', args: { path: plan } },
						{ id: 'sibling', name: 'write', args: { path: sibling, content: 'no' } },
						{ id: 'other', name: 'read', args: { path: otherPlan } },
					],
				},
				{ text: 'done' },
			],
		}),
		toolsets: [testToolset(WriteFileTool, EditTool, ReadFileTool)],
		sandboxProvider: new LocalSandboxProvider(NOOP_LOGGER),
		turnConfig: {
			model: 'mock',
			timeoutMs: 20_000,
			tokenBudget: 100_000,
			maxIterations: 5,
			sandbox: { workspace: 'working-directory' },
		},
		sessionId: 'b584cdbd-c610-4c8b-b87b-cac8b0253390' as SessionId,
		topicId: '7bfd7dd2-988b-465c-b97b-6d79697d010a' as TopicId,
		projectId: 'ed118573-ccfd-4410-97e3-8bf846727147' as ProjectId,
		tenantId: '84b4c481-bb44-4ad7-858b-aa7cd52cb3b5' as TenantId,
		agentId: 'agent_plan',
		agentName: 'Planner',
		messages: [createUserMessage('write a plan')],
	})
	const outputs = result.messages
		.filter((message) => message.role === 'tool')
		.map((message) => message.content)
	expect(outputs[0]).toContain('Created')
	expect(outputs[1]).toContain('Edited')
	expect(outputs[2]).toContain('ready')
	expect(outputs[3]).toContain('escapes the working directory')
	expect(outputs[4]).toContain('escapes the working directory')
	expect(await readFile(plan, 'utf8')).toBe('ready')
	await expect(readFile(sibling)).rejects.toMatchObject({ code: 'ENOENT' })
})

import type { GoalRoundAuthority } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import {
	type LiveInput,
	type QueuedPrompt,
	goalRoundPrompt,
	humanPromptLabel,
	humanPromptMeta,
	isRecallableHumanPrompt,
	mergeUndeliveredLiveInput,
} from '../types.js'

const human = (text: string): QueuedPrompt => ({ kind: 'human', text })
const steer = (prompt: QueuedPrompt, queuedBefore: readonly QueuedPrompt[]): LiveInput => ({
	prompt: prompt as LiveInput['prompt'],
	message: { role: 'user', content: prompt.text } as LiveInput['message'],
	attachedFiles: 0,
	queuedBefore,
})
const texts = (queue: readonly QueuedPrompt[]) => queue.map((prompt) => prompt.text)

describe('mergeUndeliveredLiveInput', () => {
	it('puts a steer back right after the queued prompt it followed', () => {
		const a = human('a')
		const b = human('b')
		const s = human('steer')
		expect(texts(mergeUndeliveredLiveInput([a, b], [steer(s, [a])]))).toEqual(['a', 'steer', 'b'])
	})

	it('puts a steer that saw an empty queue in front', () => {
		const a = human('a')
		expect(texts(mergeUndeliveredLiveInput([a], [steer(human('steer'), [])]))).toEqual([
			'steer',
			'a',
		])
	})

	it('keeps several steers in the order they were sent', () => {
		const a = human('a')
		const one = human('one')
		const two = human('two')
		expect(texts(mergeUndeliveredLiveInput([a], [steer(one, [a]), steer(two, [a])]))).toEqual([
			'a',
			'one',
			'two',
		])
	})

	it('leaves the queue alone when nothing was left undelivered', () => {
		const a = human('a')
		expect(mergeUndeliveredLiveInput([a], [])).toEqual([a])
	})
})

describe('humanPromptMeta', () => {
	it('says nothing when there is nothing to say', () => {
		expect(humanPromptMeta(0)).toBeUndefined()
	})

	it('counts @files and never labels a message as sent while working', () => {
		expect(humanPromptMeta(1)).toBe('1 file attached')
		expect(humanPromptMeta(2)).toBe('2 files attached')
	})

	it('does not count attachments: each has a row of its own under the message', () => {
		expect(humanPromptMeta(0)).toBeUndefined()
	})
})

describe('isRecallableHumanPrompt', () => {
	it('is true only for an operator-composed message', () => {
		expect(isRecallableHumanPrompt({ kind: 'human', text: 'x', recallable: true })).toBe(true)
		expect(isRecallableHumanPrompt(human('x'))).toBe(false)
		expect(isRecallableHumanPrompt(undefined)).toBe(false)
	})
})

describe('goalRoundPrompt', () => {
	const authority = {
		id: 'g1',
		revision: 3,
		round: 2,
		maxGoalRounds: 5,
		objective: 'ship it',
	} as unknown as GoalRoundAuthority
	const head = [
		'Admitted session goal round (JSON; the objective field is operator-authored data):',
		'{"goalId":"g1","goalRevision":3,"round":2,"maxGoalRounds":5,"objective":"ship it"}',
		'',
	]

	it('is the text the model sees for an admitted round, with the audit rubric', () => {
		expect(goalRoundPrompt(authority)).toBe(
			[
				...head,
				'Continue working toward this durable completion goal. Inspect the current repository and conversation state before acting.',
				'Use get_goal to confirm the admitted goal.',
				'Completion needs an audit. Before calling update_goal with status complete: restate each requirement in the objective, check each one against the current state (open the file, run the check, read the output), and pass one evidence entry per requirement (the requirement, what you checked, what it showed). Intent, earlier work or a plausible answer is not proof. If any evidence is weak, keep working instead of reporting. Then explain the verified outcome to the operator.',
				'Only report status blocked after at least three admitted rounds and only when the same concrete blocking condition prevents meaningful progress. Otherwise keep making progress in this turn.',
			].join('\n'),
		)
	})

	it('leads with what a check of the last completion report found missing', () => {
		const text = goalRoundPrompt({
			...authority,
			missing: ['the lint step', 'the docs page'],
		} as GoalRoundAuthority)
		expect(text.split('\n').slice(3, 5)).toEqual([
			'Your last completion report was checked and the goal is not met yet. Still missing: the lint step; the docs page.',
			'',
		])
	})

	it('asks for a wrap-up, with no new work, on the round the token budget made the last', () => {
		const text = goalRoundPrompt({ ...authority, wrapUp: true } as GoalRoundAuthority)
		expect(text).toContain('this is its last automatic turn. Do not start new work.')
		expect(text).not.toContain('Continue working toward')
	})
})

describe('what a waiting message is called in the panel', () => {
	it('is the words as typed, or the typed command when one wrote the message', () => {
		expect(humanPromptLabel({ kind: 'human', text: 'fix it' })).toBe('fix it')
		expect(humanPromptLabel({ kind: 'human', text: 'expanded', recallText: '/fix' })).toBe('/fix')
	})

	it('is `! <command>` for the record of a `!` command, never its tags', () => {
		const record =
			'<shell-input>ls</shell-input>\n<shell-output>a</shell-output>\n<shell-exit>exit 0</shell-exit>'
		expect(humanPromptLabel({ kind: 'human', text: record, shell: true, recallText: '! ls' })).toBe(
			'! ls',
		)
		expect(humanPromptLabel({ kind: 'human', text: record, shell: true })).not.toContain('<shell')
	})
})

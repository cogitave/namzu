import { Text, useAnimation, useIsScreenReaderEnabled, useStdout } from 'ink'
import { useEffect, useState } from 'react'

import { motionAllowed, useReducedMotion } from './motion.js'
import { theme } from './theme.js'

/** One letter per step: the highlight crosses a word in a little over a second. */
export const ARMED_SWEEP_STEP_MS = 125

/** One letter of an armed word, as the sweep draws it. */
export interface ArmedLetter {
	readonly char: string
	/** `head` is the moving letter, `edge` its neighbours, `rest` everything else. */
	readonly part: 'head' | 'edge' | 'rest'
}

/**
 * The letter the sweep is on after `elapsedMs`, or `undefined` once it has run
 * off the end of a word of `length` letters (and before there is a word).
 */
export function sweepHead(elapsedMs: number, length: number): number | undefined {
	if (length <= 0) return undefined
	const step = Math.floor(Math.max(0, elapsedMs) / ARMED_SWEEP_STEP_MS)
	return step < length ? step : undefined
}

/** The word cut into letters, each with its part in the sweep whose head is at `head`. */
export function armedLetters(text: string, head: number | undefined): ArmedLetter[] {
	return Array.from(text).map((char, index) => ({
		char,
		part:
			head === undefined
				? 'rest'
				: index === head
					? 'head'
					: Math.abs(index - head) === 1
						? 'edge'
						: 'rest',
	}))
}

/** Whether the terminal draws colour at all (`NO_COLOR`, `FORCE_COLOR=0`, a dumb terminal say no). */
export function coloursDrawn(env: NodeJS.ProcessEnv = process.env): boolean {
	return (env.NO_COLOR ?? '') === '' && env.FORCE_COLOR !== '0' && env.TERM !== 'dumb'
}

/**
 * A trigger word the operator has armed, as the composer draws it: in the
 * trigger colour (a lavender) with one sweep when it first appears, a bold
 * lighter letter moving across the word with its neighbours bold. Where
 * colour is refused there is nothing to sweep, so the word is bold and
 * underlined instead, and reduced motion or a screen reader settles it at
 * once: static lavender, no sweep. The word is cut from the draft by the
 * caller; this only decides how it looks.
 */
export function ArmedWord({ text }: { readonly text: string }) {
	const reduced = useReducedMotion()
	const screenReader = useIsScreenReaderEnabled()
	const { stdout } = useStdout()
	const colour = coloursDrawn()
	const motion = colour && !reduced && !screenReader && stdout.isTTY === true && motionAllowed()
	const [done, setDone] = useState(false)
	const sweeping = motion && !done
	const { time } = useAnimation({ isActive: sweeping, interval: ARMED_SWEEP_STEP_MS })
	const head = sweeping ? sweepHead(time, Array.from(text).length) : undefined
	useEffect(() => {
		if (sweeping && head === undefined && time > 0) setDone(true)
	}, [head, sweeping, time])

	if (!colour)
		return (
			<Text bold underline>
				{text}
			</Text>
		)
	if (head === undefined) return <Text color={theme.accent.trigger}>{text}</Text>
	return (
		<Text color={theme.accent.trigger}>
			{armedLetters(text, head).map((letter, index) =>
				letter.part === 'rest' ? (
					letter.char
				) : (
					<Text
						// biome-ignore lint/suspicious/noArrayIndexKey: one fixed cell per letter of the word.
						key={index}
						color={letter.part === 'head' ? theme.accent.triggerHead : theme.accent.trigger}
						bold
					>
						{letter.char}
					</Text>
				),
			)}
		</Text>
	)
}

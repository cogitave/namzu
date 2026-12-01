import { defineConfig } from 'vitest/config'
export default defineConfig({
	test: {
		include: ['src/**/*.test.ts'],
		maxWorkers: 4,
		// Keeps the kernel's default state root out of the user's home.
		globalSetup: ['../../tools/vitest-state-root.mjs'],
	},
})

import { defineConfig } from 'vitest/config'

// Files run one after another, so only one throwaway MongoDB container exists at a time.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], fileParallelism: false } })

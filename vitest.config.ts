import { workspaceBrowserLegacyPlugin } from './scripts/workspace-sidebar-upstream-022-rc3.mjs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [workspaceBrowserLegacyPlugin()],
  resolve: {
    alias: {
      '@deepseek-ai/dsh-client-ui-primitives': fileURLToPath(
        new URL('./tests/support/ui-primitives.tsx', import.meta.url),
      ),
    },
  },
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    // Real Git/Worktree suites compete for disk and process resources across
    // platforms. Serialize files so publish gates remain reliable on developer
    // machines as well as CI; keep all cases and their existing timeouts.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})

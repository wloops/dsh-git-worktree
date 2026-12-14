import { workspaceBrowserLegacyPlugin } from './scripts/workspace-sidebar-upstream-022-rc3.mjs'
import { defineConfig } from 'tsdown'

const CLIENT_PLUGIN_ID = 'dsh-git-worktree'

export default defineConfig({
  plugins: [workspaceBrowserLegacyPlugin()],
  name: 'dsh-git-worktree-client',
  entry: { client: 'src/client/console-remote/index.ts' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'neutral',
  inputOptions: { resolve: { mainFields: ['module', 'main'] } },
  target: 'es2022',
  clean: false,
  sourcemap: false,
  dts: false,
  outExtensions: () => ({ js: '.js' }),
  external: [
    'react',
    'react/jsx-runtime',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-primitives',
  ],
  noExternal: ['zod', 'lucide-react'],
  outputOptions: {
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(CLIENT_PLUGIN_ID)}, factory: (require) => {`,
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    footer: 'return module.exports; } });',
  },
})

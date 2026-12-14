import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  timeout: 30_000,
  // On CI, failures also appear as annotations on the GitHub run page.
  reporter: process.env['CI'] ? [['github'], ['list']] : 'list',
  retries: process.env['CI'] ? 1 : 0,
  projects: [
    { name: 'e2e', testIgnore: /latency\.spec\.ts/ },
    // Speed benchmarks need the machine to themselves: they start only after every e2e test is done.
    { name: 'bench', testMatch: /latency\.spec\.ts/, dependencies: ['e2e'] }
  ]
})

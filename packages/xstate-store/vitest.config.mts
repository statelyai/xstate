import { defineProject } from 'vitest/config';
import { include as includeVue } from './vitest.config.vue.mts';

export default defineProject({
  resolve: { conditions: ['module', 'development', 'browser'] },
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    exclude: [...includeVue],
    globals: true,
    server: { deps: { inline: ['@statelyai/inspect'] } },
    environment: 'happy-dom'
  }
});

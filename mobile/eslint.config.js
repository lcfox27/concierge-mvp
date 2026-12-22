// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*'],
  },
  {
    settings: {
      'import/resolver': {
        typescript: {
          project: './tsconfig.json',
          alwaysTryTypes: true,
        },
        node: true,
      },
    },
  },
  {
    files: ['src/app/_layout.tsx', 'src/components/animated-icon.tsx'],
    rules: {
      // TypeScript validates these platform-specific Expo exports; eslint-plugin-import misreads them.
      'import/namespace': 'off',
    },
  },
]);

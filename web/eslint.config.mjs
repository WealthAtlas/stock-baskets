// @ts-check
import eslint from '@eslint/js';
import prettier from 'eslint-plugin-prettier';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'dist-standalone/**', 'node_modules/**'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    settings: {
      react: { version: '18.3' },
    },
    plugins: {
      react,
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      prettier,
    },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      'react/no-unescaped-entities': 'off',
      'react-refresh/only-export-components': 'off',
      'react-hooks/set-state-in-effect': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-console': 'error',
      'no-alert': 'error',
      'no-debugger': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'prettier/prettier': 'error',
    },
  },
  // docs/ui.md, as far as a linter can see it
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/theme.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...['Literal[value=', 'TemplateElement[value.raw='].map(node => ({
          selector: `${node}/(^|\\s)(#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\\b|(rgb|hsl)a?\\()/i]`,
          message: 'Take the colour from the theme or ui.tsx: see docs/ui.md.',
        })),
        {
          selector:
            'Property[key.name="fontSize"] Literal[raw=/^[0-9.]+$/]:not([raw=/^(12|14|16|20|24|32|40)$/])',
          message: 'Take a size of the type scale: see docs/ui.md.',
        },
      ],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/api.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...['toFixed', 'toLocaleString'].map(property => ({
          property,
          message: 'Format with money, qty, share, pct or day from api.ts: see docs/ui.md.',
        })),
      ],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/api.ts', 'src/log.ts', 'src/local/net.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use usePoll, usePost or api from api.ts: see docs/ui.md.' },
      ],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/ui.tsx', 'src/pages/Logs.tsx'], // its rows open
    rules: {
      'no-restricted-imports': [
        'error',
        {
          name: '@mui/material',
          importNames: ['Table'],
          message: 'Use DataTable from ui.tsx: see docs/ui.md.',
        },
      ],
    },
  },
  // figures get prices, saved data and Claude's answers passed in: docs/architecture.md
  {
    files: ['src/business/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ regex: '^(?!\\./)', message: 'Figures use only this folder.' }] },
      ],
      'no-restricted-globals': ['error', 'fetch', 'indexedDB', 'localStorage', 'window'],
    },
  }
);

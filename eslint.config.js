// © 2026 JLD. Bảo lưu mọi quyền.
import js from '@eslint/js';
import ts from 'typescript-eslint';
export default ts.config(
  { ignores: ['**/dist/**', '**/public/**', 'scripts/**'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    rules: {
      'no-eval': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['packages/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            'react',
            'react*/**',
            'three',
            'three/**',
            '@mediapipe/**',
            '**/apps/**',
            '@jld/web',
            'node:*',
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'navigator',
        'fetch',
        'XMLHttpRequest',
        'WebSocket',
        'localStorage',
      ],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['@jld/*/*', '**/packages/**'] }] },
  },
);

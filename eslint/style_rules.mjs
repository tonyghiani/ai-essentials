/**
 * The style conventions a linter can check, as rule maps a project spreads into
 * its own flat config. A convention that agents (or people) keep missing moves
 * here from prose: a rule fails the build every time, a sentence in a rule file
 * is a request. Lessons recorded with `--route lint-rule` land in this file.
 *
 * Plugins are not imported here, so this file has no dependencies. The project
 * registers them under the names the keys use: `@typescript-eslint`, `unicorn`,
 * `import`, `jest`, and `@eslint-community/eslint-comments` for REACT_EFFECT_RULES.
 *
 *   import { STYLE_RULES, TYPE_AWARE_RULES, JEST_RULES, REACT_EFFECT_RULES, EFFECT_HOOK_FILES, EFFECT_HOOK_RULES } from './style_rules.mjs';
 *   export default [
 *     { files: ['**\/*.{ts,tsx}'], rules: { ...STYLE_RULES, ...TYPE_AWARE_RULES } },
 *     { files: ['**\/*.tsx', '**\/hooks/**\/*.ts'], rules: REACT_EFFECT_RULES },
 *     { files: EFFECT_HOOK_FILES, rules: EFFECT_HOOK_RULES },
 *     { files: ['**\/*.test.{ts,tsx}'], rules: JEST_RULES },
 *   ];
 *
 * Project conventions win: drop a rule here rather than fight a codebase that
 * does it the other way. eslint-recommendations.md explains each choice.
 */

/** Rules that need no type information. */
export const STYLE_RULES = {
  'no-restricted-syntax': [
    'error',
    { selector: 'TSEnumDeclaration', message: 'Use a string-literal union or an `as const` array.' },
    { selector: 'CatchClause > Identifier.param[name!="error"]', message: 'Name the caught value `error`.' },
    {
      selector: 'TSTypeReference[typeName.left.name="React"][typeName.right.name="FC"]',
      message: 'Type props on the parameter instead of React.FC.',
    },
  ],
  '@typescript-eslint/no-explicit-any': 'error',
  '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': true, 'ts-expect-error': 'allow-with-description' }],
  '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports', fixStyle: 'separate-type-imports' }],
  curly: ['error', 'all'],
  'unicorn/no-for-loop': 'error',
  'prefer-const': 'error',
  'import/no-default-export': 'error',
  // `cx` is the conventional classnames import name, not a chosen identifier.
  'id-length': ['error', { min: 3, exceptions: ['id', 'to', 'db', '_', 'cx'] }],
  // Omit in published component libraries whose convention is PascalCase files.
  'unicorn/filename-case': ['error', { case: 'snakeCase' }],
  'no-unused-vars': 'off',
  '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
};

/** Rules that need parserOptions.projectService (or project). */
export const TYPE_AWARE_RULES = {
  '@typescript-eslint/prefer-nullish-coalescing': ['error', { ignorePrimitives: { boolean: true } }],
  // Start at 'warn': existing repos carry dozens of unprefixed declarations.
  '@typescript-eslint/naming-convention': [
    'warn',
    { selector: 'interface', format: ['PascalCase'], prefix: ['I'] },
    { selector: 'typeAlias', format: ['PascalCase'], prefix: ['T'] },
    { selector: 'variable', types: ['boolean'], format: ['PascalCase'], prefix: ['is', 'has', 'can', 'should', 'blocks'] },
    // PascalCase is required here, not optional: components and factories are consts.
    { selector: 'variable', modifiers: ['const', 'global'], format: ['UPPER_CASE', 'camelCase', 'PascalCase'] },
  ],
};

/**
 * Where effects may live: named hooks that each synchronise one external system
 * (`use_window_size.ts`, `use_chat_subscription.ts`). A project with another
 * layout passes its own glob to the override that turns the ban off.
 */
export const EFFECT_HOOK_FILES = ['**/hooks/effects/**/*.{ts,tsx}'];

const EFFECT_MESSAGE =
  'Effects are banned outside hooks/effects/. Derive the value during render, run the logic in the event handler, ' +
  'or reset state with a key. If this synchronises an external system, put it in a named hook under hooks/effects/.';

/**
 * Opt-in: bans useEffect and useLayoutEffect in components and ordinary hooks,
 * so misused effects stop reaching review at all. Effects need nuance agents get
 * wrong, and an inline `eslint-disable` with a comment justifying it is the same
 * workaround in another form, so disabling the ban inline is an error too.
 *
 * Named imports are caught by a syntax selector, not `no-restricted-imports`,
 * which would also reject `import * as React`. A later config object replaces a
 * rule's whole option list, so this map carries STYLE_RULES' selectors along with
 * its own, and EFFECT_HOOK_RULES puts back the list without them.
 */
export const REACT_EFFECT_RULES = {
  'no-restricted-syntax': [
    ...STYLE_RULES['no-restricted-syntax'],
    {
      selector: 'ImportDeclaration[source.value="react"] > ImportSpecifier[imported.name=/^use(Layout)?Effect$/]',
      message: EFFECT_MESSAGE,
    },
  ],
  'no-restricted-properties': [
    'error',
    { object: 'React', property: 'useEffect', message: EFFECT_MESSAGE },
    { object: 'React', property: 'useLayoutEffect', message: EFFECT_MESSAGE },
  ],
  '@eslint-community/eslint-comments/no-restricted-disable': ['error', 'no-restricted-syntax', 'no-restricted-properties'],
};

/** For EFFECT_HOOK_FILES: lifts the effect ban and keeps the rest of STYLE_RULES. */
export const EFFECT_HOOK_RULES = {
  'no-restricted-syntax': STYLE_RULES['no-restricted-syntax'],
  'no-restricted-properties': 'off',
};

/** Rules for test files. */
export const JEST_RULES = {
  'jest/valid-title': ['error', { mustNotMatch: { it: ['^should\\b', 'Start with the behaviour, not "should".'] } }],
  'jest/no-restricted-matchers': [
    'error',
    {
      toMatchSnapshot: 'Assert concrete values or use expect.objectContaining.',
      toMatchInlineSnapshot: 'Assert concrete values or use expect.objectContaining.',
    },
  ],
};

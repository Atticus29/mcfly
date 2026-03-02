/**
 * Default keyword list used to identify articles likely to have code
 * in their supplementary material.
 *
 * Stored here in modular form so it can be swapped out or extended
 * without touching scanner logic (SPEC.md).
 */
export const DEFAULT_KEYWORDS: readonly string[] = [
  'code',
  'github',
  'software',
  'script',
  'repository',
  'zenodo',
  'figshare',
  'bitbucket',
  'gitlab',
  'source code',
  'open source',
  'python',
  'matlab',
  'r package',
  'jupyter',
]

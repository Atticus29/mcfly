/**
 * Default journal registry seeded with open-access PLOS journals.
 *
 * Journal entries are stored in modular form; add or swap entries here
 * without touching any other logic (SPEC.md).
 *
 * The `id` field matches the journal_key used by the PLOS search API.
 */
import { JournalRegistry } from '../lib/registry.js'
import type { Journal } from '../lib/types.js'

export const PLOS_JOURNALS: readonly Journal[] = [
  {
    id: 'PLoSCompBiol',
    displayName: 'PLOS Computational Biology',
    endpoints: [
      { name: 'search', url: 'https://api.plos.org/search' },
      { name: 'articles', url: 'https://journals.plos.org/ploscompbiol/article' },
    ],
  },
  {
    id: 'PLoSONE',
    displayName: 'PLOS ONE',
    endpoints: [
      { name: 'search', url: 'https://api.plos.org/search' },
      { name: 'articles', url: 'https://journals.plos.org/plosone/article' },
    ],
  },
  {
    id: 'PLoSBiology',
    displayName: 'PLOS Biology',
    endpoints: [
      { name: 'search', url: 'https://api.plos.org/search' },
      { name: 'articles', url: 'https://journals.plos.org/plosbiology/article' },
    ],
  },
]

/** Creates a JournalRegistry pre-loaded with the default PLOS journals. */
export function createDefaultRegistry(): JournalRegistry {
  return new JournalRegistry([...PLOS_JOURNALS])
}

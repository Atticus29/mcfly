/**
 * mcfly – real pipeline runner (Slice 1 + Slice 2)
 *
 * Wires together:
 *   JournalRegistry → KeywordScanner → identifyCandidates
 *   → downloadBundles → CodeFileIdentifier
 *
 * Usage:
 *   npm run pipeline
 *   npm run pipeline -- --max-bundles 2 --page 1
 */
import { identifyCandidates } from './lib/candidate-identification.js'
import { downloadBundles, DEFAULT_MAX_BUNDLES } from './lib/bundle-downloader.js'
import { CodeFileIdentifier } from './lib/code-file-identifier.js'
import { KeywordScanner } from './lib/keyword-scanner.js'
import { createDefaultRegistry } from './defaults/journals.js'
import { DEFAULT_KEYWORDS } from './defaults/keywords.js'
import { fetchPlosArticles, downloadPlosBundle, cleanupBundle } from './adapters/plos.js'

// ─── CLI arg parsing ──────────────────────────────────────────────────────────

function parseArgs(argv: string[]): { page: number; maxBundles: number; dryRun: boolean } {
  let page = 1
  let maxBundles = 3 // conservative default for a first real run
  let dryRun = false

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--page' && argv[i + 1]) page = parseInt(argv[++i], 10)
    if (argv[i] === '--max-bundles' && argv[i + 1]) maxBundles = parseInt(argv[++i], 10)
    if (argv[i] === '--dry-run') dryRun = true
  }

  if (!Number.isInteger(page) || page < 1) throw new Error('--page must be a positive integer')
  if (!Number.isInteger(maxBundles) || maxBundles < 1) throw new Error(`--max-bundles must be a positive integer (spec default is ${DEFAULT_MAX_BUNDLES})`)

  return { page, maxBundles, dryRun }
}

// ─── main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))

  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log(' mcfly pipeline — Slice 1 + Slice 2')
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log(`  page        : ${args.page}`)
  console.log(`  max-bundles : ${args.maxBundles}`)
  console.log(`  dry-run     : ${args.dryRun}`)
  console.log('')

  // ── Slice 1: identify candidate articles ────────────────────────────────────
  console.log('▶ SLICE 1: Identifying candidate articles…')
  const registry = createDefaultRegistry()
  const scanner = new KeywordScanner([...DEFAULT_KEYWORDS])

  console.log(`  Journals : ${registry.list().map((j) => j.displayName).join(', ')}`)
  console.log(`  Keywords : ${DEFAULT_KEYWORDS.slice(0, 6).join(', ')}… (+${DEFAULT_KEYWORDS.length - 6} more)`)
  console.log('')

  const candidateResults = await identifyCandidates({
    registry,
    scanner,
    fetchArticles: fetchPlosArticles,
    page: args.page,
  })

  let totalCandidates = 0
  for (const result of candidateResults) {
    const journal = registry.get(result.journalId)!
    console.log(`  ${journal.displayName}: ${result.candidates.length} candidate(s)`)
    for (const a of result.candidates.slice(0, 3)) {
      console.log(`    • ${a.title.slice(0, 80)}`)
    }
    if (result.candidates.length > 3) {
      console.log(`    … and ${result.candidates.length - 3} more`)
    }
    totalCandidates += result.candidates.length
  }

  console.log(`\n  Total candidates: ${totalCandidates}`)

  if (totalCandidates === 0) {
    console.log('\nNo candidates found — try a different page or keywords.')
    return
  }

  if (args.dryRun) {
    console.log('\n--dry-run set: skipping downloads.')
    return
  }

  // Flatten all candidates across journals, preserving order
  const allCandidates = candidateResults.flatMap((r) => r.candidates)

  // ── Slice 2: download supplementary bundles ──────────────────────────────────
  console.log(`\n▶ SLICE 2: Downloading up to ${args.maxBundles} bundle(s)…`)

  const bundles = await downloadBundles({
    candidates: allCandidates,
    downloadBundle: downloadPlosBundle,
    maxBundles: args.maxBundles,
  })

  // ── Identify code files in each bundle ───────────────────────────────────────
  console.log('\n▶ CODE FILE IDENTIFICATION:')
  const identifier = new CodeFileIdentifier()
  const bundlesWithCode: typeof bundles = []

  for (const bundle of bundles) {
    const codeFiles = identifier.identifyCodeFiles(bundle)
    if (codeFiles.length > 0) {
      bundlesWithCode.push(bundle)
      console.log(`\n  Article : "${bundle.articleTitle.slice(0, 70)}"`)
      console.log(`  DOI     : ${bundle.articleId}`)
      console.log(`  Code files (${codeFiles.length}):`)
      for (const f of codeFiles) {
        const kb = (f.sizeBytes / 1024).toFixed(1)
        console.log(`    • ${f.name}  (${kb} KB)  → ${f.localPath}`)
      }
    } else {
      console.log(`\n  Article : "${bundle.articleTitle.slice(0, 70)}"`)
      console.log(`  (no code files found in supplements)`)
    }
  }

  // ── Summary ──────────────────────────────────────────────────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log(` SUMMARY`)
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log(`  Candidate articles found : ${totalCandidates}`)
  console.log(`  Bundles downloaded       : ${bundles.length}`)
  console.log(`  Bundles with code files  : ${bundlesWithCode.length}`)
  console.log(`  Temp files written to    : ${bundles.map((b) => b.tempDir).join('\n                             ')}`)
  console.log('')
  console.log('  Note: Downloaded files are left in temp directories.')
  console.log('  Slice 3 (AI inspection) will consume them in the next run.')

  // ── Cleanup prompt ────────────────────────────────────────────────────────────
  console.log('\n  Cleaning up temp directories…')
  await Promise.all(bundles.map((b) => cleanupBundle(b)))
  console.log('  Done.')
}

main().catch((err: unknown) => {
  console.error('\n[FATAL]', err instanceof Error ? err.message : err)
  process.exit(1)
})

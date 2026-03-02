/**
 * Real PLOS API adapter.
 *
 * Implements FetchArticlesFn and DownloadBundleFn for PLOS journals.
 * Server-validates all API responses before mapping them to domain types.
 *
 * PLOS API docs: https://api.plos.org/
 * No API key is required for public access.
 */
import { createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import type { Article, DownloadBundleFn, FetchArticlesFn, SupplementaryBundle, SupplementaryFile } from '../lib/types.js'

const PLOS_SEARCH_URL = 'https://api.plos.org/search'
const PLOS_ARTICLE_BASE = 'https://journals.plos.org/ploscompbiol/article'
const ROWS_PER_PAGE = 10
const DOWNLOAD_DELAY_MS = 300

// ─── fetchArticles ────────────────────────────────────────────────────────────

interface PlosDoc {
  id?: unknown
  title?: unknown
  abstract?: unknown
}

function docToArticle(doc: PlosDoc, journalKey: string): Article {
  const id = typeof doc.id === 'string' ? doc.id : ''
  const title = typeof doc.title === 'string' ? doc.title : (Array.isArray(doc.title) ? String(doc.title[0] ?? '') : '')
  const abstractArr = Array.isArray(doc.abstract) ? doc.abstract : [doc.abstract]
  const abstract = abstractArr.map((s) => (typeof s === 'string' ? s : '')).join(' ').trim()
  const articlePageBase = `https://journals.plos.org/${journalIdToPath(journalKey)}/article`
  return {
    id,
    title,
    abstract,
    fullText: '',
    supplementaryUrl: `${articlePageBase}?id=${encodeURIComponent(id)}`,
  }
}

/** Maps PLOS journal_key values to the URL path segment used on their website. */
function journalIdToPath(journalKey: string): string {
  const map: Record<string, string> = {
    PLoSCompBiol: 'ploscompbiol',
    PLoSONE: 'plosone',
    PLoSBiology: 'plosbiology',
    PLoSMedicine: 'plosmedicine',
    PLoSGenet: 'plosgenetics',
    PLoSPathogens: 'plospathogens',
    PLoSNTD: 'plosntds',
  }
  return map[journalKey] ?? 'plosone'
}

/**
 * Fetches one page of articles from the PLOS search API for the given
 * journal_key (e.g. "PLoSCompBiol"). Searches for articles whose abstract
 * mentions code, github, or software.
 */
export const fetchPlosArticles: FetchArticlesFn = async (journalId: string, page: number): Promise<Article[]> => {
  const start = (page - 1) * ROWS_PER_PAGE
  const params = new URLSearchParams({
    q: '(abstract:"github" OR abstract:"code" OR abstract:"software" OR abstract:"script")',
    fq: `journal_key:${journalId}`,
    fl: 'id,title,abstract',
    rows: String(ROWS_PER_PAGE),
    start: String(start),
    wt: 'json',
  })
  const url = `${PLOS_SEARCH_URL}?${params}`
  console.log(`  [PLOS] GET ${url.slice(0, 100)}…`)

  const res = await fetch(url, { headers: { Accept: 'application/json' } })
  if (!res.ok) {
    throw new Error(`PLOS search API returned ${res.status} ${res.statusText}`)
  }

  const data = await res.json() as { response?: { docs?: unknown[] } }
  const docs = data?.response?.docs
  if (!Array.isArray(docs)) {
    throw new Error('Unexpected PLOS API response shape: missing response.docs array')
  }

  return docs.map((doc) => docToArticle(doc as PlosDoc, journalId))
}

// ─── downloadBundle ──────────────────────────────────────────────────────────

const SUPP_ID_RE = /href="article\/file\?type=supplementary&amp;id=([^"]+)"/g

/** Sleep for ms milliseconds — used to be a polite API client. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Extracts supplementary file IDs from a PLOS article HTML page.
 * Returns an array of DOI strings like "10.1371/journal.pone.0001234.s001".
 */
function parseSuppIds(html: string): string[] {
  const ids: string[] = []
  let match: RegExpExecArray | null
  // Reset lastIndex since the regex has the global flag
  SUPP_ID_RE.lastIndex = 0
  while ((match = SUPP_ID_RE.exec(html)) !== null) {
    ids.push(match[1])
  }
  return ids
}

/**
 * Does a HEAD request against the PLOS supplement redirect and extracts the
 * real filename from the Google Storage redirect URL.
 * Returns null if the HEAD request fails or the filename cannot be parsed.
 */
async function resolveSupplementFilename(
  suppId: string,
  journalPath: string,
): Promise<{ url: string; filename: string } | null> {
  const downloadUrl = `https://journals.plos.org/${journalPath}/article/file?type=supplementary&id=${encodeURIComponent(suppId)}`
  try {
    const res = await fetch(downloadUrl, { method: 'HEAD', redirect: 'manual' })
    const location = res.headers.get('location') ?? ''
    if (!location) return null
    // Extract filename from: /plos-corpus-prod/.../pone.XXXX.s001.py?...
    const pathPart = new URL(location).pathname
    const filename = pathPart.split('/').pop() ?? ''
    if (!filename) return null
    return { url: downloadUrl, filename }
  } catch {
    return null
  }
}

/**
 * Downloads a supplement file to a local temp path.
 * Returns the local path and file size, or null on failure.
 */
async function downloadFile(url: string, localPath: string): Promise<number | null> {
  try {
    const res = await fetch(url)
    if (!res.ok || !res.body) return null
    const writer = createWriteStream(localPath)
    let bytes = 0
    // Stream the response body to disk
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength
      await new Promise<void>((resolve, reject) => {
        writer.write(chunk, (err) => (err ? reject(err) : resolve()))
      })
    }
    await new Promise<void>((resolve, reject) => writer.end((err: unknown) => (err ? reject(err) : resolve())))
    return bytes
  } catch {
    return null
  }
}

/** Code-file extensions to download (subset of DEFAULT_CODE_EXTENSIONS). */
const CODE_EXTS = new Set(['.py', '.r', '.rmd', '.m', '.jl', '.js', '.ts', '.sh', '.pl', '.rb', '.f90', '.f95', '.lua', '.sql', '.ipynb', '.scala', '.kt', '.rs', '.java', '.c', '.cpp', '.go', '.cs', '.swift'])

function isCodeExtension(filename: string): boolean {
  const dot = filename.lastIndexOf('.')
  if (dot <= 0 || dot === filename.length - 1) return false
  return CODE_EXTS.has(filename.slice(dot).toLowerCase())
}

/**
 * Downloads supplementary material for a PLOS article:
 * 1. Fetches the article HTML page to discover supplement IDs.
 * 2. For each supplement, resolves the real filename via HEAD redirect.
 * 3. Downloads only files with recognised code extensions.
 * 4. Returns a SupplementaryBundle with all downloaded files.
 */
export const downloadPlosBundle: DownloadBundleFn = async (article): Promise<SupplementaryBundle> => {
  // Derive the journal path from the article's supplementaryUrl
  const journalPath = new URL(article.supplementaryUrl).pathname.split('/')[1] ?? 'plosone'

  // 1. Fetch the article HTML to find supplement IDs
  console.log(`  [PLOS] Fetching article page for ${article.id}`)
  const pageRes = await fetch(article.supplementaryUrl)
  if (!pageRes.ok) {
    throw new Error(`Failed to fetch article page for ${article.id}: ${pageRes.status}`)
  }
  const html = await pageRes.text()
  const suppIds = parseSuppIds(html)
  console.log(`  [PLOS] Found ${suppIds.length} supplement(s) for "${article.title.slice(0, 60)}"`)

  // 2. Create temp directory for this bundle
  const safeName = article.id.replace(/[^a-z0-9]/gi, '_')
  const tempDir = join(tmpdir(), `mcfly_${safeName}`)
  await mkdir(tempDir, { recursive: true })

  // 3. For each supplement, resolve filename and download if it's a code file
  const files: SupplementaryFile[] = []
  for (const suppId of suppIds) {
    await sleep(DOWNLOAD_DELAY_MS)
    const resolved = await resolveSupplementFilename(suppId, journalPath)
    if (!resolved) {
      console.log(`    [skip] Could not resolve filename for ${suppId}`)
      continue
    }
    if (!isCodeExtension(resolved.filename)) {
      console.log(`    [skip] Not a code file: ${resolved.filename}`)
      continue
    }
    console.log(`    [download] ${resolved.filename}`)
    const localPath = join(tempDir, resolved.filename)
    const sizeBytes = await downloadFile(resolved.url, localPath)
    if (sizeBytes === null) {
      console.log(`    [error] Download failed for ${resolved.filename}`)
      continue
    }
    files.push({ name: resolved.filename, localPath, sizeBytes })
  }

  return { articleId: article.id, articleTitle: article.title, files, tempDir }
}

/** Clean up temp directories created during a run. */
export async function cleanupBundle(bundle: SupplementaryBundle): Promise<void> {
  await rm(bundle.tempDir, { recursive: true, force: true })
}

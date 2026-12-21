import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildSearchIndex } from '../lib/content/search-index'
import type { Article, Block, Snapshot } from '../lib/content/schema'
import {
  normalizeSearchText,
  searchDocuments,
  type SearchDocument,
  type SearchIndex
} from '../lib/search'
import { sourceContract } from '../lib/site'
import { readSnapshot } from '../scripts/io'
import { plainSpan } from '../scripts/notion/normalize'
import { publishSearchIndex } from '../scripts/search-index'

const directories: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()

  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true }))
  )
})

const a = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const b = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function paragraph(text: string, children: Block[] = []): Block {
  return {
    id: '11111111111111111111111111111111',
    type: 'paragraph',
    richText: [plainSpan(text)],
    color: 'default',
    children
  }
}

function snapshot(): Snapshot {
  const article: Article = {
    id: a,
    title: 'Café navigation',
    slug: 'canonical',
    description: 'Designing a better search experience',
    tags: ['TypeScript'],
    published: '2026-09-01',
    modified: '2026-09-01',
    author: 'Travis Fischer',
    featured: false,
    blocks: [
      paragraph('Nested prose', [
        {
          id: '55555555555555555555555555555555',
          type: 'heading',
          level: 2,
          richText: [plainSpan('Interruption keyword keyword TypeScript Café')],
          color: 'default',
          children: []
        }
      ]),
      {
        id: '22222222222222222222222222222222',
        type: 'code',
        language: 'javascript',
        richText: [plainSpan('AbortController')],
        caption: [plainSpan('Cancellation')],
        color: 'default',
        children: []
      },
      {
        id: '33333333333333333333333333333333',
        type: 'table',
        columns: ['Name'],
        rows: [[[plainSpan('Combobox')]]],
        columnHeader: true,
        rowHeader: false,
        children: []
      },
      {
        id: '44444444444444444444444444444444',
        type: 'bookmark',
        url: 'https://example.com',
        caption: [],
        children: []
      }
    ]
  }

  return {
    schemaVersion: 1,
    importerVersion: 1,
    source: { ...sourceContract, apiVersion: '2026-03-11', propertyIds: {} },
    articles: { [a]: article },
    routes: {
      [a]: { slug: article.slug, aliases: ['old-slug'], active: true },
      [b]: { slug: 'private', aliases: [], active: false }
    },
    media: {},
    tweets: {},
    bookmarks: {
      'https://example.com': {
        title: 'Accessible',
        description: 'Keyboard focus'
      }
    }
  }
}

describe('static search index', () => {
  it('indexes metadata, nested headings and captions, excluding prose, code, tables and previews', () => {
    const index = buildSearchIndex(snapshot())

    expect(index.documents.map((document) => document.href)).toEqual([
      '/',
      '/canonical',
      '/projects',
      '/writing'
    ])

    const document = index.documents.find(
      (entry) => entry.href === '/canonical'
    )!

    expect(document.titleText).toBe('cafe navigation')
    expect(document.summaryText).toContain('typescript')
    expect(document.bodyTerms).toBe('cancellation interruption keyword')
    expect(JSON.stringify(index)).not.toContain('https://example.com')
  })

  it('excludes inactive and removed articles and does not expose redirect aliases', () => {
    const content = snapshot()
    content.routes[a]!.active = false

    expect(
      buildSearchIndex(content).documents.map((document) => document.href)
    ).toEqual(['/', '/projects', '/writing'])

    const removed = snapshot()
    delete removed.articles[a]

    expect(buildSearchIndex(removed).documents.map(({ href }) => href)).toEqual(
      ['/', '/projects', '/writing']
    )

    const identity = snapshot()
    identity.articles[a] = { ...identity.articles[a]!, id: b, slug: 'unsafe' }
    identity.routes[b] = { slug: 'unsafe', aliases: [], active: false }

    expect(
      buildSearchIndex(identity).documents.map(({ href }) => href)
    ).toEqual(['/', '/projects', '/writing'])
  })

  it('ignores prose and remote preview edits while keeping authored heading changes local', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'personal-site-search-test-')
    )

    directories.push(directory)
    const path = join(directory, 'search-index.json')
    const content = snapshot()
    await publishSearchIndex(content, path)
    const before = await readFile(path, 'utf8')
    content.articles[a]!.blocks.push(paragraph('Entirely new prose'))

    content.bookmarks!['https://example.com']!.description =
      'Changed remote preview'

    expect(await publishSearchIndex(content, path)).toBe(false)

    content.articles[a]!.blocks.push({
      id: '77777777777777777777777777777777',
      type: 'heading',
      level: 2,
      richText: [plainSpan('Zebra')],
      color: 'default',
      children: []
    })

    expect(await publishSearchIndex(content, path)).toBe(true)
    const after = await readFile(path, 'utf8')

    expect(after).toBe(
      before.replace(
        'cancellation interruption keyword',
        'cancellation interruption keyword zebra'
      )
    )
  })

  it('stores URL order independently of insertion order and publication dates', () => {
    const content = snapshot()

    content.articles[b] = {
      ...content.articles[a]!,
      id: b,
      slug: 'newer',
      published: '2026-09-02'
    }

    content.routes[b] = { slug: 'newer', aliases: [], active: true }
    const original = buildSearchIndex(content)

    content.articles = Object.fromEntries(
      Object.entries(content.articles).reverse()
    )

    expect(buildSearchIndex(content)).toEqual(original)

    expect(original.documents.map((entry) => entry.href)).toEqual([
      '/',
      '/canonical',
      '/newer',
      '/projects',
      '/writing'
    ])

    expect(searchDocuments(original.documents, '')[0]!.href).toBe('/newer')
    content.articles[a]!.published = '2026-09-03'
    const updated = buildSearchIndex(content)

    expect(updated.documents.map((entry) => entry.href)).toEqual(
      original.documents.map((entry) => entry.href)
    )

    expect(searchDocuments(updated.documents, '')[0]!.href).toBe('/canonical')

    expect(searchDocuments(updated.documents, 'cafe')[0]!.href).toBe(
      '/canonical'
    )
  })

  it('rejects unsafe paths before producing navigation targets', () => {
    const content = snapshot()
    content.routes[a]!.slug = '/evil.example'
    expect(() => buildSearchIndex(content)).toThrow('Invalid')
  })

  it('publishes readable stable bytes, skips no-op writes, and refreshes removals', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'personal-site-search-test-')
    )

    directories.push(directory)
    const path = join(directory, 'public', 'search-index.json')
    const content = snapshot()
    expect(await publishSearchIndex(content, path)).toBe(true)
    const before = await readFile(path, 'utf8')
    expect(before).toContain('\n      "bodyTerms":')
    expect(await publishSearchIndex(content, path)).toBe(false)
    delete content.articles[a]
    expect(await publishSearchIndex(content, path)).toBe(true)

    expect(
      (
        JSON.parse(await readFile(path, 'utf8')) as {
          documents: SearchDocument[]
        }
      ).documents.map((entry: SearchDocument) => entry.href)
    ).toEqual(['/', '/projects', '/writing'])
  })

  it('indexes projects independently of colliding article slugs, including their body and metadata', () => {
    const content = snapshot()
    const { author: _author, ...base } = content.articles[a]!

    content.projects = {
      [b]: {
        ...base,
        id: b,
        title: 'Visual experiment',
        authors: [],
        description: 'Generative art',
        tags: ['WebGL'],
        type: 'Video',
        blocks: [
          {
            id: '66666666666666666666666666666666',
            type: 'heading',
            level: 2,
            richText: [plainSpan('Particle simulation')],
            color: 'default',
            children: []
          }
        ],
        published: undefined
      }
    }

    content.projectRoutes = {
      [b]: { slug: base.slug, aliases: ['old-project'], active: true }
    }

    const index = buildSearchIndex(content)

    expect(index.documents.some((entry) => entry.href === '/canonical')).toBe(
      true
    )

    expect(
      searchDocuments(index.documents, 'visual webgl particle')[0]
    ).toMatchObject({ href: '/projects/canonical', kind: 'project' })

    expect(
      searchDocuments(index.documents, 'video project').map(
        (entry) => entry.href
      )
    ).toEqual(['/projects/canonical'])

    expect(searchDocuments(index.documents, 'article')[0]!.href).toBe(
      '/canonical'
    )

    expect(
      searchDocuments(index.documents, '').map((entry) => entry.href)
    ).toEqual([
      '/canonical',
      '/projects/canonical',
      '/',
      '/projects',
      '/writing'
    ])

    expect(
      index.documents.some((entry) => entry.href.includes('old-project'))
    ).toBe(false)

    content.projectRoutes[b]!.active = false

    expect(
      buildSearchIndex(content).documents.some(
        (entry) => entry.kind === 'project'
      )
    ).toBe(false)
  })

  it('keeps the checked-in index in sync with the public snapshot', async () => {
    const content = await readSnapshot()
    expect(content).toBeDefined()
    const saved = JSON.parse(await readFile('public/search-index.json', 'utf8'))
    expect(saved).toEqual(buildSearchIndex(content!))
  })
})

describe('keyword ranking', () => {
  const document = (
    href: string,
    title: string,
    summary = '',
    body = ''
  ): SearchDocument => ({
    href,
    title,
    titleText: normalizeSearchText(title),
    summaryText: normalizeSearchText(summary),
    bodyTerms: normalizeSearchText(body)
  })

  it('prefers exact and prefix titles, then other titles, summaries, and body text', () => {
    const documents = [
      document('/body', 'Other', '', 'Search'),
      document('/summary', 'Another', 'Search'),
      document('/title', 'Premium Search'),
      document('/prefix', 'Search navigation'),
      document('/exact', 'Search')
    ]

    expect(
      searchDocuments(documents, 'search').map((result) => result.href)
    ).toEqual(['/exact', '/prefix', '/title', '/summary', '/body'])
  })

  it('matches case, punctuation, diacritics, partial words, and terms spread across fields', () => {
    const documents = [document('/cafe', 'Café Navigation', 'TypeScript')]

    expect(searchDocuments(documents, '  CAFE! navig typescr ')).toEqual(
      documents
    )

    expect(normalizeSearchText('你好 — Café')).toBe('你好 cafe')
    expect(searchDocuments(documents, 'cafe impossible')).toEqual([])
  })

  it('preserves recent-article ordering for ties and empty queries without mutating the index', () => {
    const documents = [
      { ...document('/one', 'Search one'), published: '2025-01-01' },
      { ...document('/two', 'Search two'), published: '2026-01-01' }
    ]

    const original = structuredClone(documents)

    expect(
      searchDocuments(documents, 'search').map(({ href }) => href)
    ).toEqual(['/two', '/one'])

    expect(searchDocuments(documents, ' ').map(({ href }) => href)).toEqual([
      '/two',
      '/one'
    ])

    expect(searchDocuments(documents, 'two')[0]!.href).toBe('/two')
    expect(documents).toEqual(original)
  })
})

describe('on-demand index loading', () => {
  const index: SearchIndex = { version: 1, documents: [] }

  it('does not fetch at import and shares the first request across openings', async () => {
    vi.resetModules()

    const fetchIndex = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(index))

    vi.stubGlobal('fetch', fetchIndex)
    const { loadSearchIndex } = await import('../lib/load-search-index')
    expect(fetchIndex).not.toHaveBeenCalled()
    const first = loadSearchIndex()
    expect(loadSearchIndex()).toBe(first)
    expect(await first).toEqual(index)
    expect(await loadSearchIndex()).toEqual(index)
    expect(fetchIndex).toHaveBeenCalledExactlyOnceWith('/search-index.json')
  })

  it('allows retry after fetch and schema-version failures', async () => {
    vi.resetModules()

    const fetchIndex = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ version: 2, documents: [] }))
      .mockResolvedValueOnce(Response.json(index))

    vi.stubGlobal('fetch', fetchIndex)
    const { loadSearchIndex } = await import('../lib/load-search-index')
    await expect(loadSearchIndex()).rejects.toThrow('Unable to load')
    await expect(loadSearchIndex()).rejects.toThrow('Unsupported')
    expect(await loadSearchIndex()).toEqual(index)
    expect(fetchIndex).toHaveBeenCalledTimes(3)
  })
})

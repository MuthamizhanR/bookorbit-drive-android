import { BlobReader, BlobWriter, TextWriter, ZipReader, type Entry } from '@zip.js/zip.js'
import type { EpubBookInfo, EpubManifestItem, EpubSpineItem, EpubTocItem } from '@bookorbit/types'

export type SupportedBookFormat = 'epub' | 'pdf' | 'cbz' | 'm4b' | 'mp3'

export interface ParsedBookMetadata {
  title: string
  authors: string[]
  description: string | null
  language: string | null
  publisher: string | null
  isbn: string | null
  seriesName: string | null
  seriesIndex: number | null
  coverBlob: Blob | null
  coverMimeType: string | null
  format: SupportedBookFormat
}

export function detectBookFormat(fileName: string): SupportedBookFormat {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.epub')) return 'epub'
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.cbz') || lower.endsWith('.cbr')) return 'cbz'
  if (lower.endsWith('.m4b') || lower.endsWith('.m4a')) return 'm4b'
  if (lower.endsWith('.mp3')) return 'mp3'
  return 'epub'
}

export function mimeTypeForFormat(format: SupportedBookFormat): string {
  switch (format) {
    case 'epub':
      return 'application/epub+zip'
    case 'pdf':
      return 'application/pdf'
    case 'cbz':
      return 'application/vnd.comicbook+zip'
    case 'm4b':
      return 'audio/mp4'
    case 'mp3':
      return 'audio/mpeg'
  }
}

function cleanTitleFromFilename(fileName: string): string {
  return fileName
    .replace(/\.[^/.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim() || 'Untitled Book'
}

function resolveZipPath(baseDir: string, relativeHref: string): string {
  const cleanHref = decodeURIComponent(relativeHref.split('#')[0] ?? '')
  if (!baseDir) return cleanHref.replace(/^\/+/, '')
  const parts = `${baseDir}/${cleanHref}`.split('/')
  const resolved: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') resolved.pop()
    else resolved.push(part)
  }
  return resolved.join('/')
}

function getDirName(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? '' : path.slice(0, idx)
}

function parseXml(xmlText: string): Document {
  return new DOMParser().parseFromString(xmlText, 'application/xml')
}

function findEntryByPath(entries: Entry[], targetPath: string): Entry | undefined {
  const normalized = targetPath.replace(/^\/+/, '')
  const exact = entries.find((e) => e.filename === normalized)
  if (exact) return exact
  const lower = normalized.toLowerCase()
  return entries.find((e) => e.filename.toLowerCase() === lower)
}

function parseNavToc(navXml: string, navDir: string, rootDir: string): EpubTocItem | null {
  const doc = new DOMParser().parseFromString(navXml, 'text/html')
  const tocNav =
    doc.querySelector('nav[epub\\:type="toc"]') ||
    doc.querySelector('nav[role="doc-toc"]') ||
    doc.querySelector('nav')
  if (!tocNav) return null

  const parseList = (ol: Element | null): EpubTocItem[] => {
    if (!ol) return []
    const items: EpubTocItem[] = []
    for (const li of Array.from(ol.children)) {
      if (li.tagName.toLowerCase() !== 'li') continue
      const link = li.querySelector(':scope > a, :scope > span')
      const label = link?.textContent?.trim() || ''
      const rawHref = link?.getAttribute('href') || undefined
      let href = rawHref
      if (rawHref && !rawHref.startsWith('http')) {
        const [pathPart, hashPart] = rawHref.split('#')
        const full = resolveZipPath(navDir, pathPart || '')
        const rel = rootDir && full.startsWith(`${rootDir}/`) ? full.slice(rootDir.length + 1) : full
        href = hashPart ? `${rel}#${hashPart}` : rel
      }
      const childOl = li.querySelector(':scope > ol')
      const children = parseList(childOl)
      if (label || children.length > 0) {
        items.push({
          label: label || 'Section',
          href,
          ...(children.length > 0 ? { children } : {}),
        })
      }
    }
    return items
  }

  const children = parseList(tocNav.querySelector('ol'))
  return { label: 'Table of Contents', children }
}

function parseNcxToc(ncxXml: string, ncxDir: string, rootDir: string): EpubTocItem | null {
  const doc = parseXml(ncxXml)
  const navMap = doc.getElementsByTagName('navMap')[0]
  if (!navMap) return null

  const parsePoints = (parent: Element): EpubTocItem[] => {
    const items: EpubTocItem[] = []
    for (const child of Array.from(parent.children)) {
      if (child.localName !== 'navPoint') continue
      const label = child.querySelector('navLabel > text')?.textContent?.trim() || 'Chapter'
      const rawSrc = child.querySelector('content')?.getAttribute('src') || undefined
      let href = rawSrc
      if (rawSrc && !rawSrc.startsWith('http')) {
        const [pathPart, hashPart] = rawSrc.split('#')
        const full = resolveZipPath(ncxDir, pathPart || '')
        const rel = rootDir && full.startsWith(`${rootDir}/`) ? full.slice(rootDir.length + 1) : full
        href = hashPart ? `${rel}#${hashPart}` : rel
      }
      const children = parsePoints(child)
      items.push({
        label,
        href,
        ...(children.length > 0 ? { children } : {}),
      })
    }
    return items
  }

  return { label: 'Table of Contents', children: parsePoints(navMap) }
}

export async function parseEpubBookInfo(epubBlob: Blob): Promise<EpubBookInfo> {
  const reader = new ZipReader(new BlobReader(epubBlob))
  try {
    const entries = await reader.getEntries()
    const containerEntry = findEntryByPath(entries, 'META-INF/container.xml')
    let opfPath = ''
    if (containerEntry && !containerEntry.directory) {
      const containerXml = await containerEntry.getData!(new TextWriter())
      const containerDoc = parseXml(containerXml)
      const rootfile = containerDoc.getElementsByTagName('rootfile')[0]
      opfPath = rootfile?.getAttribute('full-path') || ''
    }
    if (!opfPath) {
      opfPath = entries.find((e) => !e.directory && e.filename.endsWith('.opf'))?.filename || ''
    }

    const rootDir = getDirName(opfPath)
    const opfEntry = findEntryByPath(entries, opfPath)
    if (!opfEntry || opfEntry.directory) {
      return {
        containerPath: 'META-INF/container.xml',
        rootPath: rootDir,
        spine: [],
        manifest: [],
        toc: null,
        metadata: {},
        coverPath: null,
      }
    }

    const opfXml = await opfEntry.getData!(new TextWriter())
    const opfDoc = parseXml(opfXml)

    const manifest: EpubManifestItem[] = []
    const manifestById = new Map<string, EpubManifestItem>()
    let coverId: string | null = null
    let coverPath: string | null = null
    let navHref: string | null = null
    let ncxHref: string | null = null

    for (const meta of Array.from(opfDoc.getElementsByTagName('meta'))) {
      if (meta.getAttribute('name') === 'cover') {
        coverId = meta.getAttribute('content')
      }
    }

    for (const item of Array.from(opfDoc.getElementsByTagName('item'))) {
      const id = item.getAttribute('id') || ''
      const href = item.getAttribute('href') || ''
      const mediaType = item.getAttribute('media-type') || 'application/octet-stream'
      const propsAttr = item.getAttribute('properties') || ''
      const properties = propsAttr ? propsAttr.split(/\s+/).filter(Boolean) : undefined
      const mediaOverlay = item.getAttribute('media-overlay') || undefined
      const fullPath = resolveZipPath(rootDir, href)
      const entry = findEntryByPath(entries, fullPath)
      const manifestItem: EpubManifestItem = {
        id,
        href,
        mediaType,
        ...(properties ? { properties } : {}),
        ...(mediaOverlay ? { mediaOverlay } : {}),
        size: entry?.uncompressedSize ?? 0,
      }
      manifest.push(manifestItem)
      manifestById.set(id, manifestItem)

      if (properties?.includes('cover-image')) coverPath = href
      if (properties?.includes('nav')) navHref = href
      if (mediaType === 'application/x-dtbncx+xml') ncxHref = href
    }

    if (!coverPath && coverId && manifestById.has(coverId)) {
      coverPath = manifestById.get(coverId)!.href
    }

    const spineEl = opfDoc.getElementsByTagName('spine')[0]
    if (!ncxHref && spineEl) {
      const tocId = spineEl.getAttribute('toc')
      if (tocId && manifestById.has(tocId)) {
        ncxHref = manifestById.get(tocId)!.href
      }
    }

    const spine: EpubSpineItem[] = []
    for (const itemref of Array.from(opfDoc.getElementsByTagName('itemref'))) {
      const idref = itemref.getAttribute('idref') || ''
      const m = manifestById.get(idref)
      if (!m) continue
      spine.push({
        idref,
        href: m.href,
        mediaType: m.mediaType,
        linear: itemref.getAttribute('linear') !== 'no',
      })
    }

    let toc: EpubTocItem | null = null
    if (navHref) {
      const navFull = resolveZipPath(rootDir, navHref)
      const navEntry = findEntryByPath(entries, navFull)
      if (navEntry && !navEntry.directory) {
        const navText = await navEntry.getData!(new TextWriter())
        toc = parseNavToc(navText, getDirName(navFull), rootDir)
      }
    }
    if (!toc && ncxHref) {
      const ncxFull = resolveZipPath(rootDir, ncxHref)
      const ncxEntry = findEntryByPath(entries, ncxFull)
      if (ncxEntry && !ncxEntry.directory) {
        const ncxText = await ncxEntry.getData!(new TextWriter())
        toc = parseNcxToc(ncxText, getDirName(ncxFull), rootDir)
      }
    }

    const metadata: Record<string, unknown> = {}
    const getFirst = (local: string): string | null => {
      const els = opfDoc.getElementsByTagNameNS('*', local)
      return els[0]?.textContent?.trim() || null
    }
    metadata.title = getFirst('title')
    metadata.creator = Array.from(opfDoc.getElementsByTagNameNS('*', 'creator'))
      .map((el) => el.textContent?.trim())
      .filter(Boolean)
    metadata.language = getFirst('language')
    metadata.publisher = getFirst('publisher')
    metadata.description = getFirst('description')

    return {
      containerPath: 'META-INF/container.xml',
      rootPath: rootDir,
      spine,
      manifest,
      toc,
      metadata,
      coverPath,
    }
  } finally {
    await reader.close()
  }
}

export async function extractEpubFile(
  epubBlob: Blob,
  relativeHref: string,
  rootPath: string,
): Promise<{ blob: Blob; mediaType: string } | null> {
  const reader = new ZipReader(new BlobReader(epubBlob))
  try {
    const entries = await reader.getEntries()
    const targetFull = resolveZipPath(rootPath, relativeHref)
    const entry = findEntryByPath(entries, targetFull) || findEntryByPath(entries, decodeURIComponent(relativeHref))
    if (!entry || entry.directory || !entry.getData) return null

    const ext = entry.filename.split('.').pop()?.toLowerCase() || ''
    const mimeMap: Record<string, string> = {
      xhtml: 'application/xhtml+xml',
      html: 'text/html',
      htm: 'text/html',
      css: 'text/css',
      js: 'application/javascript',
      svg: 'image/svg+xml',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
      woff: 'font/woff',
      woff2: 'font/woff2',
      ttf: 'font/ttf',
      otf: 'font/otf',
      xml: 'application/xml',
      ncx: 'application/x-dtbncx+xml',
      opf: 'application/oebps-package+xml',
      smil: 'application/smil+xml',
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
    }
    const mediaType = mimeMap[ext] || 'application/octet-stream'
    const blob = await entry.getData(new BlobWriter(mediaType))
    return { blob, mediaType }
  } finally {
    await reader.close()
  }
}

export async function parseBookFile(file: Blob, fileName: string): Promise<ParsedBookMetadata> {
  const format = detectBookFormat(fileName)
  const fallbackTitle = cleanTitleFromFilename(fileName)

  if (format === 'epub') {
    try {
      const info = await parseEpubBookInfo(file)
      let coverBlob: Blob | null = null
      let coverMimeType: string | null = null
      if (info.coverPath) {
        const extracted = await extractEpubFile(file, info.coverPath, info.rootPath)
        if (extracted) {
          coverBlob = extracted.blob
          coverMimeType = extracted.mediaType
        }
      }
      const creators = Array.isArray(info.metadata.creator) ? (info.metadata.creator as string[]) : []
      return {
        title: (typeof info.metadata.title === 'string' && info.metadata.title) || fallbackTitle,
        authors: creators.length > 0 ? creators : ['Unknown Author'],
        description: typeof info.metadata.description === 'string' ? info.metadata.description : null,
        language: typeof info.metadata.language === 'string' ? info.metadata.language : 'en',
        publisher: typeof info.metadata.publisher === 'string' ? info.metadata.publisher : null,
        isbn: null,
        seriesName: null,
        seriesIndex: null,
        coverBlob,
        coverMimeType,
        format,
      }
    } catch {
      // Fallback to filename metadata if EPUB is malformed
    }
  }

  if (format === 'cbz') {
    try {
      const reader = new ZipReader(new BlobReader(file))
      try {
        const entries = await reader.getEntries()
        const imageEntry = entries
          .filter((e) => !e.directory && /\.(jpe?g|png|webp)$/i.test(e.filename))
          .sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }))[0]
        let coverBlob: Blob | null = null
        let coverMimeType: string | null = null
        if (imageEntry && imageEntry.getData) {
          coverMimeType = imageEntry.filename.toLowerCase().endsWith('.png')
            ? 'image/png'
            : imageEntry.filename.toLowerCase().endsWith('.webp')
              ? 'image/webp'
              : 'image/jpeg'
          coverBlob = await imageEntry.getData(new BlobWriter(coverMimeType))
        }
        return {
          title: fallbackTitle,
          authors: ['Unknown Author'],
          description: null,
          language: 'en',
          publisher: null,
          isbn: null,
          seriesName: null,
          seriesIndex: null,
          coverBlob,
          coverMimeType,
          format,
        }
      } finally {
        await reader.close()
      }
    } catch {
      // Ignore malformed zip
    }
  }

  return {
    title: fallbackTitle,
    authors: ['Unknown Author'],
    description: null,
    language: 'en',
    publisher: null,
    isbn: null,
    seriesName: null,
    seriesIndex: null,
    coverBlob: null,
    coverMimeType: null,
    format,
  }
}

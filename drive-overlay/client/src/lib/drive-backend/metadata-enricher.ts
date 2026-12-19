// Client-side metadata & cover enrichment using Google Books & OpenLibrary APIs (no self-hosted server needed)
const nativeFetch: typeof fetch = window.fetch.bind(window)

export interface EnrichedBookInfo {
  title?: string
  authors?: string[]
  description?: string
  publisher?: string
  publishedDate?: string
  isbn13?: string
  pageCount?: number
  coverBlob?: Blob
  coverMimeType?: string
}

export async function enrichBookMetadataOnline(
  title: string,
  author?: string,
  needCover = false,
): Promise<EnrichedBookInfo | null> {
  if (!navigator.onLine) return null
  const cleanTitle = title.trim()
  if (!cleanTitle || cleanTitle === 'Untitled Book') return null

  try {
    const query = author && author !== 'Unknown Author' ? `intitle:${cleanTitle}+inauthor:${author}` : cleanTitle
    const res = await nativeFetch(
      `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=1`,
    )
    if (!res.ok) return null
    const data = (await res.json()) as {
      items?: Array<{
        volumeInfo?: {
          title?: string
          authors?: string[]
          description?: string
          publisher?: string
          publishedDate?: string
          pageCount?: number
          industryIdentifiers?: Array<{ type?: string; identifier?: string }>
          imageLinks?: { thumbnail?: string; smallThumbnail?: string }
        }
      }>
    }
    const info = data.items?.[0]?.volumeInfo
    if (!info) return null

    const isbn13 = info.industryIdentifiers?.find((x) => x.type === 'ISBN_13')?.identifier
    const result: EnrichedBookInfo = {
      title: info.title,
      authors: info.authors,
      description: info.description,
      publisher: info.publisher,
      publishedDate: info.publishedDate,
      isbn13,
      pageCount: info.pageCount,
    }

    if (needCover) {
      const rawThumb = info.imageLinks?.thumbnail || info.imageLinks?.smallThumbnail
      if (rawThumb) {
        const httpsThumb = rawThumb.replace(/^http:\/\//i, 'https://').replace(/&edge=curl/i, '')
        const imgRes = await nativeFetch(httpsThumb).catch(() => null)
        if (imgRes?.ok) {
          const blob = await imgRes.blob()
          if (blob.size > 512) {
            result.coverBlob = blob
            result.coverMimeType = blob.type || 'image/jpeg'
          }
        }
      }
    }

    return result
  } catch {
    return null
  }
}

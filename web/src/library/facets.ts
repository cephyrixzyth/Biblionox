import type { LibraryFacets } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'

/** The genres, tags, publishers, languages and years on the books there are; asked for only when wanted. */
export function useFacets(wanted = true): LibraryFacets | null {
  const { client } = useApp()
  const [facets, setFacets] = useState<LibraryFacets | null>(null)
  useEffect(() => {
    if (!wanted) return
    let live = true
    client.libraryFacets().then(
      (f) => live && setFacets(f),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, wanted])
  return facets
}

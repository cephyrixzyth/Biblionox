// Part of the service worker: takes the books another app shares with this one, keeps them for the
// "Add books" page, and opens it. Nothing is sent to the server until the person says so there.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'POST' || url.origin !== self.location.origin || !url.pathname.endsWith('/share-books')) return
  event.respondWith(
    (async () => {
      const files = (await event.request.formData()).getAll('books').filter((f) => typeof f !== 'string')
      await caches.delete('biblionox-shared')
      const cache = await caches.open('biblionox-shared')
      for (const [i, file] of files.entries()) await cache.put(`shared-books/${i}`, new Response(file, { headers: { 'x-name': encodeURIComponent(file.name) } }))
      return Response.redirect('./#/add-books', 303)
    })()
  )
})

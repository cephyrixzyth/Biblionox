// Part of the service worker: takes what another app shares with this one. Books are kept for the
// "Add books" page, which then opens; an article's address goes to the page that saves it. Nothing is sent to the server until the person says so there.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'POST' || url.origin !== self.location.origin || !url.pathname.endsWith('/share-books')) return
  event.respondWith(
    (async () => {
      const form = await event.request.formData()
      const files = form.getAll('books').filter((f) => typeof f !== 'string' && f.size)
      if (!files.length) {
        const to = new URL('./', self.location.href)
        for (const name of ['title', 'text', 'url']) if (typeof form.get(name) === 'string') to.searchParams.set(name, form.get(name))
        return Response.redirect(to.href, 303)
      }
      await caches.delete('biblionox-shared')
      const cache = await caches.open('biblionox-shared')
      for (const [i, file] of files.entries()) await cache.put(`shared-books/${i}`, new Response(file, { headers: { 'x-name': encodeURIComponent(file.name) } }))
      return Response.redirect('./#/add-books', 303)
    })()
  )
})

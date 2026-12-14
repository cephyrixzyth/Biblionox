# Import from Audiobookshelf

Use **Admin → Migrate from Audiobookshelf** to preview and import an audiobook snapshot. Biblionox links to the files where you have mounted them. It leaves the Audiobookshelf server and source files alone.

## Set up the destination

Mount the media folders in Biblionox and create the target book or audiobook libraries with scanning disabled. To do this from the admin API, send `POST /api/v2/admin/libraries` with the admin session and a body such as:

```json
{
  "name": "Audiobook migration",
  "type": "audiobooks",
  "folders": ["/audiobooks"],
  "scan": false
}
```

Keep the returned `id`. An ordinary scan would catalog the same files before the importer could apply chapter and progress data. The importer reports paths already cataloged and leaves those works intact.

Create or choose Biblionox accounts before importing progress. The admin API lists them at `GET /api/v2/admin/users`. Consent and account identity stay under the operator's control. Map only the accounts whose own progress you intend to migrate. The snapshot may contain listening history, so store and transfer it securely.

## Prepare the version 1 JSON

The snapshot uses expanded item objects from Audiobookshelf's documented `GET /api/items/<id>?expanded=1` endpoint. Use `GET /api/libraries/<id>/items` to enumerate IDs. For each account, use a user record with its `mediaProgress` list from the source API. Copy only the `id` and `mediaProgress` fields from the user object. Keep authorization tokens, passwords, and unrelated user fields out of the file. An empty `users` list and `accounts` object import audio without listening history. [Audiobookshelf API reference](https://api.audiobookshelf.org/)

Keep `instance` unchanged whenever importing from the same Audiobookshelf database. Use a different value for unrelated source databases. Write the source server version into `sourceVersion`. The example uses generated records:

```json
{
  "snapshot": {
    "version": 1,
    "instance": "original-audiobookshelf",
    "sourceVersion": "2.35.1",
    "items": [
      {
        "id": "item-1",
        "libraryId": "source-library",
        "mediaType": "book",
        "media": {
          "duration": 10,
          "metadata": {
            "title": "The Harbor Signal",
            "authors": [{"name": "Sam Example"}],
            "narrators": ["Alex Example"],
            "series": [{"name": "The Harbor", "sequence": "1"}]
          },
          "audioFiles": [{"index": 1, "duration": 10, "metadata": {"path": "/source-audio/signal.m4b"}}],
          "chapters": [{"title": "Signal", "start": 0, "end": 10}]
        }
      }
    ],
    "users": [
      {
        "id": "source-reader",
        "mediaProgress": [
          {"libraryItemId": "item-1", "currentTime": 4, "progress": 0.4, "isFinished": false, "lastUpdate": 1760000000000}
        ]
      }
    ]
  },
  "libraries": [
    {
      "sourceLibraryId": "source-library",
      "sourceRoot": "/source-audio",
      "targetLibraryId": "11111111-1111-4111-a111-111111111111",
      "targetRoot": "/audiobooks"
    }
  ],
  "accounts": {"source-reader": "22222222-2222-4222-a222-222222222222"}
}
```

Use the real target library and account IDs. Paths are how each server sees the files. For example, the mount map above translates `/source-audio/signal.m4b` to `/audiobooks/signal.m4b`. Provide one map per source root. A book's tracks must map to one target library. The import supports batches up to 1,000 items or 4 MiB of JSON. Use disjoint batches for larger libraries, preserving the instance identifier.

## Preview and apply

Select the JSON file in Biblionox, choose **Preview migration**, and review missing paths, conflicting tracks, existing titles, unsupported entries, and omitted listening history. Select the ready entries you want. Biblionox rechecks mappings and file state at apply, saves the selected works and progress in one transaction, and refuses a stale preview.

Commands may use `POST /api/v2/admin/import/audiobookshelf/preview` with the same body. For `POST /api/v2/admin/import/audiobookshelf/apply`, submit the body again with `previewVersion` from the response's `version` and an `itemIds` array. After an interruption, preview again. Previously committed source items are reported as already imported and are safe to include in a retry.

The importer migrates expanded audiobook metadata, files, ordered tracks, chapters, and position history for mapped accounts that can use the destination library. Chapters spanning tracks are split at track boundaries. Snapshots omit passwords, bookmarks, playlists, podcast subscriptions, and episode history. Current Biblionox podcast OPML import is documented separately. [Podcasts](podcasts.md)

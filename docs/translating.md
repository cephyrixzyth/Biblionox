# Translate Biblionox

Biblionox's screens are in English and Spanish. Adding a language needs no code changes beyond one line.

## Web app

The words live in `web/src/i18n/locales/<language>/`, one file per area of the app:

| File | Covers |
| --- | --- |
| `core.json` | Library, books, readers, player, settings, everything else |
| `tools.json` | Housekeeping, physical books and loans |
| `acquire.json` | Getting books and requests |
| `comics.json` | Comic and manga sources |
| `stores.json` | Store import |
| `trackers.json` | Trackers, reading history import and book details |

To add a language:

1. Copy `web/src/i18n/locales/en/` to a folder named with the language code, such as `fr` or `pt-BR`.
2. Translate the values, not the keys. Keep every `{placeholder}` as it is.
3. Add the language to `LANGUAGES` in `web/src/i18n/index.ts`, with its own name for itself, such as `{ code: 'fr', name: 'Français' }`. Right-to-left languages such as Arabic, Hebrew, Persian and Urdu switch the page direction by themselves.
4. Run `npm test -w @biblionox/web`. It checks that each file has the same keys and placeholders as English.

A key you leave out falls back to English, so a half-done language still works.

### Plurals

A key with a count has forms such as `books_one` and `books` (the "other" form). Add the forms your language needs, named after the plural categories: `_zero`, `_one`, `_two`, `_few`, `_many`. Biblionox picks the right one for the count.

### Checking the layout

Pick **Pseudo (layout test)** under Preferences, Language (only shown in development builds) to see every string lengthened and accented. Text that stays plain English isn't translatable yet; text that gets cut off needs more room.

## Notifications and the Server check page

The server writes these itself, in the language of the person who reads them. The words are in
`server/src/i18n/es.ts`, with the English text on the left. Copy it to `<language>.ts`, translate the
right side, and list it under `TABLES` in `server/src/i18n/index.ts`. `npm test -w @biblionox/server`
checks that nothing is missing. Text from plugins and error messages from other programs stay as they
are.

Error messages are in `server/src/i18n/es-errors.ts`, in the same form, and `npm test` checks them the
same way. Add the new file to `TABLES` in `server/src/i18n/errors.ts`. Errors only a program using the
API could cause start with the name of a field and stay in English. The apps ask for their own language
with `Accept-Language`, and other programs can do the same.

What the built-in plugins, their settings and the library types say about themselves is in
`server/src/i18n/es-about.ts`, listed in `server/src/i18n/about.ts`. Plugins from elsewhere stay in
the language they were written in.

## Phone apps

The phone apps follow the phone's language. Their words are in `mobile/src/i18n/en.json`; add `<language>.json` next to it, then import it and add it to `CATALOGUES` in `mobile/src/i18n/index.ts`.

## Dates and numbers

These follow the chosen language automatically; there's nothing to translate.

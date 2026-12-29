import regular from '@fontsource/opendyslexic/400.css?raw'
import italic from '@fontsource/opendyslexic/400-italic.css?raw'
import bold from '@fontsource/opendyslexic/700.css?raw'
import boldItalic from '@fontsource/opendyslexic/700-italic.css?raw'
import latin from '@fontsource/opendyslexic/files/opendyslexic-latin-400-normal.woff2?url'
import latinItalic from '@fontsource/opendyslexic/files/opendyslexic-latin-400-italic.woff2?url'
import latinBold from '@fontsource/opendyslexic/files/opendyslexic-latin-700-normal.woff2?url'
import latinBoldItalic from '@fontsource/opendyslexic/files/opendyslexic-latin-700-italic.woff2?url'
import extra from '@fontsource/opendyslexic/files/opendyslexic-extra-400-normal.woff2?url'
import extraItalic from '@fontsource/opendyslexic/files/opendyslexic-extra-400-italic.woff2?url'
import extraBold from '@fontsource/opendyslexic/files/opendyslexic-extra-700-normal.woff2?url'
import extraBoldItalic from '@fontsource/opendyslexic/files/opendyslexic-extra-700-italic.woff2?url'
import greek from '@fontsource/opendyslexic/files/opendyslexic-greek-400-normal.woff2?url'
import greekItalic from '@fontsource/opendyslexic/files/opendyslexic-greek-400-italic.woff2?url'
import greekBold from '@fontsource/opendyslexic/files/opendyslexic-greek-700-normal.woff2?url'
import greekBoldItalic from '@fontsource/opendyslexic/files/opendyslexic-greek-700-italic.woff2?url'
import cyrillic from '@fontsource/opendyslexic/files/opendyslexic-cyrillic-400-normal.woff2?url'
import cyrillicItalic from '@fontsource/opendyslexic/files/opendyslexic-cyrillic-400-italic.woff2?url'
import cyrillicBold from '@fontsource/opendyslexic/files/opendyslexic-cyrillic-700-normal.woff2?url'
import cyrillicBoldItalic from '@fontsource/opendyslexic/files/opendyslexic-cyrillic-700-italic.woff2?url'

/** Its letters are heavier at the foot, which some people with dyslexia find easier to tell apart. */
export const DYSLEXIA_FONT = 'OpenDyslexic'

const FILES: Record<string, string> = {
  'latin-400-normal': latin,
  'latin-400-italic': latinItalic,
  'latin-700-normal': latinBold,
  'latin-700-italic': latinBoldItalic,
  'extra-400-normal': extra,
  'extra-400-italic': extraItalic,
  'extra-700-normal': extraBold,
  'extra-700-italic': extraBoldItalic,
  'greek-400-normal': greek,
  'greek-400-italic': greekItalic,
  'greek-700-normal': greekBold,
  'greek-700-italic': greekBoldItalic,
  'cyrillic-400-normal': cyrillic,
  'cyrillic-400-italic': cyrillicItalic,
  'cyrillic-700-normal': cyrillicBold,
  'cyrillic-700-italic': cyrillicBoldItalic
}

/** The rules for a book's own page. A chapter has an address of its own, so the files are given by their whole one. */
export const dyslexiaFontCss = () =>
  [regular, italic, bold, boldItalic].join('\n').replace(/url\(\.\/files\/opendyslexic-([a-z0-9-]+)\.woff2\)/g, (_, name: string) => `url("${new URL(FILES[name], location.href).href}")`)

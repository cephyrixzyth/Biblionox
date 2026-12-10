/**
 * Public-domain books for the demo server. Ebooks come from Standard Ebooks (dedicated to the
 * public domain, CC0); recordings from LibriVox (public domain), hosted on the Internet Archive.
 */
export interface DemoBook {
  title: string
  author: string
  kind: 'ebook' | 'audiobook'
  url?: string
  archiveId?: string
}

const se = (author: string, slug: string, file: string) => `https://standardebooks.org/ebooks/${author}/${slug}/downloads/${file}.epub?source=download`

export const DEMO_BOOKS: DemoBook[] = [
  { title: 'Pride and Prejudice', author: 'Jane Austen', kind: 'ebook', url: se('jane-austen', 'pride-and-prejudice', 'jane-austen_pride-and-prejudice') },
  { title: 'Frankenstein', author: 'Mary Shelley', kind: 'ebook', url: se('mary-shelley', 'frankenstein', 'mary-shelley_frankenstein') },
  { title: 'The Time Machine', author: 'H. G. Wells', kind: 'ebook', url: se('h-g-wells', 'the-time-machine', 'h-g-wells_the-time-machine') },
  { title: 'The Adventures of Sherlock Holmes', author: 'Arthur Conan Doyle', kind: 'ebook', url: se('arthur-conan-doyle', 'the-adventures-of-sherlock-holmes', 'arthur-conan-doyle_the-adventures-of-sherlock-holmes') },
  { title: 'Dracula', author: 'Bram Stoker', kind: 'ebook', url: se('bram-stoker', 'dracula', 'bram-stoker_dracula') },
  { title: "Alice's Adventures in Wonderland", author: 'Lewis Carroll', kind: 'ebook', url: se('lewis-carroll', 'alices-adventures-in-wonderland', 'lewis-carroll_alices-adventures-in-wonderland') },
  { title: 'The Count of Monte Cristo', author: 'Alexandre Dumas', kind: 'ebook', url: se('alexandre-dumas', 'the-count-of-monte-cristo', 'alexandre-dumas_the-count-of-monte-cristo_chapman-and-hall') },
  { title: 'Moby-Dick', author: 'Herman Melville', kind: 'ebook', url: se('herman-melville', 'moby-dick', 'herman-melville_moby-dick') },
  { title: 'The Tell-Tale Heart', author: 'Edgar Allan Poe', kind: 'audiobook', archiveId: 'tell_tale_heart_0711_librivox' },
  { title: 'The Velveteen Rabbit', author: 'Margery Williams', kind: 'audiobook', archiveId: 'velveteen_rabbit_librivox' }
]

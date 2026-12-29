/**
 * What the built-in plugins, library types and store notice say about themselves, in Spanish, by
 * the English text. Text from a plugin someone else wrote isn't here and stays as its author
 * wrote it.
 */
export const esAbout: Record<string, string> = {
  // Library types
  'Ebooks and audiobooks. Author/Series/Title folders; one folder per book.': 'Libros electrónicos y audiolibros. Carpetas Autor/Serie/Título; una carpeta por libro.',
  'Audiobooks only. Author/Series/Title folders; all audio in a folder is one book.': 'Solo audiolibros. Carpetas Autor/Serie/Título; todo el audio de una carpeta es un libro.',
  'Comics. Publisher/Series (Year)/issue files; ComicInfo.xml read and written.': 'Cómics. Archivos en Editorial/Serie (Año)/número; se lee y se escribe ComicInfo.xml.',
  'Manga. Series/volume or chapter files; right-to-left reading by default.': 'Manga. Archivos de tomos o capítulos en la carpeta de su serie; se lee de derecha a izquierda si no se indica otra cosa.',
  'Podcasts. One folder per show; each file is an episode.': 'Pódcasts. Una carpeta por programa; cada archivo es un episodio.',
  'Physical books. No folders; added by barcode, ISBN search or by hand.': 'Libros impresos. Sin carpetas; se añaden por código de barras, por ISBN o a mano.',
  'Magazines and serials. Put each PDF or EPUB under its publication folder and start its name with YYYY-MM-DD.': 'Revistas y publicaciones periódicas. Pon cada PDF o EPUB en la carpeta de su publicación y empieza su nombre por AAAA-MM-DD.',

  // Book details
  'Book details from Open Library: titles, authors, subjects, editions and covers.': 'Datos de libros de Open Library: títulos, autores, temas, ediciones y portadas.',
  'Book details and descriptions from Google Books. With an API key it also finds discounted ebooks by authors in your library for the Digital deals row.': 'Datos y descripciones de libros de Google Books. Con una clave de API también busca libros electrónicos rebajados de autores de tu biblioteca para la fila de ofertas digitales.',
  'Audiobook details from the public Audible catalogue: narrators, running time, series order and covers, with chapter times from Audnexus. No sign-in needed.': 'Datos de audiolibros del catálogo público de Audible: narradores, duración, orden de la serie y portadas, con los tiempos de los capítulos de Audnexus. No hace falta iniciar sesión.',
  'Catalogue region (us, uk, ca, au, de, fr, it, es, jp, in)': 'Región del catálogo (us, uk, ca, au, de, fr, it, es, jp, in)',
  'Fetch chapter times for the best match': 'Buscar los tiempos de los capítulos del mejor resultado',
  'Manga, manhwa and light novel details from AniList: titles in every script, staff, genres, chapter counts and covers. No sign-in needed.': 'Datos de manga, manhwa y novelas ligeras de AniList: títulos en todas las escrituras, autores, géneros, número de capítulos y portadas. No hace falta iniciar sesión.',
  'Title to use: english, romaji or native': 'Título que usar: english (inglés), romaji o native (original)',
  'Include adult titles': 'Incluir títulos para adultos',
  'Manga, manhwa and manhua details from MangaUpdates, including authors, artists, publishers and genres. No sign-in needed.': 'Datos de manga, manhwa y manhua de MangaUpdates, con autores, dibujantes, editoriales y géneros. No hace falta iniciar sesión.',
  'Western comic details from Comic Vine: series (volumes), issue numbers, cover dates, creators and story arcs. Needs a free API key from comicvine.gamespot.com/api.': 'Datos de cómics occidentales de Comic Vine: series (volúmenes), números, fechas de portada, autores y arcos argumentales. Necesita una clave de API gratuita de comicvine.gamespot.com/api.',

  // Trackers
  'Keeps your Hardcover shelves in step: status, progress, star ratings and read dates, both ways. Uses the API token from your Hardcover account settings.': 'Mantiene al día tus estanterías de Hardcover: estado, progreso, estrellas y fechas de lectura, en los dos sentidos. Usa el token de API de los ajustes de tu cuenta de Hardcover.',
  'API token (hardcover.app, Settings, API)': 'Token de API (hardcover.app, Settings, API)',
  'Sends the chapters you read to your AniList manga list (scrobbling), with status, score and dates, and reads changes made there back.': 'Envía los capítulos que lees a tu lista de manga de AniList, con estado, puntuación y fechas, y recoge los cambios hechos allí.',
  'Client ID of your AniList API client (anilist.co, Settings, Developer; redirect URL https://anilist.co/api/v2/oauth/pin)': 'Client ID de tu cliente de API de AniList (anilist.co, Settings, Developer; URL de redirección https://anilist.co/api/v2/oauth/pin)',
  'Sends the chapters you read to your MyAnimeList manga list (scrobbling), with status, score and dates, and reads changes made there back.': 'Envía los capítulos que lees a tu lista de manga de MyAnimeList, con estado, puntuación y fechas, y recoge los cambios hechos allí.',
  'Client ID of your MyAnimeList API client (myanimelist.net/apiconfig)': 'Client ID de tu cliente de API de MyAnimeList (myanimelist.net/apiconfig)',
  'Client secret (only for "web" clients)': 'Client secret (solo para clientes de tipo «web»)',
  'Sends the chapters you read to your MangaUpdates lists (scrobbling), with list and rating, and reads your lists back.': 'Envía los capítulos que lees a tus listas de MangaUpdates, con lista y valoración, y recoge lo que haya en ellas.',
  'MangaUpdates username': 'Usuario de MangaUpdates',
  'Password': 'Contraseña',
  'Sends your highlights and notes to Readwise as you make them. Uses the access token from readwise.io/access_token.': 'Envía tus subrayados y notas a Readwise a medida que los haces. Usa el token de acceso de readwise.io/access_token.',
  'Access token (readwise.io/access_token)': 'Token de acceso (readwise.io/access_token)',

  // Home's shop and free-book rows
  'Free public-domain ebooks from Project Gutenberg for the Free books row, ready to add to the library.': 'Libros electrónicos gratuitos de dominio público del Proyecto Gutenberg para la fila de libros gratis, listos para añadir a la biblioteca.',
  'What readers at Open Library looked at most this week, for the Popular right now row. Nothing about your library is sent.': 'Lo que más miraron esta semana los lectores de Open Library, para la fila Populares ahora. No se envía nada sobre tu biblioteca.',
  'Newly released, carefully produced public-domain ebooks from Standard Ebooks for the Free books row.': 'Novedades de Standard Ebooks, libros electrónicos de dominio público muy cuidados, para la fila de libros gratis.',
  'Free public-domain audiobooks read by volunteers, newest first, for the Free books row.': 'Audiolibros gratuitos de dominio público leídos por voluntarios, los más nuevos primero, para la fila de libros gratis.',
  "Apple Books' charts of best-selling and top free ebooks for the Popular right now and Free books rows, and ebook prices for authors in your library. Biblionox remembers each price, so a big drop shows up in the Digital deals row.": 'Las listas de Apple Books de los libros electrónicos más vendidos y de los gratuitos más descargados, para las filas Populares ahora y de libros gratis, y los precios de los autores de tu biblioteca. Biblionox recuerda cada precio, así que una gran bajada aparece en la fila de ofertas digitales.',
  'How many of your most-read authors to check for deals': 'Cuántos de tus autores más leídos revisar en busca de ofertas',
  'Discounted printed books by authors in your library, for the Print deals row. Needs a free eBay developer key set (App ID and Cert ID) from the eBay developer program.': 'Libros impresos rebajados de autores de tu biblioteca, para la fila de ofertas en papel. Necesita unas claves gratuitas (App ID y Cert ID) del programa para desarrolladores de eBay.',
  'App ID (Client ID)': 'App ID (Client ID)',
  'Cert ID (Client Secret)': 'Cert ID (Client Secret)',
  'How many of your most-read authors to check': 'Cuántos de tus autores más leídos revisar',
  'Condition: new, used or any': 'Estado: new (nuevo), used (usado) o any (cualquiera)',
  'Any RSS or Atom feed of book deals or free books, such as a deals newsletter or blog you follow. Paste feed addresses separated by spaces or commas. Prices and "was" prices are read from each post.': 'Cualquier canal RSS o Atom de ofertas o libros gratis, como un boletín o un blog que sigas. Pega las direcciones separadas por espacios o comas. El precio actual y el anterior se leen de cada entrada.',
  'Ebook and audiobook deal feeds': 'Canales de ofertas de libros electrónicos y audiolibros',
  'Printed book deal feeds': 'Canales de ofertas de libros impresos',
  'Free book feeds': 'Canales de libros gratis',

  // Getting books
  'Searches any indexer that offers the Torznab API for torrents.': 'Busca torrents en cualquier indexador que ofrezca la API Torznab.',
  'Searches any indexer that offers the Newznab API for Usenet NZB files.': 'Busca archivos NZB de Usenet en cualquier indexador que ofrezca la API Newznab.',
  'Indexer address (without /api)': 'Dirección del indexador (sin /api)',
  'API path': 'Ruta de la API',
  'API key': 'Clave de API',
  'API key (optional)': 'Clave de API (opcional)',
  'API token': 'Token de API',
  'API address': 'Dirección de la API',
  'Ebook categories': 'Categorías de libros electrónicos',
  'Audiobook categories': 'Categorías de audiolibros',
  'Comic categories': 'Categorías de cómics',
  'Magazine categories': 'Categorías de revistas',
  'Sends torrents to qBittorrent through its Web UI and follows them until they finish.': 'Envía torrents a qBittorrent por su interfaz web y los sigue hasta que terminan.',
  'Address (for example http://localhost:8080)': 'Dirección (por ejemplo http://localhost:8080)',
  'User name': 'Usuario',
  'Sends torrents to Transmission over its RPC interface.': 'Envía torrents a Transmission por su interfaz RPC.',
  'RPC path': 'Ruta RPC',
  'Download folder (optional, as Transmission sees it)': 'Carpeta de descargas (opcional, tal como la ve Transmission)',
  'Sends torrents to Deluge through its web interface.': 'Envía torrents a Deluge por su interfaz web.',
  'Web UI address (for example http://localhost:8112)': 'Dirección de la interfaz web (por ejemplo http://localhost:8112)',
  'Web UI password': 'Contraseña de la interfaz web',
  'Sends NZB files to SABnzbd and follows them through its queue and history.': 'Envía archivos NZB a SABnzbd y los sigue por su cola y su historial.',
  'Sends NZB files to NZBGet over its JSON-RPC interface.': 'Envía archivos NZB a NZBGet por su interfaz JSON-RPC.',
  'Searches the Soulseek network and downloads through an slskd server. One connection serves as both indexer and download client.': 'Busca en la red Soulseek y descarga con un servidor slskd. Una sola conexión sirve de indexador y de cliente de descargas.',
  'slskd address (for example http://localhost:5030)': 'Dirección de slskd (por ejemplo http://localhost:5030)',
  'slskd download folder (as slskd sees it)': 'Carpeta de descargas de slskd (tal como la ve slskd)',
  'Seconds to wait for search results': 'Segundos de espera de los resultados de búsqueda',
  'Hands torrents to Real-Debrid, then downloads the finished files into a local folder.': 'Pasa los torrents a Real-Debrid y descarga los archivos terminados en una carpeta local.',
  'Folder to save finished downloads in (on this server)': 'Carpeta donde guardar las descargas terminadas (en este servidor)',

  // Comic sources
  'Browses and downloads from the catalogues of manga source extensions installed in the extension host service. Biblionox ships no extensions and suggests no repositories.': 'Explora y descarga de los catálogos de las extensiones de fuentes de manga instaladas en el servicio de extensiones. Biblionox no incluye extensiones ni sugiere repositorios.',
  'Extension host address (for example http://extension-host:4567)': 'Dirección del servicio de extensiones (por ejemplo http://extension-host:4567)',
  'User name (when the host asks for one)': 'Usuario (si el servicio lo pide)',

  // Store import
  'Imports audiobooks you bought on Audible into your library as a personal backup. Signs in as a phone app would; your password never reaches this server.': 'Importa a tu biblioteca, como copia personal, los audiolibros que compraste en Audible. Inicia sesión como lo haría una aplicación de móvil; tu contraseña nunca llega a este servidor.',
  'Imports ebooks and audiobooks you bought on Kobo into your library as a personal backup. Links with a code, as a Kobo e-reader does; your password never reaches this server.': 'Importa a tu biblioteca, como copia personal, los libros electrónicos y audiolibros que compraste en Kobo. Se vincula con un código, como un lector Kobo; tu contraseña nunca llega a este servidor.',
  'Store import is for backing up books you bought, for your own use. It does not buy, borrow or share anything.': 'La importación de tiendas sirve para hacer copias de libros que compraste, para tu propio uso. No compra, toma prestado ni comparte nada.',
  'Removing copy protection, even from your own purchases, may be against the law where you live, and it is against the stores’ terms of use. A store can suspend an account it thinks breaks its terms.': 'Quitar la protección anticopia, incluso de tus propias compras, puede ser ilegal donde vives, y va contra las condiciones de uso de las tiendas. Una tienda puede suspender una cuenta si cree que incumple sus condiciones.',
  'This server signs in as a device of yours. Your password goes only to the store; the server keeps the device sign-in encrypted and never shares it, the keys or the files.': 'Este servidor inicia sesión como un dispositivo tuyo. Tu contraseña solo va a la tienda; el servidor guarda cifrado el acceso del dispositivo y nunca lo comparte, ni tampoco las claves ni los archivos.',
  'You are responsible for checking that this is allowed for you before you use it.': 'Es responsabilidad tuya comprobar que tienes permitido hacerlo antes de usarlo.'
}

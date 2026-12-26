// Runs before the app loads, so a light theme doesn't open on a dark page. theme.ts saves the colour.
try {
  var ground = localStorage.getItem('theme.ground')
  if (ground) document.documentElement.style.background = ground
} catch {
  // Storage can be blocked; the page then opens in the default colour.
}

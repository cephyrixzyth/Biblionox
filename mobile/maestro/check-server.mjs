// Asks the sample server where "The Keeper" was left, to prove the phone synced its position.
// Usage: node check-server.mjs <server> <min seconds>
const [server = 'http://localhost:4319', min = '150'] = process.argv.slice(2)
const login = await fetch(`${server}/api/v2/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reader', password: 'turn the page' }) })
const { token } = await login.json()
const auth = { headers: { Authorization: `Bearer ${token}` } }
const { works } = await (await fetch(`${server}/api/v2/works?q=Keeper`, auth)).json()
const work = await (await fetch(`${server}/api/v2/works/${works[0].id}`, auth)).json()
const audio = work.editions.find((e) => e.format === 'audiobook').holdings[0].id
const p = work.progress?.[audio]
console.log(`server position: ${p?.positionSec ?? 'none'} s from ${p?.device ?? 'nowhere'}`)
if (!p || p.positionSec < Number(min) || !/Biblionox for (Android|iOS)/.test(p.device ?? '')) process.exit(1)

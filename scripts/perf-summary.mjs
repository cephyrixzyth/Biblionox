// Turns the large-library timing report (server/perf) into a Markdown table for the CI job summary.
import { readFileSync } from 'node:fs'

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'))
console.log(`### ${report.works.toLocaleString('en')} books on ${report.dialect}\n`)
console.log('| Request | Median | Slowest | Budget |')
console.log('| --- | ---: | ---: | ---: |')
for (const r of report.results) console.log(`| ${r.name} | ${r.medianMs} ms | ${r.maxMs} ms | ${r.budgetMs} ms${r.medianMs > r.budgetMs ? ' ❌' : ''} |`)

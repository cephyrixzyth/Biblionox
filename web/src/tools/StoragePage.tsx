import { t, type StringKey } from '../i18n'
import { sizeText } from '../lib/sizeText'
import { href } from '../router'
import { api } from './api'
import { s } from './strings'
import { RequireSignIn, useLoad } from './ui'

interface Used {
  bytes: number
  files: number
}

interface StorageUsed {
  total: Used
  libraries: (Used & { id: string; name: string })[]
  formats: (Used & { format: string })[]
  biggest: { workId: string; title: string; bytes: number }[]
}

function Sizes({ title, rows }: { title: string; rows: (Used & { key: string; name: string })[] }) {
  return (
    <table className="tools-table">
      <caption>{title}</caption>
      <thead>
        <tr>
          <th scope="col">{s('storage.name')}</th>
          <th scope="col">{s('storage.size')}</th>
          <th scope="col">{s('storage.files')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row">{r.name}</th>
            <td>{sizeText(r.bytes)}</td>
            <td>{r.files.toLocaleString()}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** What the library's files take up on the disk, and which books take the most. */
export function StoragePage() {
  const { data, error } = useLoad(() => api<StorageUsed>('/storage'))
  return (
    <RequireSignIn>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>{s('storage.total', { size: sizeText(data.total.bytes), files: data.total.files.toLocaleString() })}</p>
          <p className="tools-muted">{s('storage.hint')}</p>
          <Sizes title={s('storage.libraries')} rows={data.libraries.map((l) => ({ ...l, key: l.id }))} />
          <Sizes title={s('storage.kinds')} rows={data.formats.map((f) => ({ ...f, key: f.format, name: t(`format.${f.format}` as StringKey) }))} />
          {data.biggest.length > 0 && (
            <table className="tools-table">
              <caption>{s('storage.biggest')}</caption>
              <tbody>
                {data.biggest.map((b) => (
                  <tr key={b.workId}>
                    <th scope="row">
                      <a href={href.work(b.workId)}>{b.title}</a>
                    </th>
                    <td>{sizeText(b.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </RequireSignIn>
  )
}

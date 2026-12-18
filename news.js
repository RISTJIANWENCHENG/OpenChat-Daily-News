import {load} from 'cheerio'
import {DatabaseSync} from 'node:sqlite'

const origin = 'https://hashfirstglobal.com'
export function parse(html) {
  const $ = load(html)
  const items = new Map()
  $('a.ticker-item').each((_, a) => {
    const path = $(a).attr('href') || ''
    const title = $(a).find('.ticker-headline').text().replace(/[\s]+/g,' ').replace(/[\[\]\\]/g,'').trim().slice(0,240)
    if (title && /^\/news\/en\/[a-z0-9-]+\/?$/i.test(path))
      items.set(origin + path.replace(/\/$/,''), title)
  })
  if (!items.size) throw Error('No headlines found')
  return [...items].map(([url,title]) => ({url,title}))
}
export async function fetchNews() {
  const res = await fetch(origin,{signal:AbortSignal.timeout(15000),redirect:'error'})
  if (!res.ok) throw Error('News HTTP ' + res.status)
  return parse(await res.text())
}
export const format = items => '**OpenChat-Bot-Daily News · HashFirstGlobal**\n\n' +
  items.map(i => '[' + i.title + '](' + i.url + ')').join('\n\n')

export function store(path) {
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE IF NOT EXISTS chats(scope TEXT PRIMARY KEY,gateway TEXT);
    CREATE TABLE IF NOT EXISTS seen(url TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS queue(id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT REFERENCES chats(scope) ON DELETE CASCADE,url TEXT,title TEXT);
    CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY,expires INTEGER);`)
  const run = (sql,...args) => db.prepare(sql).run(...args)
  return {
    accept(hash,exp) {
      run('DELETE FROM tokens WHERE expires<=unixepoch()')
      return run('INSERT OR IGNORE INTO tokens VALUES (?,?)',hash,exp).changes
    },
    subscribe(scope,gateway) {
      run('INSERT INTO chats VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET gateway=excluded.gateway',scope,gateway)
    },
    unsubscribe(scope) { run('DELETE FROM chats WHERE scope=?',scope) },
    ingest(items) {
      db.exec('BEGIN')
      try {
        const ready = db.prepare('SELECT 1 FROM seen LIMIT 1').get()
        for (const {url,title} of [...items].reverse()) {
          if (run('INSERT OR IGNORE INTO seen VALUES (?)',url).changes && ready)
            run('INSERT INTO queue(scope,url,title) SELECT scope,?,? FROM chats',url,title)
        }
        db.exec('COMMIT')
      } catch(e) { db.exec('ROLLBACK'); throw e }
    },
    async deliver(send) {
      for (const {scope,gateway} of db.prepare('SELECT * FROM chats').all()) {
        const rows = db.prepare('SELECT * FROM queue WHERE scope=? ORDER BY id LIMIT 3').all(scope)
        if (!rows.length) continue
        try {
          await send(scope,gateway,format(rows))
          run('DELETE FROM queue WHERE scope=? AND id<=?',scope,rows.at(-1).id)
        } catch { console.warn('Delivery failed, will retry') }
      }
    }
  }
}

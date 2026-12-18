import test from 'node:test'
import assert from 'node:assert/strict'
import {parse,store} from './news.js'
test('only accepts local English news and removes duplicates',()=>{
  const link = path => '<a class="ticker-item" href="'+path+'"><span class="ticker-headline">A &amp; B</span></a>'
  assert.deepEqual(parse(link('/news/en/a').repeat(2)+link('//other.com')), [{url:'https://hashfirstglobal.com/news/en/a',title:'A & B'}])
  assert.throws(()=>parse(''))
})
test('baseline, retries, deduplication and cancellation are isolated',async()=>{
  const db=store(':memory:')
  const feed=n=>Array.from({length:n},(_,i)=>({url:String(i),title:'Title'+i})).reverse()
  db.subscribe('a','g')
  db.ingest(feed(1))
  db.subscribe('b','g')
  db.ingest(feed(2))
  const received=[]
  await db.deliver(async (s,g,t)=>{if(s==='a')throw Error();received.push([s,t])})
  db.ingest(feed(2))
  await db.deliver(async (s,g,t)=>received.push([s,t]))
  db.ingest(feed(3))
  db.unsubscribe('a')
  await db.deliver(async (s,g,t)=>received.push([s,t]))
  assert.deepEqual(received.map(x=>x[0]),['b','a','b'])
  assert.ok(received.every(x=>!x[1].includes('Title0')))
  assert.equal(db.accept('token',2000000000),1)
  assert.equal(db.accept('token',2000000000),0)
})

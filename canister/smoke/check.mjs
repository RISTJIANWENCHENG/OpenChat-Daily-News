import {PocketIc,PocketIcServer} from '@dfinity/pic'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const server=await PocketIcServer.start()
const pic=await PocketIc.create(server.getUrl())
try {
const wasm='../target/wasm32-unknown-unknown/release/daily_news.wasm'
const idlFactory=({IDL:I})=>{
 const blob=I.Vec(I.Nat8),headers=I.Vec(I.Tuple(I.Text,I.Text))
 const out=I.Record({status:I.Nat,headers:I.Vec(I.Record({name:I.Text,value:I.Text})),body:blob})
 return I.Service({
 status:I.Func([],[I.Opt(I.Principal),I.Nat64,I.Nat64],['query']),
 bind_bot:I.Func([I.Principal],[],[]),
 transform:I.Func([I.Record({response:out,context:blob})],[out],['query']),
 http_request:I.Func([I.Record({method:I.Text,url:I.Text,headers,body:blob})],[I.Record({status_code:I.Nat16,body:blob,upgrade:I.Opt(I.Bool)})],['query'])
 })}
const {actor,canisterId}=await pic.setupCanister({wasm,idlFactory})
const req={url:'/bot_definition',method:'GET',headers:[],body:[]}
const def=await actor.http_request(req)
assert.equal(def.status_code,200)
console.log(JSON.parse(Buffer.from(def.body)).commands.map(c=>c.name))
assert.deepEqual((await actor.http_request({...req,url:'/execute_command',method:'POST'})).upgrade,[true])
const feed=await actor.transform({context:[],response:{status:200n,headers:[],body:process.argv[2] ? fs.readFileSync(process.argv[2]) : Buffer.from('<a class="ticker-item" href="/news/en/test"><span class="ticker-headline">A &amp; B</span></a>')}})
const items=JSON.parse(Buffer.from(feed.body))
assert(items.length>0)
console.log('Parsed',items.length)
await actor.bind_bot(canisterId)
await pic.upgradeCanister({wasm,canisterId})
assert.equal((await actor.status())[0][0].toText(),canisterId.toText())
console.log('Upgrade passed')
}finally{await pic.tearDown();await server.stop()}

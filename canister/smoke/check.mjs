import {generateKeyPairSync,sign} from "node:crypto"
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
 http_request_update:I.Func([I.Record({method:I.Text,url:I.Text,headers,body:blob})],[I.Record({status_code:I.Nat16,body:blob})],[]),
 http_request:I.Func([I.Record({method:I.Text,url:I.Text,headers,body:blob})],[I.Record({status_code:I.Nat16,body:blob,upgrade:I.Opt(I.Bool)})],['query'])
 })}
const {actor,canisterId}=await pic.setupCanister({wasm:process.env.PREVIOUS_WASM || wasm,idlFactory})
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
const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url')
const id=canisterId.toText()
const claims={exp:4102444800,claim_type:'BotActionByCommand',bot:id,bot_api_gateway:id,
 scope:{Chat:{chat:{Channel:[id,1]},message_id:123}},granted_permissions:{},
 command:{name:'unsubscribe',args:[],initiator:id}}
const input=encode({alg:'ES256',typ:'JWT'})+'.'+encode(claims)
const signature=sign('sha256',Buffer.from(input),{key:privateKey,dsaEncoding:'ieee-p1363'})
const post=()=>actor.http_request_update({...req,method:'POST',url:'/execute_command',
 headers:[['x-oc-jwt',input+'.'+signature.toString('base64url')]]})
const denied=await post()
assert.equal(denied.status_code,400)
assert.doesNotMatch(Buffer.from(denied.body).toString(),/public key invalid|PEM error/i)
// Substitute only the public key bytes in an in-memory PocketIC copy.
const local=fs.readFileSync(wasm)
const original=fs.readFileSync('../openchat.pub','utf8').trim()
const offset=local.indexOf(original)
assert(offset>=0)
const replacement=publicKey.export({type:'spki',format:'pem'}).trim()
assert.equal(replacement.length,original.length)
local.write(replacement,offset)
await pic.upgradeCanister({wasm:local,canisterId})
const ok=await post()
assert.equal(ok.status_code,200,Buffer.from(ok.body).toString())
assert.match(Buffer.from(ok.body).toString(),/stopped/)
console.log('Signature checks passed')
}finally{await pic.tearDown();await server.stop()}

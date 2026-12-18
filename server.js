import {createServer} from 'node:http'
import {createHash,verify} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {ActionScope,BotClientFactory} from '@open-ic/openchat-botclient-ts'
import {store,fetchNews,format} from './news.js'

const permissions = {message:1}
const definition = {
  description:'OpenChat-Bot-Daily News brings English headlines from HashFirstGlobal.com to your chat. Use /subscribe to start.',
  autonomous_config:{permissions},
  commands:Object.entries({news:'Show the latest headlines',subscribe:'Start news in this chat',unsubscribe:'Stop news in this chat'})
    .map(([name,description]) => ({name,description,permissions,params:[],direct_messages:false,
      default_role:name==='news'?'Participant':'Admin'}))
}
const env = process.env
const key = readFileSync(env.OC_PUBLIC_FILE,'utf8')
const factory = new BotClientFactory({icHost:'https://icp-api.io',openchatPublicKey:key,
  identityPrivateKey:readFileSync(env.IDENTITY_FILE,'utf8'),
  openStorageCanisterId:env.STORAGE_INDEX_CANISTER,autoFetchOgPreviews:false})
const db = store(env.DB_PATH || 'news.sqlite')
let current = []
async function send(client,message) {
  const result = await client.sendMessage(message)
  if (result.kind !== 'success') throw Error('Rejected')
}
async function poll() {
  try {
    const items = await fetchNews()
    db.ingest(items)
    current = items
  } catch(e) { console.error('Feed unavailable',e.message) }
  try {
    await db.deliver(async (scope,gateway,text) => {
      const client = factory.createClientInAutonomouseContext(ActionScope.fromString(scope),gateway)
      await send(client,(await client.createTextMessage(text)).setBlockLevelMarkdown(true))
    })
  } finally { setTimeout(poll,60000) }
}
if (process.env.NODE_ENV !== "test") poll()
createServer(async (req,res) => {
  res.setHeader('Access-Control-Allow-Origin','*')
  res.setHeader('Access-Control-Allow-Headers','Content-Type, X-OC-JWT')
  res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS')
  res.setHeader('Content-Type','application/json')
  const reply = (code,data={}) => {
    res.statusCode = code
    res.end(JSON.stringify(data,(_,v)=>typeof v==='bigint'?JSON.rawJSON(String(v)):v))
  }
  if (req.method==='OPTIONS') return reply(204)
  if (req.method==='GET' && ['/','/bot_definition'].includes(req.url)) return reply(200,definition)
  if (req.method!=='POST' || req.url!=='/execute_command') return reply(404)
  try {
    const token = req.headers['x-oc-jwt']
    const [header,payload,sig] = token.split('.')
    const body = header+'.'+payload
    if (!verify('sha256',Buffer.from(body),{key,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url'))) return reply(401)
    const client = factory.createClientFromCommandJwt(token)
    const claims = JSON.parse(Buffer.from(payload,'base64url'))
    const name = client.commandName
    if (!env.BOT_ID || claims.bot!==env.BOT_ID || !Number.isSafeInteger(claims.exp) ||
      !claims.bot_api_gateway || !client.chatId || client.chatId.isDirectChat() ||
      !definition.commands.some(c=>c.name===name)) return reply(403)
    if (!db.accept(createHash('sha256').update(body).digest('hex'),claims.exp)) return reply(409)
    const scope = client.scope.toString()
    let text
    if (name==='subscribe') {
      db.subscribe(scope,claims.bot_api_gateway)
      text='OpenChat-Bot-Daily News enabled. Use /unsubscribe to stop.'
    } else if (name==='unsubscribe') {
      db.unsubscribe(scope)
      text='OpenChat-Bot-Daily News stopped.'
    } else text=current.length?format(current.slice(0,3)):'Headlines temporarily unavailable.'
    const msg = (await client.createTextMessage(text)).setBlockLevelMarkdown(true)
    reply(200,{message:msg.toResponse()})
    if (process.env.NODE_ENV !== "test") send(client,msg).catch(()=>console.warn('Command reply failed'))
  } catch { if (!res.headersSent) reply(400) }
}).listen(Number(env.PORT||3000))

use async_trait::async_trait;
use candid::Principal;
use ic_cdk::api::management_canister::http_request as net;
use ic_cdk::{init, post_upgrade, pre_upgrade, query, update};
use oc_bots_sdk::{
    api::{command::*, definition::*},
    oc_api::{
        actions::{ActionArgsBuilder, send_message},
        client::Client,
    },
    types::{
        ActionScope, AutonomousContext, BotCommandContext, BotCommandScope, BotPermissions,
        CanisterId, Chat, ChatRole, MessageContentInitial,
    },
};
use oc_bots_sdk_canister::{
    CanisterRuntime, HttpMethod, HttpRequest, HttpResponse, HttpRouter, OPENCHAT_CLIENT_FACTORY,
    env, http_command_handler,
};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    time::Duration,
};

const BRAND: &str = "OpenChat-Bot-Daily News";
const KEY: &str = include_str!("../openchat.pub");
type Article = (String, String);
#[derive(Default, Serialize, Deserialize)]
struct State {
    bot: Option<Principal>,
    latest: Vec<Article>,
    seen: VecDeque<String>,
    chats: HashMap<Chat, (CanisterId, VecDeque<Article>)>,
    used: VecDeque<(u64, String)>,
    last_success: u64,
}
thread_local! {static STATE:RefCell<State>=RefCell::default();}
fn edit<T>(f: impl FnOnce(&mut State) -> T) -> T {
    STATE.with_borrow_mut(f)
}
fn parse(html: &str) -> Vec<Article> {
    let mut out = vec![];
    for card in html.split("class=\"ticker-item\" href=\"/news/en/").skip(1) {
        let Some((slug, rest)) = card.split_once('"') else {
            continue;
        };
        if slug.is_empty()
            || slug.len() > 260
            || !slug.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        {
            continue;
        }
        let Some((_, t)) = rest
            .split("</a>")
            .next()
            .unwrap()
            .split_once("class=\"ticker-headline\">")
        else {
            continue;
        };
        let title: String = html_escape::decode_html_entities(t.split('<').next().unwrap())
            .chars()
            .filter(|c| !c.is_control() && !matches!(c, '[' | ']' | '\\'))
            .take(200)
            .collect();
        if !title.trim().is_empty() && !out.iter().any(|(s, _): &Article| s == slug) {
            out.push((slug.into(), title));
        }
        if out.len() == 30 {
            break;
        }
    }
    out
}
fn render(items: &[Article]) -> String {
    let mut text = format!("**{BRAND} · HashFirstGlobal**");
    for (slug, title) in items.iter().take(3) {
        text.push_str(&format!(
            "\n\n[{title}](https://hashfirstglobal.com/news/en/{slug})"
        ))
    }
    text
}
impl State {
    fn ingest(&mut self, items: Vec<Article>) {
        if items.is_empty() {
            return;
        }
        for item in items.iter().rev() {
            if self.seen.contains(&item.0) {
                continue;
            }
            if !self.latest.is_empty() {
                for (_, queue) in self.chats.values_mut() {
                    if queue.len() == 30 {
                        queue.pop_front();
                    }
                    queue.push_back(item.clone());
                }
            }
            self.seen.push_back(item.0.clone());
            if self.seen.len() > 512 {
                self.seen.pop_front();
            }
        }
        self.latest = items;
    }
}
#[query]
fn transform(args: net::TransformArgs) -> net::HttpResponse {
    let mut res = args.response;
    res.headers.clear();
    res.body = serde_json::to_vec(&parse(&String::from_utf8_lossy(&res.body))).unwrap();
    res
}
async fn refresh() {
    let request = net::CanisterHttpRequestArgument {
        url: "https://hashfirstglobal.com/".into(),
        method: net::HttpMethod::GET,
        max_response_bytes: Some(262144),
        headers: vec![],
        body: None,
        transform: Some(net::TransformContext::from_name("transform".into(), vec![])),
    };
    if let Ok((res,)) = net::http_request(request, 5_000_000_000).await {
        if res.status == candid::Nat::from(200u16) {
            if let Ok(items) = serde_json::from_slice::<Vec<Article>>(&res.body) {
                if !items.is_empty() {
                    edit(|s| {
                        s.ingest(items);
                        s.last_success = env::now()
                    });
                }
            }
        }
    }
    let chats = edit(|s| s.chats.keys().copied().collect::<Vec<_>>());
    for chat in chats {
        let Some((api_gateway, items)) = edit(|s| {
            s.chats
                .get(&chat)
                .map(|(g, q)| (*g, q.iter().take(3).cloned().collect::<Vec<_>>()))
        }) else {
            continue;
        };
        if items.is_empty() {
            continue;
        }
        let ctx = AutonomousContext {
            api_gateway,
            scope: ActionScope::Chat(chat),
        };
        let result = OPENCHAT_CLIENT_FACTORY
            .build(ctx)
            .send_message(MessageContentInitial::from_text(render(&items)))
            .with_block_level_markdown(true)
            .execute_async()
            .await;
        if matches!(result, Ok(send_message::Response::Success(_))) {
            edit(|s| {
                if let Some((_, q)) = s.chats.get_mut(&chat) {
                    if q.iter().take(items.len()).eq(items.iter()) {
                        q.drain(..items.len());
                    }
                }
            });
        }
    }
}
fn schedule() {
    ic_cdk_timers::set_timer_interval(Duration::from_secs(900), || {
        if edit(|s| !s.chats.is_empty()) {
            trigger()
        }
    });
}
#[init]
fn init() {
    schedule()
}
#[pre_upgrade]
fn save() {
    let bytes = edit(|s| rmp_serde::to_vec_named(s).unwrap());
    ic_cdk::storage::stable_save((bytes,)).unwrap()
}
#[post_upgrade]
fn restore() {
    let (bytes,): (Vec<u8>,) = ic_cdk::storage::stable_restore().unwrap();
    edit(|s| *s = rmp_serde::from_slice(&bytes).unwrap());
    schedule()
}
#[update]
fn bind_bot(id: Principal) {
    assert!(ic_cdk::api::is_controller(&ic_cdk::caller()));
    edit(|s| {
        assert!(s.bot.is_none() || s.bot == Some(id));
        s.bot = Some(id)
    });
}
#[query]
fn status() -> (Option<Principal>, u64, u64) {
    edit(|s| (s.bot, s.chats.len() as u64, s.last_success))
}
struct Handler(BotCommandDefinition);
#[async_trait]
impl CommandHandler<CanisterRuntime> for Handler {
    fn definition(&self) -> &BotCommandDefinition {
        &self.0
    }
    async fn execute(
        &self,
        client: Client<CanisterRuntime, BotCommandContext>,
    ) -> Result<SuccessResult, String> {
        let c = client.context();
        let BotCommandScope::Chat(scope) = &c.scope else {
            return Err("Chat required".into());
        };
        let chat = scope.chat;
        if matches!(chat, Chat::Direct(_)) {
            return Err("Group or channel required".into());
        }
        let id = c.scope.message_id().ok_or("Missing message ID")?;
        let now = env::now();
        let (text, start) = edit(|s| -> Result<_, String> {
            if s.bot != Some(c.bot_id.into()) {
                return Err("Bot ID mismatch".into());
            }
            let token = c.jwt.split('.').nth(1).ok_or("Invalid token")?.to_owned();
            s.used.retain(|(t, _)| now.saturating_sub(*t) < 3_600_000);
            if s.used.len() >= 2000 || s.used.iter().any(|(_, v)| v == &token) {
                return Err("Duplicate or rate limited".into());
            }
            s.used.push_back((now, token));
            let stale = now.saturating_sub(s.last_success) > 900_000;
            let reply = match self.0.name.as_str() {
                "subscribe" => {
                    if s.chats.len() >= 100 && !s.chats.contains_key(&chat) {
                        return Err("Subscription limit reached".into());
                    }
                    s.chats
                        .entry(chat)
                        .or_insert((c.api_gateway, VecDeque::new()))
                        .0 = c.api_gateway;
                    format!("{BRAND} enabled. Use /unsubscribe to stop.")
                }
                "unsubscribe" => {
                    s.chats.remove(&chat);
                    format!("{BRAND} stopped.")
                }
                _ if s.latest.is_empty() => "Fetching headlines. Run /news again shortly.".into(),
                _ => render(&s.latest),
            };
            Ok((reply, stale && self.0.name != "unsubscribe"))
        })?;
        if start {
            trigger()
        }
        Ok(
            EphemeralMessageBuilder::new(MessageContentInitial::from_text(text), id)
                .build()
                .into(),
        )
    }
}
thread_local! {static NEXT:std::cell::Cell<u64>=const{std::cell::Cell::new(0)};}
fn trigger() {
    let time = env::now();
    if time >= NEXT.get() {
        NEXT.set(time + 900_000);
        ic_cdk::spawn(refresh());
    }
}
fn commands() -> CommandHandlerRegistry<CanisterRuntime> {
    let mut registry = CommandHandlerRegistry::new(OPENCHAT_CLIENT_FACTORY.clone());
    for (name, desc) in [
        ("news", "Show latest headlines"),
        ("subscribe", "Start news here"),
        ("unsubscribe", "Stop news here"),
    ] {
        registry = registry.register(Handler(BotCommandDefinition {
            name: name.into(),
            description: Some(desc.into()),
            placeholder: None,
            params: vec![],
            permissions: BotPermissions::default(),
            default_role: Some(if name == "news" {
                ChatRole::Participant
            } else {
                ChatRole::Admin
            }),
            direct_messages: Some(false),
        }));
    }
    registry
}
async fn definition(_: HttpRequest) -> HttpResponse {
    HttpResponse::json(
        200,
        &BotDefinition {
            description: format!(
                "{BRAND} delivers English headlines from HashFirstGlobal.com. Use /subscribe to start."
            ),
            commands: commands().definitions(),
            autonomous_config: Some(AutonomousConfig {
                permissions: BotPermissions::text_only(),
            }),
            default_subscriptions: None,
            restricted_locations: None,
            mini_apps: vec![],
        },
    )
}
async fn execute(req: HttpRequest) -> HttpResponse {
    http_command_handler::execute(req, &commands(), KEY.trim(), env::now()).await
}
fn router() -> HttpRouter {
    HttpRouter::default()
        .route("/execute_command", HttpMethod::POST, execute)
        .fallback(definition)
}
#[query]
async fn http_request(
    req: ic_http_certification::HttpRequest,
) -> ic_http_certification::HttpResponse {
    router().handle(req, true).await
}
#[update]
async fn http_request_update(
    req: ic_http_certification::HttpRequest,
) -> ic_http_certification::HttpResponse {
    router().handle(req, false).await
}

#[update]
fn warmup() {
    assert!(ic_cdk::api::is_controller(&ic_cdk::caller()));
    assert!(edit(|s| s.chats.is_empty()));
    trigger();
}

#[query]
fn headlines() -> String {
    edit(|s| render(&s.latest))
}

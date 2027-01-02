use crate::{Access, Api, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use reqwest::blocking::Client;
use serde_json::Value;
use sha1::Sha1;
use std::{
    collections::BTreeMap as Map,
    time::{Duration, Instant},
};
use tiny_http::{Header, Request, Response, Server};
use url::form_urlencoded;
const ROOT: &str = "https://www.flickr.com/services/oauth/";
fn nonce() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
pub(crate) fn decode(s: &str) -> Map<String, String> {
    form_urlencoded::parse(s.as_bytes()).into_owned().collect()
}
fn pct(s: &str) -> String {
    let mut out = String::new();
    for x in s.bytes() {
        if x.is_ascii_alphanumeric() || b"-._~".contains(&x) {
            out.push(x as char)
        } else {
            out.push_str(&format!("%{x:02X}"))
        }
    }
    out
}
fn sign(
    verb: &str,
    url: &str,
    p: &Map<String, String>,
    secret: &str,
    token_secret: &str,
) -> String {
    let mut pairs: Vec<_> = p.iter().map(|(k, v)| (pct(k), pct(v))).collect();
    pairs.sort();
    let query = pairs
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&");
    let mut mac =
        Hmac::<Sha1>::new_from_slice(format!("{}&{}", pct(secret), pct(token_secret)).as_bytes())
            .unwrap();
    mac.update(format!("{verb}&{}&{}", pct(url), pct(&query)).as_bytes());
    STANDARD.encode(mac.finalize().into_bytes())
}
pub(crate) struct Credentials {
    pub(crate) key: String,
    secret: String,
    token: String,
    token_secret: String,
}
impl Credentials {
    pub(crate) fn signed(
        &self,
        url: &str,
        write: bool,
        args: &[(&str, &str)],
    ) -> Map<String, String> {
        let mut p: Map<String, String> = args
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        p.insert("oauth_consumer_key".into(), self.key.clone());
        p.insert("oauth_nonce".into(), nonce());
        p.insert(
            "oauth_timestamp".into(),
            chrono::Utc::now().timestamp().to_string(),
        );
        p.insert("oauth_signature_method".into(), "HMAC-SHA1".into());
        p.insert("oauth_version".into(), "1.0".into());
        if !self.token.is_empty() {
            p.insert("oauth_token".into(), self.token.clone());
        }
        let sig = sign(
            if write { "POST" } else { "GET" },
            url,
            &p,
            &self.secret,
            &self.token_secret,
        );
        p.insert("oauth_signature".into(), sig);
        p
    }
    pub(crate) fn request(
        &self,
        http: &Client,
        url: &str,
        write: bool,
        args: &[(&str, &str)],
    ) -> Result<String> {
        let p = self.signed(url, write, args);
        let req = if write {
            http.post(url).form(&p)
        } else {
            http.get(url).query(&p)
        };
        let response = req
            .send()
            .map_err(|_| "連線失敗或逾時。請先核對遠端結果，勿重複寫入。")?;
        if !response.status().is_success() {
            return Err(format!(
                "Flickr HTTP {}。若為 429，請稍後再試。",
                response.status().as_u16()
            ));
        }
        response.text().map_err(|_| "無法讀取回應".into())
    }
    fn exchange(
        &mut self,
        http: &Client,
        stage: &str,
        field: &str,
        val: &str,
    ) -> Result<Map<String, String>> {
        let p = decode(&self.request(http, &format!("{ROOT}{stage}"), false, &[(field, val)])?);
        self.token = p
            .get("oauth_token")
            .filter(|v| !v.is_empty())
            .ok_or("Flickr 未核發權杖")?
            .clone();
        self.token_secret = p
            .get("oauth_token_secret")
            .filter(|v| !v.is_empty())
            .ok_or("未取得授權密鑰")?
            .clone();
        Ok(p)
    }
}
fn hdr(n: &str, v: &str) -> Header {
    Header::from_bytes(n.as_bytes(), v.as_bytes()).unwrap()
}
use crate::locale::label;
fn reply(r: Request, msg: &str, redirect: Option<&str>) {
    let lang = crate::locale::language();
    let key_link = label("keyLink");
    let notice_o_auth = label("noticeOAuth");
    let form= format!("<!doctype html><html lang={lang}><meta charset=utf-8><meta name=viewport content='width=device-width, initial-scale=1'><title>tzKflickrmanager</title><style>body{{background:#eff3f2;color:#183739;font:16px/1.7 system-ui;margin:8vh auto;padding:20px;max-width:500px}}main{{background:white;padding:32px;border-radius:18px;box-shadow:0 8px 45px #142d3810}}label{{display:block;margin:15px 0}}input{{display:block;width:100%;padding:10px;box-sizing:border-box;border:1px solid #94a9ae;border-radius:6px}}button{{background:#105c4d;color:white;padding:12px 24px;border-radius:9px;border:0;font-size:16px}}a{{color:#105c4d}}small{{display:block;color:#516a70;font-size:12px;margin-top:20px}}</style><main><b>tzKflickrmanager</b>　<a rel=noreferrer target=_blank href='https://www.flickr.com/services/apps/by/me'>{key_link}</a>{msg}<small>{notice_o_auth}<br>This product uses the Flickr API but is not endorsed or certified by SmugMug, Inc.</small></main></html>");
    let mut resp=Response::from_string(form).with_header(hdr("Content-Type","text/html; charset=utf-8")).with_header(hdr("Cache-Control","no-store")).with_header(hdr("Referrer-Policy","same-origin")).with_header(hdr("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"));
    if let Some(url) = redirect {
        resp = resp.with_status_code(303).with_header(hdr("Location", url));
    }
    let _ = r.respond(resp);
}
fn header<'a>(req: &'a Request, key: &'static str) -> &'a str {
    req.headers()
        .iter()
        .find(|h| h.field.equiv(key))
        .map(|h| h.value.as_str())
        .unwrap_or("")
}
pub fn login(access: Access, launch: impl FnOnce(&str) -> Result<()>) -> Result<Api> {
    authenticate(access, false, false, None, launch)
}
const VAULT_ERR: &str = "無法存取系統憑證庫。請檢查鑰匙圈或 Windows 認證管理員的權限。";
fn vault() -> Result<keyring::Entry> {
    if !cfg!(any(target_os = "macos", windows)) {
        return Err("此平台未設定系統憑證庫。".into());
    }
    keyring::Entry::new("local.personal.albumindex.flickr", "api-key-pair")
        .map_err(|_| VAULT_ERR.into())
}
fn stored() -> Result<Option<(String, String)>> {
    match vault()?.get_password() {
        Ok(value) => serde_json::from_str(&value)
            .map(Some)
            .map_err(|_| "金鑰格式異常，請變更金鑰。".into()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(VAULT_ERR.into()),
    }
}
pub fn key_saved() -> Result<bool> {
    Ok(stored()?.is_some())
}
pub fn forget_key() -> Result<()> {
    match vault()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(VAULT_ERR.into()),
    }
}
pub fn desktop_login(
    access: Access,
    change: bool,
    current: Option<&Api>,
    launch: impl FnOnce(&str) -> Result<()>,
) -> Result<Api> {
    authenticate(access, true, change, current, launch)
}
fn authenticate(
    access: Access,
    persist: bool,
    change: bool,
    current: Option<&Api>,
    launch: impl FnOnce(&str) -> Result<()>,
) -> Result<Api> {
    let mut saved = if persist && !change { stored()? } else { None };
    let remember = persist && saved.is_none();
    let policy = if persist {
        label("storePolicy")
    } else {
        label("probePolicy")
    };
    let bad_saved = label("badSaved");
    let connect_title = label("connectTitle");
    let scope_label = label("scopeLabel");
    let key_warning = label("keyWarning");
    let authorize = label("authorize");
    let bad_keys = label("badKeys");
    let authorized = label("authorized");
    let close_tab = label("closeTab");
    let failed_auth = label("failedAuth");
    let return_to_app = label("returnToApp");
    let srv = Server::http("127.0.0.1:0").map_err(|_| "無法開啟本機連線")?;
    let addr = srv.server_addr().to_string();
    let origin = format!("http://{addr}");
    let entry = format!("/setup-{}", nonce());
    let cb = format!("/return-{}", nonce());
    let csrf = nonce();
    let (mode, mode_label) = match access {
        Access::Read => ("read", label("scopeRead")),
        Access::Write => ("write", label("scopeWrite")),
        Access::Delete => ("delete", label("scopeDelete")),
    };
    let http = Client::builder()
        .user_agent("tzKflickrmanager/0.4 macOS-Windows")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(32))
        .build()
        .map_err(|_| "連線初始化失敗")?;
    launch(&format!("{origin}{entry}"))?;
    let t = Instant::now();
    let mut pending: Option<Credentials> = None;
    while t.elapsed() < Duration::from_secs(420) {
        let Some(mut r) = srv
            .recv_timeout(Duration::from_millis(500))
            .map_err(|_| "回呼中斷")?
        else {
            continue;
        };
        if header(&r, "Host") != addr {
            let _ = r.respond(Response::empty(403));
            continue;
        }
        let parts = r.url().to_owned();
        let (path, params) = parts.split_once('?').unwrap_or((&parts, ""));
        match (r.method().as_str(),path) {
 ("GET",p) if p==entry && pending.is_none() && saved.is_some()=>{
    let (key,secret)=saved.take().ok_or(VAULT_ERR)?;
    let mut c=Credentials{key,secret,token:String::new(),token_secret:String::new()};
    match c.exchange(&http,"request_token","oauth_callback",&format!("{origin}{cb}")){
        Ok(data) if data.get("oauth_callback_confirmed").is_some_and(|s|s=="true")=>{
            let dest=format!("{ROOT}authorize?oauth_token={}&perms={mode}",pct(&c.token));pending=Some(c);reply(r,"",Some(&dest))
        },
        _=>{reply(r,&format!("<p>{bad_saved}</p>"),None);return Err("連線失敗，請檢查網路或從「金鑰管理」變更金鑰。".into())}
    }
 }
 ("GET",p) if p==entry && pending.is_none()=>reply(r,&format!("<h2>{connect_title}</h2><p>{scope_label}{mode_label}{key_warning}{policy}</p><form action='/start' autocomplete='off' method='post'><input type=hidden name=csrf value='{csrf}'><label>API Key<input type=password name=key required autocomplete=off></label><label>API Secret<input type=password name=secret required autocomplete=off></label><button>{authorize}</button></form>"),None),
 ("POST","/start") if saved.is_none() && pending.is_none() && header(&r,"Origin")==origin && header(&r,"Content-Type").starts_with("application/x-www-form-urlencoded")&& r.body_length().is_some_and(|n|n>0&&n<1024)=>{
 let mut body=String::new();r.as_reader().read_to_string(&mut body).map_err(|_|"表單讀取失敗")?;
 let mut fields=decode(&body);
 if fields.remove("csrf")!=Some(csrf.clone()){let _=r.respond(Response::empty(403));continue}
 let mut c=Credentials{key:fields.remove("key").unwrap_or_default().trim().into(),secret:fields.remove("secret").unwrap_or_default().trim().into(),token:String::new(),token_secret:String::new()};
 match c.exchange(&http,"request_token","oauth_callback",&format!("{origin}{cb}")){
 Ok(data) if data.get("oauth_callback_confirmed").is_some_and(|s|s=="true")=>{
 let dest=format!("{ROOT}authorize?oauth_token={}&perms={mode}",pct(&c.token));pending=Some(c);reply(r,"",Some(&dest))},
 _=>{reply(r,&format!("<p>{bad_keys}</p>"),None);return Err("請求權杖失敗".into())}
 }
 }
 ("GET",p) if p==cb && pending.is_some()=>{
 let args=decode(params);
 if args.get("oauth_token")!=pending.as_ref().map(|c|&c.token)||args.get("oauth_verifier").is_none_or(String::is_empty){let _=r.respond(Response::empty(403));continue}
 let mut c=pending.take().unwrap();
 let result=(||{
 let data=c.exchange(&http,"access_token","oauth_verifier",&args["oauth_verifier"])?;
 let user=data.get("user_nsid").ok_or("缺少使用者識別")?.clone();
 let mut api=Api{http,c,user,access:Access::Read,calls:0,bins:None};
 let info=api.get("flickr.auth.oauth.checkToken",&[])?;
 let grant=&info["oauth"];let value=&grant["perms"];
 let scope=value.as_str().or_else(||value["_content"].as_str()).unwrap_or("");
 if grant["user"]["nsid"]!=Value::String(api.user.clone())||scope!=mode{return Err("授權範圍或帳號不符".into())}
 if current.is_some_and(|other|!other.same_account(&api)){return Err("切換權限或金鑰必須使用同一帳號，原金鑰未變更。".into())}
 if remember{
    let pair=serde_json::to_string(&(&api.c.key,&api.c.secret)).map_err(|_|VAULT_ERR)?;
    vault()?.set_password(&pair).map_err(|_|VAULT_ERR)?;
 }
 api.access=access;Ok(api)
 })();
 reply(r,&if result.is_ok(){format!("<h2>{authorized}</h2><p>{close_tab}</p>")}else{format!("<h2>{failed_auth}</h2><p>{return_to_app}</p>")},None);
 return result
 }
 _=>{let _=r.respond(Response::empty(404));}
 }
    }
    Err("授權逾時，請重新連線".into())
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "requires an unlocked native credential store"]
    fn native_store_round_trip() {
        let service = format!("local.personal.albumindex.test.{}", super::nonce());
        let entry = || keyring::Entry::new(&service, "test-only").unwrap();
        assert!(matches!(
            entry().get_password(),
            Err(keyring::Error::NoEntry)
        ));
        for pair in [("example", "one"), ("example", "two")] {
            let v = serde_json::to_string(&pair).unwrap();
            entry().set_password(&v).unwrap();
            assert_eq!(entry().get_password().unwrap(), v);
        }
        entry().delete_credential().unwrap();
        assert!(matches!(
            entry().get_password(),
            Err(keyring::Error::NoEntry)
        ));
    }
}

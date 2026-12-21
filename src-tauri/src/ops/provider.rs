//! OpenAI-compatible Chat Completions for commit messages only.
mod keychain;
use crate::repo::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
};
use tauri::Url;

const BAD_URL: &str =
    "请填写 HTTPS 接口地址，不含账号、密钥、查询参数或片段。HTTP 只允许本机回环地址。";
const NETWORK: &str = "无法连接模型服务或已超时。请检查接口地址、证书和网络，原草稿已保留。";
const RESPONSE: &str = "模型服务没有返回有效的消息，请检查是否支持 OpenAI Chat Completions。";
const LIMIT: usize = 256 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CommitModel {
    pub enabled: bool,
    pub endpoint: String,
    pub model: String,
}

fn looks_like_key(s: &str) -> bool {
    let low = s.to_ascii_lowercase();
    ["sk-", "glpat-", "ghp_", "github_pat_", "bearer "]
        .iter()
        .any(|p| low.starts_with(p))
}

fn endpoint(base: &str) -> Result<String> {
    if base.len() > 1024
        || !base.starts_with("https://") && !base.starts_with("http://")
        || !base
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._:/-[]".contains(&c))
        || base
            .split('/')
            .any(|s| matches!(s, "." | "..") || looks_like_key(s))
    {
        return Err(BAD_URL.into());
    }
    let url = Url::parse(base).map_err(|_| BAD_URL)?;
    if !url.has_host()
        || url.port() == Some(0)
        || url.scheme() == "http" && !matches!(url.host_str(), Some("127.0.0.1" | "[::1]"))
    {
        return Err(BAD_URL.into());
    }
    let address = url.as_str().trim_end_matches('/');
    let full = if url.path() == "/" {
        format!("{address}/v1/chat/completions")
    } else if address.ends_with("/chat/completions") {
        address.to_owned()
    } else {
        format!("{address}/chat/completions")
    };
    if full.len() > 1024 {
        return Err(BAD_URL.into());
    }
    Ok(full)
}

fn check_key(key: &str) -> Result<()> {
    if key.is_empty()
        || key.len() > 4096
        || !key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._~+/=:-".contains(&c))
    {
        return Err("API Key 格式无效，请只填写密钥，不要加 Bearer 前缀。".into());
    }
    Ok(())
}

pub fn configure(base: &str, model: &str, key: &str) -> Result<CommitModel> {
    let service = CommitModel {
        enabled: true,
        endpoint: endpoint(base.trim())?,
        model: model.trim().into(),
    };
    service.validate()?;
    let key = key.trim();
    if service.local() {
        if !key.is_empty() {
            return Err("本机 HTTP 接口仅支持免密访问。".into());
        }
    } else if !key.is_empty() {
        check_key(key)?;
        keychain::store(&service.endpoint, key)?;
    } else {
        check_key(&keychain::load(&service.endpoint)?)?;
    }
    Ok(service)
}

impl CommitModel {
    fn local(&self) -> bool {
        self.endpoint.starts_with("http://")
    }
    pub fn validate(&self) -> Result<()> {
        if endpoint(&self.endpoint)? != self.endpoint {
            return Err(BAD_URL.into());
        }
        let id = &self.model;
        if id.is_empty()
            || id.len() > 160
            || !id.as_bytes()[0].is_ascii_alphanumeric()
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._:/-".contains(&c))
            || id.split('/').any(looks_like_key)
        {
            return Err("请填写模型 ID，例如服务商提供的模型名，不要填写密钥。".into());
        }
        Ok(())
    }
    pub(super) fn complete(&self, prompt: &str, payload: &str) -> Result<String> {
        self.validate()?;
        let key = if self.local() {
            None
        } else {
            Some(keychain::load(&self.endpoint)?)
        };
        self.send(prompt, payload, key.as_deref())
    }
    fn send(&self, prompt: &str, payload: &str, key: Option<&str>) -> Result<String> {
        let body = json!({"model":self.model,"stream":false,"messages":[
            {"role":"system","content":prompt},{"role":"user","content":payload}]});
        // Same transport policy as GitLab. Neither credentials nor code appear in argv.
        let mut config = String::from("header = \"Content-Type: application/json\"\n");
        if let Some(secret) = key {
            check_key(secret)?;
            config.push_str(&format!("header = \"Authorization: Bearer {secret}\"\n"));
        }
        let encoded = serde_json::to_string(&body.to_string()).map_err(|_| RESPONSE)?;
        config.push_str(&format!("data = {encoded}\n"));
        let mut child = Command::new("/usr/bin/curl")
            .current_dir("/")
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .args([
                "--disable",
                "--noproxy",
                "*",
                "--proto",
                if self.local() { "=http" } else { "=https" },
                "--silent",
                "--globoff",
                "--connect-timeout",
                "5",
                "--max-time",
                "35",
                "--max-filesize",
                &LIMIT.to_string(),
                "--write-out",
                "\n%{http_code}",
                "--config",
                "-",
                "--url",
                &self.endpoint,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| NETWORK)?;
        let mut stdin = child.stdin.take().ok_or(NETWORK)?;
        let writer = std::thread::spawn(move || stdin.write_all(config.as_bytes()));
        let mut bytes = Vec::new();
        let read = child
            .stdout
            .take()
            .ok_or(NETWORK)?
            .take((LIMIT + 5) as u64)
            .read_to_end(&mut bytes);
        let status = child.wait();
        let sent = writer.join().is_ok_and(|s| s.is_ok());
        if bytes.len() > LIMIT + 4 || status.as_ref().is_ok_and(|s| s.code() == Some(63)) {
            return Err(RESPONSE.into());
        }
        if read.is_err() || !sent || !status.is_ok_and(|s| s.success()) {
            return Err(NETWORK.into());
        }
        let (raw, status) = std::str::from_utf8(&bytes)
            .map_err(|_| RESPONSE)?
            .rsplit_once('\n')
            .ok_or(RESPONSE)?;
        let answer = parse(raw, status)?;
        if key.is_some_and(|s| answer.contains(s)) {
            return Err(RESPONSE.into());
        }
        Ok(answer)
    }
}
fn parse(raw: &str, status: &str) -> Result<String> {
    match status {
        "200" => {}
        "401" | "403" => return Err("模型服务拒绝认证，请检查 API Key 和模型权限。".into()),
        "429" => return Err("模型服务限流或额度不足，请稍后再试。".into()),
        "400" | "404" | "422" => {
            return Err("请核对接口地址、模型 ID 和 Chat Completions 支持情况。".into())
        }
        s if s.starts_with('3') => {
            return Err("接口返回了重定向，已停止。请配置最终接口地址。".into())
        }
        _ => return Err("模型服务请求失败，原草稿已保留。".into()),
    }
    let value: Value = serde_json::from_str(raw).map_err(|_| RESPONSE)?;
    let first = &value["choices"][0];
    if !matches!(first["finish_reason"].as_str(), None | Some("stop")) {
        return Err(RESPONSE.into());
    }
    first["message"]["content"]
        .as_str()
        .filter(|t| !t.trim().is_empty() && !t.contains("<think>"))
        .map(str::to_owned)
        .ok_or_else(|| RESPONSE.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        net::TcpListener,
        time::Duration,
    };

    #[test]
    fn normalize_guard_and_handle_failed_responses() {
        for base in [
            "https://EXAMPLE.invalid",
            "https://example.invalid/v1/",
            "https://example.invalid/v1/chat/completions",
        ] {
            assert_eq!(
                endpoint(base).unwrap(),
                "https://example.invalid/v1/chat/completions"
            );
        }
        assert_eq!(
            endpoint("https://api.example.invalid/openai/v2").unwrap(),
            "https://api.example.invalid/openai/v2/chat/completions"
        );
        for base in [
            "http://example.invalid",
            "https://bad@example.invalid",
            "https://example.invalid/?key=x",
            "file:///bad",
            "https://example.invalid/#other",
            "https://example.invalid/sk-dummy",
            "https://example.invalid/\n",
        ] {
            assert!(endpoint(base).is_err(), "{base}");
        }
        for bad in ["--bad", "", "sk-fake", "x y", "a\nb"] {
            assert!(configure("http://127.0.0.1:9", bad, "").is_err());
        }
        assert!(check_key("x\nHeader: control").is_err());
        for status in ["301", "403", "429", "500", "200"] {
            let error = parse("private server detail", status).unwrap_err();
            assert!(!error.contains("private server detail"));
        }
        assert!(parse(
            r#"{"choices":[{"finish_reason":"length","message":{"content":"partial"}}]}"#,
            "200"
        )
        .is_err());
    }

    #[test]
    fn compatible_transport_sends_only_expected_fields_to_local_fixture() {
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let service = configure(
            &format!("http://{}/proxy/v1", socket.local_addr().unwrap()),
            "example/fast:small",
            "",
        )
        .unwrap();
        let handle = std::thread::spawn(move || {
            socket.set_nonblocking(true).unwrap();
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            let mut conn = loop {
                if let Ok((s, _)) = socket.accept() {
                    break s;
                }
                assert!(std::time::Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(10));
            };
            conn.set_nonblocking(false).unwrap();
            conn.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut input = BufReader::new(&conn);
            let mut len = 0;
            let mut auth = false;
            for (i, row) in input.by_ref().lines().enumerate() {
                let row = row.unwrap();
                if i == 0 {
                    assert!(row.starts_with("POST /proxy/v1/chat/completions "))
                }
                if row.is_empty() {
                    break;
                }
                if let Some(v) = row.to_ascii_lowercase().strip_prefix("content-length: ") {
                    len = v.parse::<usize>().unwrap()
                }
                if row == "Authorization: Bearer fixture-only" {
                    auth = true
                }
            }
            assert!(auth && len > 0 && len < 1024);
            let mut data = vec![0; len];
            input.read_exact(&mut data).unwrap();
            let body: Value = serde_json::from_slice(&data).unwrap();
            assert_eq!(
                body,
                json!({"model":"example/fast:small","stream":false,"messages":[{"role":"system","content":"摘要"},{"role":"user","content":"+ \"a\\b\"\n-旧值"}]})
            );
            let reply =
                r#"{"choices":[{"message":{"content":"修改测试值"},"finish_reason":"stop"}]}"#;
            write!(
                &mut conn,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                reply.len(),
                reply
            )
            .unwrap();
        });
        let answer = service.send("摘要", "+ \"a\\b\"\n-旧值", Some("fixture-only"));
        handle.join().unwrap();
        assert_eq!(answer.unwrap(), "修改测试值");
    }
}

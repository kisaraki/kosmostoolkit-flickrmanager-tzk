//! OpenAI model catalog and per-batch cost settings. Listing IDs never loads image data.
use super::{net, Res};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Choice {
    pub id: String,
    pub input: f64,
    pub output: f64,
    pub detail: String,
}
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    #[serde(flatten)]
    pub choice: Choice,
    pub effort: Option<&'static str>,
    pub max_output: u64,
    pub assumed_output: u64,
    pub estimated: bool,
    pub per_photo: f64,
}
// Standard USD per million tokens. Unknown IDs are never billed at the default model's rates.
pub fn catalog() -> Vec<Choice> {
    [
        ("gpt-5.4-mini", 0.75, 4.50, "original"),
        ("gpt-5.4-nano", 0.20, 1.25, "original"),
        ("gpt-5.4", 2.50, 15.00, "original"),
        ("gpt-5.5", 5.00, 30.00, "original"),
        ("gpt-6.3-astra", 8.00, 40.00, "original"),
        ("gpt-6.2-astra", 8.00, 40.00, "original"),
        ("gpt-6.2-sol", 2.00, 10.00, "original"),
        ("gpt-6.1-terra", 1.00, 5.00, "original"),
        ("gpt-6-luna", 0.10, 0.50, "original"),
        ("gpt-6-astra", 10.00, 50.00, "original"),
        ("gpt-5.2", 1.75, 14.00, "high"),
        ("gpt-4.1-mini", 0.40, 1.60, "high"),
    ]
    .into_iter()
    .map(|(id, input, output, detail)| Choice {
        id: id.into(),
        input,
        output,
        detail: detail.into(),
    })
    .collect()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && !id.contains(super::MARK)
        && !id.starts_with("sk-")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_:".contains(&b))
}
impl Profile {
    pub fn for_choice(choice: Choice) -> Res<Self> {
        let id = choice.id.as_str();
        if !valid_id(id) || !matches!(choice.detail.as_str(), "high" | "original") {
            return Err("請選擇有效的 OpenAI 影像評審模型與細節模式。".into());
        }
        if ![choice.input, choice.output]
            .iter()
            .all(|p| p.is_finite() && *p > 0. && *p <= 1_000_000.)
        {
            return Err("請先填寫每百萬輸入、輸出 tokens 的美元費率。".into());
        }
        let preset = catalog().into_iter().find(|c| c.id == id);
        if preset.as_ref().is_some_and(|p| p != &choice) {
            return Err("模型設定已變動，請重新估算費用。".into());
        }
        let effort = match id {
            "gpt-5.4-mini" | "gpt-5.4" | "gpt-5.4-nano" | "gpt-5.5" | "gpt-5.2" | "gpt-6-luna"
            | "gpt-6.1-terra" => Some("none"),
            "gpt-6.2-sol" | "gpt-6-astra" | "gpt-6.2-astra" | "gpt-6.3-astra" => Some("low"),
            _ => None,
        };
        let extended = effort == Some("low") || preset.is_none();
        let estimated = preset.is_none() || id.starts_with("gpt-6");
        let mut p = Self {
            choice,
            effort,
            max_output: if extended { 4096 } else { 800 },
            assumed_output: if extended { 1500 } else { 360 },
            estimated,
            per_photo: 0.,
        };
        let max_input = if estimated { 50_000 } else { 13_100 };
        // Reserve for full output, a larger input allowance for unverified profiles, plus margin.
        p.per_photo = (p.price(max_input, p.max_output) * 1150.).ceil() / 1000.;
        Ok(p)
    }
    pub fn price(&self, input: u64, output: u64) -> f64 {
        (input as f64 * self.choice.input + output as f64 * self.choice.output) / 1_000_000.
    }
    pub fn tokens(&self, w: u32, h: u32) -> Res<(u64, bool)> {
        let patches = u64::from(w.div_ceil(32)) * u64::from(h.div_ceil(32));
        let (limit, edge, mult) = match self.choice.id.as_str() {
            "gpt-5.4" | "gpt-5.4-mini" | "gpt-5.4-nano" | "gpt-5.5" => (10_000, 6000, 120),
            "gpt-4.1-mini" => (6144, 2048, 162),
            "gpt-5.2" => (6144, 2048, 120),
            "gpt-6-astra" if patches > 30_000 => {
                return Err("所選模型的 original 模式超出 30,000 個影像區塊，請改選模型。".into())
            }
            _ => (30_000, 65535, 120),
        };
        Ok((
            (patches.min(limit) * mult).div_ceil(100) + 1100,
            w.max(h) > edge || patches > limit,
        ))
    }
}

fn ids(data: &Value) -> Res<Vec<String>> {
    let list = data["data"].as_array().ok_or("無法辨識模型清單")?;
    let mut names: Vec<_> = list
        .iter()
        .filter_map(|m| m["id"].as_str())
        .filter(|id| valid_id(id))
        .map(str::to_owned)
        .collect();
    names.sort();
    names.dedup();
    Ok(names)
}
pub fn list(key: &str) -> Res<Vec<String>> {
    if key.trim().len() < 16 {
        return Err("請輸入 OpenAI API Key。".into());
    }
    let response = net()?
        .get("https://api.openai.com/v1/models")
        .bearer_auth(key.trim())
        .send()
        .map_err(|_| "模型清單連線失敗，請檢查網路。")?;
    if !response.status().is_success() {
        return Err(format!(
            "讀取模型清單失敗（HTTP {}），請確認金鑰及列出模型權限。",
            response.status().as_u16()
        ));
    }
    ids(&response.json().map_err(|_| "模型清單格式無效")?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lists_other_models_and_snapshots() {
        let names=ids(&serde_json::json!({"data":[{"id":"ft:gpt-4.1:org:my_model:f1"},{"id":"gpt-new-2027-03-10"},{"id":"gpt-new-2027-03-10"},{"id":""}]})).unwrap();
        assert_eq!(names, ["ft:gpt-4.1:org:my_model:f1", "gpt-new-2027-03-10"]);
    }
    #[test]
    fn pricing_is_bound_to_choice() {
        let mut c = catalog()[0].clone();
        c.input = 0.1;
        assert!(Profile::for_choice(c.clone()).is_err());
        c.id = "ft:other:custom".into();
        let p = Profile::for_choice(c.clone()).unwrap();
        assert!(p.estimated && p.effort.is_none());
        assert_eq!(p.price(1_000_000, 0), 0.1);
        c.input = f64::NAN;
        assert!(Profile::for_choice(c).is_err());
    }
}

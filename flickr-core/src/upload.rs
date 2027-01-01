//! A new Flickr upload is never a replace or an album mutation.
use crate::{check_id, pace, Api, Result};
use reqwest::blocking::multipart::{Form, Part};
use serde::Deserialize;
use std::{fs::File, time::Duration};

const UPLOAD: &str = "https://up.flickr.com/services/upload/";
const UNKNOWN: &str = "無法確認上傳結果。請先在 Flickr 查看，避免重複上傳。";
const PRIVACY: [(&str, &str); 3] = [("is_public", "0"), ("is_friend", "0"), ("is_family", "0")];

#[derive(Deserialize)]
#[serde(rename = "rsp")]
struct Receipt {
    #[serde(rename = "@stat")]
    stat: String,
    photoid: Option<String>,
    err: Option<Failure>,
}
#[derive(Deserialize)]
struct Failure {
    #[serde(rename = "@code")]
    code: u32,
    #[serde(rename = "@msg")]
    message: Option<String>,
}
fn receipt(body: &str) -> Result<String> {
    let r: Receipt = quick_xml::de::from_str(body).map_err(|_| UNKNOWN)?;
    match (r.stat.as_str(), r.photoid, r.err) {
        ("ok", Some(id), None) if check_id(&id).is_ok() => Ok(id),
        ("fail", None, Some(e)) => Err(format!(
            "Flickr 拒絕上傳（{}）{}",
            e.code,
            e.message.unwrap_or_default()
        )),
        _ => Err(UNKNOWN.into()),
    }
}
impl Api {
    pub fn prepare_upload(
        &mut self,
        file: File,
        name: String,
        size: u64,
    ) -> Result<impl FnOnce() -> Result<String> + Send + 'static> {
        if !self.access.can_write() {
            return Err("唯讀連線無法上傳。".into());
        }
        pace()?;
        self.calls += 1;
        let mut form = Form::new();
        for (k, v) in self.c.signed(UPLOAD, true, &PRIVACY) {
            form = form.text(k, v);
        }
        let media = Part::reader_with_length(file, size).file_name(name);
        let request = self
            .http
            .post(UPLOAD)
            .timeout(Duration::from_secs(1800))
            .multipart(form.part("photo", media));
        Ok(move || {
            let response = request.send().map_err(|_| UNKNOWN)?;
            if !response.status().is_success() {
                return Err(format!("HTTP {}。{UNKNOWN}", response.status().as_u16()));
            }
            receipt(&response.text().map_err(|_| UNKNOWN)?)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_confirmed_flickr_id_counts_as_uploaded() {
        assert_eq!(
            receipt(
                r#"<?xml version="1.0"?><rsp stat="ok"><photoid>12345678901234567</photoid></rsp>"#
            )
            .unwrap(),
            "12345678901234567"
        );
        for xml in [
            "",
            r#"<rsp stat="ok"><ticketid>5</ticketid></rsp>"#,
            r#"<rsp stat="ok"><photoid>x</photoid></rsp>"#,
            r#"<rsp stat="fail"><photoid>42</photoid></rsp>"#,
        ] {
            assert!(receipt(xml).is_err());
        }
        assert!(
            receipt(r#"<rsp stat="fail"><err code="5" msg="Filetype not recognised"/></rsp>"#)
                .unwrap_err()
                .contains("Filetype")
        );
    }
}

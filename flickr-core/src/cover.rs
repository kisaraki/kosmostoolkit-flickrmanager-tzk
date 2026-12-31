use super::{check_id, static_thumbnail, txt, unfiled::Reader, Access, Album, Api, Result};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

const METHOD: &str = "flickr.photosets.setPrimaryPhoto";
#[derive(Debug, Serialize, PartialEq)]
pub struct Cover {
    pub primary: String,
    pub url: String,
}
fn parse(v: &Value, owner: &str, album: &Album) -> Result<Cover> {
    let row = &v["photoset"];
    if txt(&row["id"]) != album.id
        || txt(&row["owner"]) != owner
        || txt(&row["title"]) != album.title
    {
        return Err("帳號或相簿名稱已變更，請更新清單。".into());
    }
    let primary = txt(&row["primary"]);
    check_id(&primary)?;
    Ok(Cover {
        url: static_thumbnail(row, &primary),
        primary,
    })
}
trait Service {
    fn current(&mut self, album: &Album) -> Result<Cover>;
    fn candidate(&mut self, album: &Album, page: u64, photo: &str) -> Result<bool>;
    fn submit(&mut self, album: &Album, photo: &str) -> Result<()>;
}

impl Service for Api {
    fn current(&mut self, album: &Album) -> Result<Cover> {
        check_id(&album.id)?;
        let owner = self.account_id().to_owned();
        let v = self.get(
            "flickr.photosets.getInfo",
            &[("photoset_id", &album.id), ("user_id", &owner)],
        )?;
        parse(&v, &owner, album)
    }
    fn candidate(&mut self, album: &Album, page: u64, photo: &str) -> Result<bool> {
        let row = self.page(&album.id, page, true)?;
        Ok(row.photos.iter().any(|p| p.id == photo && !p.video))
    }
    fn submit(&mut self, album: &Album, photo: &str) -> Result<()> {
        self.call(
            METHOD,
            true,
            &[("photoset_id", &album.id), ("photo_id", photo)],
        )
        .map(|_| ())
    }
}
impl Api {
    pub fn current_cover(&mut self, album: &Album) -> Result<Cover> {
        Service::current(self, album)
    }
    pub fn set_cover(
        &mut self,
        album: &Album,
        page: u64,
        previous: &str,
        photo: &str,
    ) -> Result<Cover> {
        apply(
            self,
            self.access,
            album,
            page,
            previous,
            photo,
            std::thread::sleep,
        )
    }
}
fn apply(
    service: &mut impl Service,
    access: Access,
    album: &Album,
    page: u64,
    previous: &str,
    photo: &str,
    wait: impl Fn(Duration),
) -> Result<Cover> {
    if !access.allows(METHOD) {
        return Err("請先取得編輯與管理權限。".into());
    }
    check_id(photo)?;
    check_id(previous)?;
    if !(1..=3000).contains(&page) {
        return Err("頁碼無效。".into());
    }
    let before = service.current(album)?;
    if before.primary == photo {
        return Ok(before);
    }
    if before.primary != previous {
        return Err("封面已在其他裝置變更，未送出。請重新讀取再選擇。".into());
    }
    if !service.candidate(album, page, photo)? {
        return Err("這張照片已不在相簿原頁面，未變更封面。請重新讀取後選擇。".into());
    }
    // A timeout can occur after Flickr accepted the write. Only repeat reads.
    let sent = service.submit(album, photo);
    let mut why = "Flickr 仍顯示原封面。".to_string();
    for delay in [0, 1000, 2500] {
        if delay > 0 {
            wait(Duration::from_millis(delay));
        }
        match service.current(album) {
            Ok(now) if now.primary == photo => return Ok(now),
            Ok(now) if now.primary == previous => {}
            Ok(_) => {
                why = "網站已顯示其他封面。".into();
                break;
            }
            Err(err) => {
                why = err;
                break;
            }
        }
        if sent.is_err() {
            break;
        }
    }
    Err(format!(
        "尚未核實封面，未重送變更。請重新讀取網站封面。{}{}",
        sent.err().unwrap_or_default(),
        why
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    fn album() -> Album {
        Album {
            id: "11".into(),
            title: "旅行".into(),
            cover: String::new(),
            created: None,
            updated: None,
            count: 5,
            videos: Some(1),
        }
    }
    struct Mock {
        reads: VecDeque<&'static str>,
        eligible: bool,
        writes: u8,
        timeout: bool,
    }
    impl Service for Mock {
        fn current(&mut self, _: &Album) -> Result<Cover> {
            Ok(Cover {
                primary: self.reads.pop_front().unwrap().into(),
                url: "cover".into(),
            })
        }
        fn candidate(&mut self, _: &Album, page: u64, photo: &str) -> Result<bool> {
            assert_eq!((page, photo), (2, "20"));
            Ok(self.eligible)
        }
        fn submit(&mut self, _: &Album, photo: &str) -> Result<()> {
            assert_eq!(photo, "20");
            self.writes += 1;
            if self.timeout {
                Err("逾時".into())
            } else {
                Ok(())
            }
        }
    }
    fn mock() -> Mock {
        Mock {
            reads: ["10", "10", "20"].into(),
            eligible: true,
            writes: 0,
            timeout: false,
        }
    }
    fn run(m: &mut Mock, access: Access) -> Result<Cover> {
        apply(m, access, &album(), 2, "10", "20", |_| {})
    }
    #[test]
    fn cover_checks_owner_title_and_real_photo_id() {
        let v = serde_json::json!({"photoset":{"id":"11","owner":"me","title":{"_content":"旅行"},"primary":"123","secret":"aabb","server":2}});
        assert_eq!(
            parse(&v, "me", &album()).unwrap().url,
            "https://live.staticflickr.com/2/123_aabb_n.jpg"
        );
        assert!(parse(&v, "other", &album()).is_err());
        assert!(parse(
            &v,
            "me",
            &Album {
                title: "新名稱".into(),
                ..album()
            }
        )
        .is_err());
    }
    #[test]
    fn cover_blocks_readonly_nonmember_and_stale_or_unchanged_targets() {
        let mut m = mock();
        assert!(run(&mut m, Access::Read).is_err());
        m.eligible = false;
        assert!(run(&mut m, Access::Write).is_err());
        m.eligible = true;
        m.reads = ["30", "20"].into();
        assert!(run(&mut m, Access::Write).is_err());
        assert!(run(&mut m, Access::Write).is_ok());
        assert_eq!(m.writes, 0);
    }
    #[test]
    fn cover_waits_for_proof_without_resubmission() {
        let mut m = mock();
        assert_eq!(run(&mut m, Access::Delete).unwrap().primary, "20");
        assert_eq!(m.writes, 1);
        let mut m = mock();
        m.timeout = true;
        assert!(run(&mut m, Access::Write).unwrap_err().contains("未重送"));
        assert_eq!(m.writes, 1);
        let mut m = mock();
        m.timeout = true;
        m.reads = ["10", "20"].into();
        assert!(run(&mut m, Access::Write).is_ok());
        assert_eq!(m.writes, 1);
    }
}

//! Membership lives on Flickr. The description identifies only an app-owned
//! album and the current daily batch. It contains no media IDs or credentials.
use super::*;
use uuid::Uuid;

pub(super) const TITLE: &str = "待刪除相簿";
const PREFIX: &str = "tzKflickrmanager-trash-v1";
const STALE: &str = "Flickr 待刪除相簿已變更，請重新讀取清單。未繼續刪除。";
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub(crate) struct Bin {
    pub(super) id: String,
    key: String,
    pub(super) day: String,
    pub(super) ticket: String,
}
impl Bin {
    pub(super) fn new(id: String) -> Self {
        Self {
            id,
            key: Uuid::new_v4().to_string(),
            day: "1970-01-01".into(),
            ticket: Uuid::new_v4().to_string(),
        }
    }
    fn description(&self) -> String {
        format!("{PREFIX} {} {} {}", self.key, self.day, self.ticket)
    }
    pub(crate) fn parse(id: &str, title: &str, description: &str) -> Option<Self> {
        if title != TITLE || !crate::okid(id) {
            return None;
        }
        let [prefix, key, day, ticket]: [&str; 4] = description
            .split_whitespace()
            .collect::<Vec<_>>()
            .try_into()
            .ok()?;
        if prefix != PREFIX || day.len() != 10 || day.parse::<chrono::NaiveDate>().is_err() {
            return None;
        }
        Some(Self {
            id: id.into(),
            key: Uuid::parse_str(key).ok()?.to_string(),
            day: day.into(),
            ticket: Uuid::parse_str(ticket).ok()?.to_string(),
        })
    }
    pub(super) fn same(&self, other: &Self) -> bool {
        self.id == other.id && self.key == other.key
    }
    pub(super) fn reserve(&self, day: &str) -> Self {
        Self {
            day: day.into(),
            ticket: Uuid::new_v4().to_string(),
            ..self.clone()
        }
    }
}

pub(super) trait Physical {
    fn locate(&mut self, refresh: bool, known: Option<&Bin>) -> Result<Option<Bin>>;
    fn members(&mut self, bin: &Bin) -> Result<Vec<crate::Photo>>;
    fn enqueue(&mut self, bin: Option<&Bin>, photo: &str) -> Result<Bin>;
    fn detach(&mut self, bin: &Bin, photo: &str) -> Result<()>;
    fn reserve(&mut self, old: &Bin, next: &Bin) -> Result<()>;
    fn check(&mut self, bin: &Bin) -> Result<()>;
}

fn parse_info(root: &serde_json::Value, expected: &str, owner: &str) -> Result<Bin> {
    let a = &root["photoset"];
    if crate::txt(&a["id"]) != expected || crate::txt(&a["owner"]) != owner {
        return Err(STALE.into());
    }
    Bin::parse(
        expected,
        &crate::txt(&a["title"]),
        &crate::txt(&a["description"]),
    )
    .ok_or_else(|| STALE.into())
}
impl Api {
    fn bin_info(&mut self, id: &str) -> Result<Option<Bin>> {
        check_id(id)?;
        let owner = self.account_id().to_owned();
        self.request_optional(
            "flickr.photosets.getInfo",
            false,
            &[("photoset_id", id), ("user_id", &owner)],
        )?
        .map(|v| parse_info(&v, id, &owner))
        .transpose()
    }
}

fn collect(mut read: impl FnMut(u64) -> Result<crate::unfiled::Page>) -> Result<Vec<crate::Photo>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut expected = None;
    for number in 1..=3000 {
        let page = read(number)?;
        if *expected.get_or_insert((page.total, page.pages)) != (page.total, page.pages)
            || !page.videos.is_empty()
        {
            return Err(STALE.into());
        }
        for row in page.photos {
            check_id(&row.id)?;
            if !seen.insert(row.id.clone()) {
                return Err(STALE.into());
            }
            out.push(row);
        }
        if number >= page.pages {
            if out.len() as u64 != page.total {
                return Err("待刪除相簿分頁筆數不符，保留上次清單並暫停清理。".into());
            }
            return Ok(out);
        }
    }
    Err(STALE.into())
}
impl Physical for Api {
    fn locate(&mut self, refresh: bool, known: Option<&Bin>) -> Result<Option<Bin>> {
        if refresh || self.bins.is_none() {
            self.albums()?;
        }
        let found = match self.bins.as_deref().unwrap_or_default() {
            [] => None,
            [bin] => Some(bin.clone()),
            _ => {
                return Err(
                    "偵測到多本由程式建立的待刪除相簿。請先在 Flickr 核對，已暫停清理。".into(),
                )
            }
        };
        if let Some(bin) = found {
            let current = self.bin_info(&bin.id)?.ok_or(STALE)?;
            if !current.same(&bin) {
                return Err(STALE.into());
            }
            return Ok(Some(current));
        }
        // getList may lag behind a create. Do not create a duplicate.
        if let Some(old) = known {
            if let Some(current) = self.bin_info(&old.id)? {
                if current.same(old) {
                    return Ok(Some(current));
                }
                return Err(STALE.into());
            }
        }
        Ok(None)
    }
    fn members(&mut self, bin: &Bin) -> Result<Vec<crate::Photo>> {
        collect(|n| self.read_page(&bin.id, n, true, false))
    }
    fn enqueue(&mut self, bin: Option<&Bin>, photo: &str) -> Result<Bin> {
        check_id(photo)?;
        if let Some(b) = bin {
            self.call(
                "flickr.photosets.addPhoto",
                true,
                &[("photoset_id", &b.id), ("photo_id", photo)],
            )?;
            return Ok(b.clone());
        }
        let mut b = Bin::new(String::new());
        let v = self.call(
            "flickr.photosets.create",
            true,
            &[
                ("title", TITLE),
                ("description", &b.description()),
                ("primary_photo_id", photo),
            ],
        )?;
        b.id = crate::txt(&v["photoset"]["id"]);
        check_id(&b.id)?;
        self.bins = Some(vec![b.clone()]);
        Ok(b)
    }
    fn detach(&mut self, bin: &Bin, photo: &str) -> Result<()> {
        check_id(photo)?;
        self.remove_chunk(&bin.id, &[photo.to_owned()])?;
        // Flickr can drop an empty photoset. Confirm from the media side.
        for i in 0..3 {
            if i > 0 {
                std::thread::sleep(std::time::Duration::from_millis(i * 450));
            }
            if !Reader::sets(self, photo)?.contains(&bin.id) {
                return Ok(());
            }
        }
        Err("已送出解除待刪除相簿，Flickr 尚未確認。請重讀清單，勿重送。".into())
    }
    fn reserve(&mut self, old: &Bin, next: &Bin) -> Result<()> {
        self.check(old)?;
        self.call(
            "flickr.photosets.editMeta",
            true,
            &[
                ("photoset_id", &old.id),
                ("title", TITLE),
                ("description", &next.description()),
            ],
        )?;
        self.check(next)?;
        self.bins = Some(vec![next.clone()]);
        Ok(())
    }
    fn check(&mut self, bin: &Bin) -> Result<()> {
        if self.bin_info(&bin.id)?.as_ref() != Some(bin) {
            return Err(STALE.into());
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn album_name_is_not_delete_authority() {
        let b = Bin::new("11".into());
        let s = b.description();
        assert!(Bin::parse("11", TITLE, "").is_none());
        assert!(Bin::parse("11", TITLE, "tzKflickrmanager-trash-v1 bad date ticket").is_none());
        assert!(Bin::parse("11", "已更名", &s).is_none());
        let info = serde_json::json!({"photoset":{"id":"11","owner":"account","title":{"_content":TITLE},"description":{"_content":s}}});
        assert_eq!(parse_info(&info, "11", "account").unwrap(), b);
        assert!(parse_info(&info, "11", "other").is_err());
        assert!(parse_info(&info, "12", "account").is_err());
    }
    #[test]
    fn never_commit_a_partial_or_duplicate_remote_listing() {
        let page = |ids: &[&str], total| crate::unfiled::Page {
            pages: 1,
            total,
            videos: vec![],
            photos: ids
                .iter()
                .map(|id| crate::Photo {
                    id: id.to_string(),
                    title: String::new(),
                    video: false,
                    thumb: String::new(),
                    album: None,
                    link: String::new(),
                    date: String::new(),
                    uploaded: String::new(),
                })
                .collect(),
        };
        assert!(collect(|_| Ok(page(&["1"], 2))).is_err());
        assert!(collect(|_| Ok(page(&["1", "1"], 2))).is_err());
        assert_eq!(collect(|_| Ok(page(&["1", "2"], 2))).unwrap().len(), 2);
    }
}

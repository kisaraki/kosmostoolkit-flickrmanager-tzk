use super::*;
use serde_json::json;

struct Fake {
    meta: Option<Meta>,
    members: Members,
    writes: Vec<String>,
    changed: bool,
    fail: bool,
    auto_remove: bool,
    lag: bool,
}
fn album() -> Album {
    Album {
        id: "10".into(),
        title: "原名".into(),
        count: 2,
        videos: Some(1),
        created: None,
        cover: String::new(),
        updated: None,
    }
}
fn fixture() -> (Fake, RemovalPlan) {
    let meta = Meta {
        title: album().title,
        description: "<b>原始說明</b>".into(),
        updated: Some(9),
    };
    let members = Members {
        photos: ["1".into(), "2".into()].into(),
        videos: ["3".into()].into(),
    };
    let photos = members
        .photos
        .iter()
        .map(|id| Entry {
            video: false,
            id: id.clone(),
            title: id.clone(),
            others: ["11".into()].into(),
            revision: "v1".into(),
        })
        .collect();
    (
        Fake {
            meta: Some(meta.clone()),
            members: members.clone(),
            writes: vec![],
            changed: false,
            fail: false,
            auto_remove: false,
            lag: false,
        },
        RemovalPlan {
            include_videos: false,
            id: "10".into(),
            token: "token".into(),
            owner: "me".into(),
            total: 2,
            videos: 1,
            meta,
            members,
            photos,
        },
    )
}
const PROGRESS: Progress = Progress {
    send: &|_| {},
    stopped: &|| false,
};
impl AlbumService for Fake {
    fn meta(&mut self, id: &str) -> Result<Option<Meta>> {
        assert_eq!(id, "10");
        Ok(self.meta.clone())
    }
    fn members(&mut self, _: &str, _: &Progress) -> Result<Members> {
        Ok(self.members.clone())
    }
    fn contexts(&mut self, _: &str) -> Result<Vec<String>> {
        Ok(vec![
            "10".into(),
            if self.changed { "12" } else { "11" }.into(),
        ])
    }
    fn delete_entry(&mut self, entry: &Entry) -> Result<()> {
        assert_eq!(entry.revision, "v1");
        self.writes.push(entry.id.clone());
        if self.fail && entry.id == "2" {
            return Err("timeout".into());
        }
        if entry.video {
            assert!(self.members.videos.remove(&entry.id));
        } else {
            assert!(self.members.photos.remove(&entry.id));
        }
        if self.auto_remove && self.members.photos.is_empty() && self.members.videos.is_empty() {
            self.meta = None
        }
        Ok(())
    }
    fn remove(&mut self, id: &str) -> Result<()> {
        self.writes.push(id.into());
        if !self.lag {
            self.meta = None;
        }
        Ok(())
    }
    fn rename_album(&mut self, id: &str, name: &str, description: &str) -> Result<()> {
        assert_eq!(description, "<b>原始說明</b>");
        self.writes.push(id.into());
        self.meta.as_mut().unwrap().title = name.into();
        Ok(())
    }
}
#[test]
fn only_owner_with_right_permission() {
    for access in [Access::Read, Access::Write, Access::Delete] {
        for method in ["flickr.photosets.delete", "flickr.photosets.editMeta"] {
            assert_eq!(access.allows(method), access != Access::Read);
        }
    }
    let v = json!({"photoset":{"id":"10","owner":"me","title":{"_content":"Name"},"description":{"_content":""}}});
    assert!(metadata(&v, "10", "me").is_ok());
    assert!(metadata(&v, "10", "them").is_err());
    assert!(metadata(&v, "20", "me").is_err());
    let missing = json!({"stat":"fail","code":1});
    assert_eq!(
        Api::parse_reply("flickr.photosets.getInfo", missing.clone()),
        Ok(None)
    );
    assert!(Api::parse_reply("flickr.photosets.delete", missing).is_err());
}
#[test]
fn album_only_never_deletes_photos() {
    let (mut api, p) = fixture();
    let mut out = Outcome::default();
    edit(&mut api, &album(), None, &mut out).unwrap();
    assert!(out.removed && out.deleted.is_empty());
    assert_eq!(api.writes, ["10"]);
    assert_eq!(api.members, p.members);
}
#[test]
fn rename_validates_title_and_preserves_description() {
    let (mut api, _) = fixture();
    let mut out = Outcome::default();
    for name in ["  ", "a\nb", "原名", &"甲".repeat(256)] {
        assert!(edit(&mut api, &album(), Some(name), &mut out).is_err());
    }
    assert!(api.writes.is_empty());
    edit(&mut api, &album(), Some(" 新名 "), &mut out).unwrap();
    assert_eq!(out.renamed.as_deref(), Some("新名"));
    assert!(edit(&mut api, &album(), None, &mut out).is_err());
    assert_eq!(api.writes, ["10"]);
}
#[test]
fn preview_binds_scope_account_album_token_and_count() {
    let (_, p) = fixture();
    let valid = "刪除 2 張照片";
    assert!(p
        .validate(Access::Delete, "me", "10", "token", valid)
        .is_ok());
    for (access, owner, id, token, text) in [
        (Access::Write, "me", "10", "token", valid),
        (Access::Read, "me", "10", "token", valid),
        (Access::Delete, "them", "10", "token", valid),
        (Access::Delete, "me", "11", "token", valid),
        (Access::Delete, "me", "10", "old", valid),
        (Access::Delete, "me", "10", "token", "刪除 1 張照片"),
    ] {
        assert!(p.validate(access, owner, id, token, text).is_err())
    }
    let v = serde_json::to_value(&p).unwrap();
    assert!(v.get("owner").is_none() && v["photos"][0].get("revision").is_none());
    assert_eq!(v["photos"][0]["others"], json!(["11"]));
}
#[test]
fn checks_members_and_shared_albums_before_deleting() {
    for change in 0..3 {
        let (mut api, p) = fixture();
        match change {
            0 => {
                api.members.photos.insert("8".into());
            }
            1 => api.changed = true,
            _ => api.meta.as_mut().unwrap().updated = Some(10),
        }
        assert!(p.run(&mut api, &PROGRESS, &mut Outcome::default()).is_err());
        assert!(api.writes.is_empty());
    }
}
#[test]
fn photos_first_keep_videos_and_handle_absent_album() {
    for auto in [false, true] {
        let (mut api, mut p) = fixture();
        api.auto_remove = auto;
        if auto {
            api.members.videos.clear();
            p.members.videos.clear();
        }
        let mut out = Outcome::default();
        p.run(&mut api, &PROGRESS, &mut out).unwrap();
        assert!(out.removed);
        assert_eq!(out.deleted, ["1", "2"]);
        assert_eq!(api.members.videos, p.members.videos);
        assert_eq!(
            api.writes,
            if auto {
                vec!["1", "2"]
            } else {
                vec!["1", "2", "10"]
            }
        );
    }
}
#[test]
fn errors_or_delayed_confirmation_never_repeat_writes() {
    let (mut api, p) = fixture();
    api.fail = true;
    let mut out = Outcome::default();
    assert!(p.run(&mut api, &PROGRESS, &mut out).is_err());
    assert_eq!(out.deleted, ["1"]);
    assert!(!out.removed);
    assert_eq!(api.writes, ["1", "2"]);
    api.lag = true;
    assert!(remove_verified(&mut api, "10").is_err());
    assert_eq!(api.writes, ["1", "2", "10"]);
}
#[test]
fn budget_batches_and_cancel_keep_the_album() {
    let (mut api, mut p) = fixture();
    assert!(batch_size(0, 1, 3000).is_err());
    assert!(batch_size(2, 1, 5).is_err());
    assert!(batch_size(700, 2, 3000).unwrap() < 500);
    p.photos.truncate(batch_size(2, 1, 20).unwrap());
    let mut out = Outcome::default();
    assert!(p
        .run(
            &mut api,
            &Progress {
                send: &|_| {},
                stopped: &|| true
            },
            &mut out
        )
        .is_err());
    assert!(api.writes.is_empty());
    p.run(&mut api, &PROGRESS, &mut out).unwrap();
    assert_eq!(api.writes, ["1"]);
    assert!(!out.removed);
    assert!(api.members.insert("2".into(), true).is_err());
}

#[test]
fn video_purge_requires_explicit_scope_and_exact_counts() {
    for mixed in [true, false] {
        let (mut api, mut p) = fixture();
        if !mixed {
            p.members.photos.clear();
            api.members.photos.clear();
            p.photos.clear();
            p.total = 0;
        }
        p.photos.push(Entry {
            video: true,
            id: "3".into(),
            title: "video".into(),
            others: ["11".into()].into(),
            revision: "v1".into(),
        });
        let expected = if mixed {
            "刪除 2 張照片及 1 部影片"
        } else {
            "刪除 1 部影片"
        };
        let valid =
            |p: &RemovalPlan, text: &str| p.validate(Access::Delete, "me", "10", "token", text);
        assert!(valid(&p, expected).is_err());
        p.include_videos = true;
        assert!(valid(&p, "刪除 2 張照片").is_err());
        assert!(valid(&p, expected).is_ok());
        assert!(p
            .validate(Access::Write, "me", "10", "token", expected)
            .is_err());
        let mut out = Outcome::default();
        p.run(&mut api, &PROGRESS, &mut out).unwrap();
        assert!(out.removed && api.members.videos.is_empty());
        assert_eq!(out.deleted.last().unwrap(), "3");
    }
}
#[test]
fn partial_mixed_album_does_not_remove_remaining_video() {
    let (mut api, mut p) = fixture();
    p.include_videos = true;
    let mut out = Outcome::default();
    p.run(&mut api, &PROGRESS, &mut out).unwrap();
    assert!(!out.removed);
    assert_eq!(api.writes, ["1", "2"]);
    assert!(api.members.videos.contains("3"));
}

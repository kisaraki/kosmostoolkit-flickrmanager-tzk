use super::*;
use serde_json::json;
use std::collections::HashMap;
#[derive(Default)]
struct Mock {
    albums: HashMap<String, Vec<Vec<&'static str>>>,
    videos: HashSet<&'static str>,
    membership: HashMap<String, Vec<String>>,
    requests: Vec<String>,
}
impl Reader for Mock {
    fn page(&mut self, album: &str, page: u64, ids_only: bool) -> Result<Page> {
        self.requests.push(format!("{album}:{page}:{ids_only}"));
        let list = self.albums.get(album).ok_or("unplanned API request")?;
        let items = &list[page as usize - 1];
        Ok(Page {
            photos: items
                .iter()
                .copied()
                .filter(|id| !ids_only || !self.videos.contains(id))
                .map(|id| Photo {
                    video: self.videos.contains(id),
                    album: None,
                    id: id.to_string(),
                    title: String::new(),
                    date: String::new(),
                    uploaded: String::new(),
                    thumb: String::new(),
                    link: String::new(),
                })
                .collect(),
            videos: items
                .iter()
                .copied()
                .filter(|id| ids_only && self.videos.contains(id))
                .map(String::from)
                .collect(),
            total: list.iter().map(|v| v.len() as u64).sum(),
            pages: list.len() as u64,
        })
    }
    fn sets(&mut self, id: &str) -> Result<Vec<String>> {
        self.requests.push(format!("ctx:{id}"));
        self.membership.remove(id).ok_or("missing contexts".into())
    }
}
fn album(id: &str, title: &str) -> Album {
    Album {
        id: id.into(),
        title: title.into(),
        count: 1,
        videos: Some(0),
        created: None,
        cover: String::new(),
        updated: None,
    }
}
fn finish(scan: &mut Scan, m: &mut Mock) -> Result<Report> {
    for _ in 0..20 {
        let r = scan.advance(m)?;
        if r.photos.is_some() {
            return Ok(r);
        }
    }
    panic!("scan never ended")
}
#[test]
fn only_unassigned_media_survive_multiple_auto_albums() {
    let mut m = Mock::default();
    m.videos.extend(["2", "4", "6"]);
    m.albums
        .insert("".into(), vec![vec!["1", "2"], vec!["3", "4", "5"]]);
    m.albums.insert("7".into(), vec![vec!["3"], vec!["4", "6"]]);
    m.albums.insert("8".into(), vec![vec!["5", "4"]]);
    let mut scan = Scan::new(&[
        album("7", "自動上傳"),
        album("8", " 自動上傳 "),
        album("9", "旅行"),
    ]);
    let result = finish(&mut scan, &mut m).unwrap().photos.unwrap();
    assert_eq!(
        result
            .iter()
            .map(|p| (p.id.as_str(), p.video))
            .collect::<Vec<_>>(),
        [("1", false), ("2", true)]
    );
    assert_eq!(
        m.requests,
        [":1:false", ":2:false", "7:1:true", "7:2:true", "8:1:true"]
    );
}
#[test]
fn no_auto_album_needs_no_membership_lookup() {
    let mut m = Mock::default();
    m.albums.insert("".into(), vec![vec!["1", "2"]]);
    let r = finish(&mut Scan::new(&[album("9", "旅行")]), &mut m).unwrap();
    assert_eq!(r.photos.unwrap().len(), 2);
    assert_eq!(m.requests.len(), 1);
}
#[test]
fn empty_candidates_skip_other_requests() {
    let mut m = Mock::default();
    m.albums.insert("".into(), vec![vec![]]);
    let r = finish(&mut Scan::new(&[album("9", "自動上傳")]), &mut m).unwrap();
    assert!(r.photos.unwrap().is_empty());
    assert_eq!(m.requests.len(), 1);
}
#[test]
fn incomplete_or_duplicate_pages_never_publish_candidates() {
    let mut m = Mock::default();
    m.albums.insert("".into(), vec![vec!["1"]]);
    let a = [album("7", "自動上傳")];
    assert!(finish(&mut Scan::new(&a), &mut m).is_err());
    m.albums.insert("7".into(), vec![vec!["2"], vec!["2"]]);
    assert!(finish(&mut Scan::new(&a), &mut m).is_err());
    m.albums.insert("".into(), vec![vec!["1"], vec!["1"]]);
    assert!(finish(&mut Scan::new(&[]), &mut m).is_err());
}
#[test]
fn empty_contexts_support_preview_and_last_album_removal() {
    for reply in [
        json!({"stat":"ok"}),
        json!({"stat":"ok","pool":[{"id":"9@N01"}]}),
        json!({"stat":"ok","set":[]}),
    ] {
        assert!(parse_sets(&reply).unwrap().is_empty());
        let absent =
            crate::excluded_from_source("7", &["42".into()], |_, _| parse_sets(&reply)).unwrap();
        assert!(absent.contains("42"));
    }
}
#[test]
fn contexts_ignore_groups_but_keep_album_ids() {
    assert_eq!(
        parse_sets(&json!({"stat":"ok","set":[{"id":"7"}],"pool":[{"id":"9@N01"}]})).unwrap(),
        ["7"]
    );
}
#[test]
fn context_errors_cannot_confirm_absence() {
    for reply in [
        json!({}),
        json!({"stat":"fail","code":1}),
        json!({"stat":"fail","code":98,"set":[]}),
        json!({"stat":"ok","set":null}),
        json!({"stat":"ok","set":{}}),
        json!({"stat":"ok","set":[{"id":"7"},{}]}),
        json!({"stat":"ok","pool":false}),
        json!({"stat":"ok","unexpected":[]}),
    ] {
        assert!(parse_sets(&reply).is_err());
    }
}
#[test]
fn upload_order_is_identical_above_and_below_parallel_threshold() {
    for n in [0, 1, 8191, 8192, 50000] {
        let mut rows: Vec<_> = (0..n)
            .rev()
            .map(|i| Photo {
                video: false,
                album: None,
                id: i.to_string(),
                title: String::new(),
                date: String::new(),
                uploaded: format!("2026-06-{:02}", 1 + (i * 19) % 30),
                thumb: String::new(),
                link: String::new(),
            })
            .collect();
        let mut expected: Vec<_> = rows
            .iter()
            .map(|p| (p.uploaded.clone(), p.id.clone()))
            .collect();
        expected.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        sort_by_upload(&mut rows);
        assert!(rows.into_iter().map(|p| (p.uploaded, p.id)).eq(expected));
    }
}

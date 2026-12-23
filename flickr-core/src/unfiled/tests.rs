use super::*;
use serde_json::json;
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
fn explicit_auto_membership_overrides_not_in_set_and_still_checks_other_albums() {
    let mut m = Mock::default();
    m.albums.insert("".into(), vec![vec!["1", "2", "3"]]);
    m.albums.insert("7".into(), vec![vec!["2", "3", "4"]]);
    m.albums.insert("8".into(), vec![vec!["3", "4"]]);
    let albums = [album("7", "自動上傳"), album("8", "其他")];
    let r = finish(&mut Scan::new(&albums), &mut m).unwrap();
    assert_eq!((r.plain, r.automatic), (1, 1));
    assert_eq!(
        r.photos
            .unwrap()
            .iter()
            .map(|p| (p.id.as_str(), p.album))
            .collect::<Vec<_>>(),
        [("1", Some("完全無相簿")), ("2", Some("僅自動上傳"))]
    );
}
#[test]
fn mixed_media_pages_include_videos_and_exclude_other_albums() {
    let mut m = Mock::default();
    m.videos.extend(["31", "32", "33"]);
    m.albums.insert("".into(), vec![vec!["31"], vec!["1"]]);
    m.albums
        .insert("7".into(), vec![vec!["2", "32"], vec!["3"]]);
    m.albums.insert("8".into(), vec![vec!["33", "2", "32"]]);
    let albums = [album("7", "自動上傳"), album("8", "其他")];
    let r = finish(&mut Scan::new(&albums), &mut m).unwrap();
    assert_eq!((r.plain, r.automatic), (2, 1));
    let rows = r.photos.unwrap();
    assert!(rows.iter().any(|p| p.video && p.id == "31"));
    assert_eq!(
        rows.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["1", "3", "31"]
    );
    m.albums
        .insert("7".into(), vec![vec!["2", "32"], vec!["32"]]);
    assert!(finish(&mut Scan::new(&albums), &mut m).is_err());
}
#[test]
fn union_excludes_photo_with_any_ordinary_album_and_deduplicates() {
    let mut m = Mock::default();
    m.albums.insert("".into(), vec![vec!["1"], vec!["2"]]);
    m.albums.insert("7".into(), vec![vec!["3", "4"], vec!["5"]]);
    m.albums.insert("8".into(), vec![vec!["3", "6"]]);
    m.albums
        .insert("9".into(), vec![vec!["4"], vec!["5", "10"]]);
    let mut scan = Scan::new(&[
        album("7", "自動上傳"),
        album("8", " 自動上傳 "),
        album("9", "自動上傳備份"),
    ]);
    let first = scan.advance(&mut m).unwrap();
    assert!(first.photos.is_none());
    let report = finish(&mut scan, &mut m).unwrap();
    assert_eq!((report.plain, report.automatic), (2, 2));
    let ids: Vec<_> = report.photos.unwrap().into_iter().map(|p| p.id).collect();
    assert_eq!(ids, ["1", "2", "3", "6"]);
    assert_eq!(m.requests.last().unwrap(), "9:2:true");
}
#[test]
fn no_automatic_album_needs_no_membership_lookup() {
    let mut m = Mock::default();
    m.albums.insert("".into(), vec![vec!["1", "2"]]);
    let r = finish(&mut Scan::new(&[album("9", "旅行")]), &mut m).unwrap();
    assert_eq!(r.plain, 2);
    assert_eq!(r.automatic, 0);
    assert_eq!(m.requests.len(), 1);
}
#[test]
fn contexts_ignore_pools_and_remove_another_album() {
    let sets = parse_sets(&json!({"set":[{"id":"7"}],"pool":[{"id":"9"}]})).unwrap();
    assert_eq!(sets, ["7"]);
    let mut m = Mock::default();
    m.albums.insert("".into(), vec![vec![]]);
    m.albums.insert("7".into(), vec![vec!["1", "2"]]);
    m.membership.insert("1".into(), sets);
    m.membership
        .insert("2".into(), vec!["7".into(), "8".into()]);
    let r = finish(
        &mut Scan::new(&[
            album("7", "自動上傳"),
            album("8", "旅行"),
            album("9", "作品"),
            album("10", "夜晚"),
        ]),
        &mut m,
    )
    .unwrap();
    assert_eq!(r.automatic, 1);
    assert_eq!(r.photos.unwrap()[0].id, "1");
    assert_eq!(m.requests.len(), 4);
}
#[test]
fn uncertain_membership_aborts_instead_of_publishing_partial_results() {
    let mut m = Mock::default();
    m.albums.insert("".into(), vec![vec!["1"]]);
    m.albums.insert("7".into(), vec![vec!["2"]]);
    assert!(finish(
        &mut Scan::new(&[album("7", "自動上傳"), album("9", "旅行")]),
        &mut m
    )
    .is_err());
    m.albums.insert("".into(), vec![vec!["1"], vec!["1"]]);
    assert!(finish(&mut Scan::new(&[]), &mut m).is_err());
    assert!(parse_sets(&json!({"stat":"ok"})).is_err());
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

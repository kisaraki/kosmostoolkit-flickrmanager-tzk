use flickr_core::unfiled::{automatic, Page, Reader, Scan};
use flickr_core::{Album, Api, Result};
use std::collections::HashSet;

// Only retry transient, read-only requests. Authentication, rate limits
// and inconsistent pagination always stop the test.
fn read<T>(mut f: impl FnMut() -> Result<T>) -> Result<T> {
    for delay in [2, 5] {
        match f() {
            Err(e)
                if e.starts_with("連線失敗或逾時")
                    || e.starts_with("Flickr HTTP 5")
                    || e == "無法讀取回應" =>
            {
                eprintln!("Transient network error. Retrying the same read after {delay}s.");
                std::thread::sleep(std::time::Duration::from_secs(delay));
            }
            other => return other,
        }
    }
    f()
}

// Keep only IDs in memory for an independent overlap check. Never print
// account or media identifiers, photo URLs, titles, or OAuth credentials.
struct Audit {
    api: Api,
    plain: HashSet<String>,
    auto: HashSet<String>,
    ordinary: HashSet<String>,
    auto_videos: usize,
    plain_videos: usize,
    auto_ids: HashSet<String>,
    checked: HashSet<String>,
}
impl Reader for Audit {
    fn page(&mut self, album: &str, page: u64, ids_only: bool) -> Result<Page> {
        let p = read(|| self.api.page(album, page, ids_only))?;
        let target = if album.is_empty() {
            self.plain_videos += p.videos.len() + p.photos.iter().filter(|p| p.video).count();
            &mut self.plain
        } else if self.auto_ids.contains(album) {
            self.auto_videos += p.videos.len() + p.photos.iter().filter(|p| p.video).count();
            &mut self.auto
        } else {
            &mut self.ordinary
        };
        target.extend(p.videos.iter().cloned());
        target.extend(p.photos.iter().map(|photo| photo.id.clone()));
        if ids_only && page >= p.pages {
            self.checked.insert(album.to_owned());
        } else if !ids_only && page >= p.pages {
            println!(
                "source={} total={} pages={} distinct_media={} videos={}",
                if album.is_empty() {
                    "getNotInSet"
                } else {
                    "auto"
                },
                p.total,
                p.pages,
                target.len(),
                if album.is_empty() {
                    self.plain_videos
                } else {
                    self.auto_videos
                }
            );
        }
        Ok(p)
    }
    fn sets(&mut self, photo: &str) -> Result<Vec<String>> {
        let sets = read(|| self.api.sets(photo))?;
        if sets.iter().any(|id| !self.auto_ids.contains(id)) {
            self.ordinary.insert(photo.to_owned());
        }
        Ok(sets)
    }
}
fn verify_inventory(audit: &mut Audit) -> Result<()> {
    // Compare the whole library minus all real albums against getNotInSet
    // minus Auto Upload. This extra pass is exclusive to the live probe.
    let mut photos = HashSet::new();
    let mut videos = HashSet::new();
    let mut expected = None;
    for page in 1.. {
        let p = read(|| audit.api.inventory_page(page))?;
        if expected
            .replace((p.total, p.pages))
            .is_some_and(|prev| prev != (p.total, p.pages))
            || p.photos.into_iter().any(|v| !photos.insert(v.id))
            || p.videos.into_iter().any(|id| !videos.insert(id))
        {
            return Err("圖庫分頁變動或重複，無法交叉驗證。".into());
        }
        if page % 25 == 0 {
            println!("inventory_page={page}/{}", p.pages);
        }
        if page >= p.pages {
            if photos.len() + videos.len() != p.total as usize || !photos.is_disjoint(&videos) {
                return Err("圖庫媒體筆數不一致。".into());
            }
            photos.extend(videos.iter().cloned());
            if !audit.auto.is_subset(&photos) || !audit.ordinary.is_subset(&photos) {
                return Err("圖庫與相簿內容不一致。".into());
            }
            println!(
                "all_media={} all_videos={} ordinary_union={}",
                photos.len(),
                videos.len(),
                audit.ordinary.len()
            );
            break;
        }
    }
    photos.retain(|id| !audit.ordinary.contains(id) && !audit.auto.contains(id));
    println!(
        "inventory_no_album={} inventory_auto_only={} raw_unfiled_only={}",
        photos.len(),
        audit.auto.difference(&audit.ordinary).count(),
        audit.plain.len()
    );
    if photos != audit.plain {
        return Err("圖庫差集與無相簿結果不符。".into());
    }
    Ok(())
}
fn check_unfiled(api: Api, albums: Vec<Album>) -> Result<()> {
    let mut audit = Audit {
        api,
        plain: HashSet::new(),
        auto: HashSet::new(),
        ordinary: HashSet::new(),
        checked: HashSet::new(),
        auto_videos: 0,
        plain_videos: 0,
        auto_ids: albums
            .iter()
            .filter(|a| automatic(a))
            .map(|a| a.id.clone())
            .collect(),
    };
    println!(
        "read_only={} albums={} auto_albums={}",
        !audit.api.access().can_write(),
        albums.len(),
        audit.auto_ids.len()
    );
    let mut scan = Scan::new(&albums);
    loop {
        let r = scan.advance(&mut audit)?;
        if let Some(items) = r.photos {
            let mut ids = HashSet::new();
            let overlap = audit.auto.intersection(&audit.ordinary).count();
            println!("scan_complete=true plain={} auto_only={} total={} other_albums_checked={} overlap_auto_other={} overlap_auto_not_in_set={}",r.plain,r.automatic,items.len(),audit.checked.len(),overlap,audit.auto.intersection(&audit.plain).count());
            audit.plain.retain(|id| !audit.auto.contains(id));
            if audit.checked.len() + audit.auto_ids.len() == albums.len() {
                verify_inventory(&mut audit)?;
            }
            if !audit.plain.is_disjoint(&audit.ordinary)
                || r.plain != audit.plain.len()
                || r.automatic + overlap != audit.auto.len()
                || items.len() != r.plain + r.automatic
                || items.iter().any(|p| {
                    !ids.insert(&p.id)
                        || match p.album {
                            Some("完全無相簿") => !audit.plain.contains(&p.id),
                            Some("僅自動上傳") => {
                                !audit.auto.contains(&p.id) || audit.ordinary.contains(&p.id)
                            }
                            _ => true,
                        }
                })
            {
                return Err("分類與實際相簿交集不符，請重新核對。".into());
            }
            println!("verified=true plain={} auto_only={} both_auto_and_other={} total={} steps={} calls={}",r.plain,r.automatic,overlap,items.len(),r.step,audit.api.calls);
            return Ok(());
        }
        if r.step % 25 == 0 {
            println!("step={} {}", r.step, r.status);
        }
    }
}
fn main() -> Result<()> {
    let mut api = flickr_core::auth::login(flickr_core::Access::Read, |url| {
        println!("Open {url}");
        Ok(())
    })?;
    let albums = api.albums()?;
    if std::env::args().nth(1).as_deref() == Some("--unfiled") {
        return check_unfiled(api, albums);
    }
    let pages = api.calls - 1;
    let (photos, total, _) = api.photos("", 1)?;
    if std::env::args().nth(1).as_deref() == Some("--day-check") {
        let album = albums
            .iter()
            .find(|a| automatic(a) && a.count > 500)
            .or_else(|| albums.iter().find(|a| a.count > 500))
            .ok_or("找不到大型相簿。")?;
        let sample = api.page(&album.id, 1, false)?;
        let day = sample
            .photos
            .iter()
            .find_map(|p| p.date.get(..10).filter(|d| !d.starts_with("0000")))
            .ok_or("找不到有效日期。")?;
        let group: HashSet<_> = sample
            .photos
            .iter()
            .filter(|p| p.date.starts_with(day))
            .map(|p| p.id.as_str())
            .collect();
        let mut matches = HashSet::new();
        let mut found = HashSet::new();
        let start = api.calls;
        for n in 1..=8 {
            let result = api.taken_page(day, n)?;
            for p in result.photos {
                if group.contains(p.id.as_str()) {
                    matches.insert(p.id.clone());
                }
                if !found.insert(p.id) {
                    return Err("重複 ID".into());
                }
            }
            if n >= result.pages {
                break;
            }
        }
        println!("read_only={} album_photos={} first_page_day_group={} matched={} day_reads={} downloads=0 writes=0",api.access()==flickr_core::Access::Read,album.count,group.len(),matches.len(),api.calls-start);
        if matches.len() != group.len() {
            return Err("日期結果不完整".into());
        }
        api.check_members(
            &album.id,
            &[sample.photos[0].id.clone()],
            true,
            &albums,
            "核對相簿",
            &|_| {},
        )?;
        println!("membership_verified=true");
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("--sync-check") {
        let mut titles = 0;
        let mut dates = 0;
        let mut present = 0;
        for p in photos.iter().take(5) {
            if let Some(info) = api.lookup_media(&p.id)? {
                present += 1;
                titles += usize::from(info.title == p.title);
                dates += usize::from(info.date == p.date);
            }
        }
        println!("albums={} entries={total} sample={} owned={present} titles_equal={titles} dates_equal={dates}",albums.len(),photos.len().min(5));
        if let Some(a) = albums.iter().find(|a| automatic(a)) {
            let page = api.page(&a.id, 1, false)?;
            let mut members = 0;
            for p in page.photos.iter().take(3) {
                members += usize::from(api.sets(&p.id)?.contains(&a.id));
            }
            println!(
                "auto_list={} videos={:?} auto_page={} sampled={} membership_equal={members}",
                a.count,
                a.videos,
                page.total,
                page.photos.len().min(3)
            );
            if std::env::args().nth(2).as_deref() == Some("--count-media") {
                let mut distinct = HashSet::new();
                let mut videos = 0;
                for n in 1..=page.pages {
                    let current = if n == 1 {
                        &page
                    } else {
                        &api.page(&a.id, n, true)?
                    };
                    if current.total != page.total
                        || current.pages != page.pages
                        || current
                            .videos
                            .iter()
                            .chain(current.photos.iter().map(|p| &p.id))
                            .any(|id| !distinct.insert(id.clone()))
                    {
                        return Err("相簿分頁已變動。".into());
                    }
                    videos +=
                        current.videos.len() + current.photos.iter().filter(|p| p.video).count();
                }
                println!(
                    "auto_distinct={} photos={} videos={videos}",
                    distinct.len(),
                    distinct.len() - videos
                );
            }
        }
        for (index, id) in std::env::args()
            .skip(2)
            .filter(|s| s != "--count-media")
            .enumerate()
        {
            let info = api.lookup_media(&id)?;
            println!(
                "specified_index={index} visible={} listed_first_page={}",
                info.is_some(),
                photos.iter().any(|p| p.id == id)
            );
        }
        println!(
            "read_only={} downloads=0 writes=0 calls={}",
            api.access() == flickr_core::Access::Read,
            api.calls
        );
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("--photo-check") {
        let p = photos.iter().find(|p| !p.video).ok_or("第一頁沒有照片。")?;
        let info = api.check_photo_source(&p.id)?;
        println!("verified_owner=true matching_original=true title_matches={} supported_format={} stable_revision={} read_only={} downloads=0 writes=0 calls={}",p.title==info.title,matches!(info.format.as_str(),"jpg"|"jpeg"|"png"),info.revision==api.info(&p.id)?.revision,api.access()==flickr_core::Access::Read,api.calls);
        return Ok(());
    }
    println!("Verified account=true read={} albums={} album_pages={} entries={} first_page_photos={} calls={}",!api.access().can_write(),albums.len(),pages,total,photos.len(),api.calls);
    Ok(())
}

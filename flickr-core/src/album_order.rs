use super::{Access, Album, Api, CatalogRead, Result};
use std::collections::HashSet;
use std::time::Duration;

const METHOD: &str = "flickr.photosets.orderSets";
const CHANGED: &str = "Flickr 相簿或排列已變更，未送出排序。請重新讀取網站順序後再排列。";

trait OrderService {
    fn snapshot(&mut self) -> Result<CatalogRead>;
    fn send_once(&mut self, ids: &str) -> Result<()>;
}

impl OrderService for Api {
    fn snapshot(&mut self) -> Result<CatalogRead> {
        self.fetch_catalog()
    }
    fn send_once(&mut self, ids: &str) -> Result<()> {
        self.call(METHOD, true, &[("photoset_ids", ids)])
            .map(|_| ())
    }
}

impl Api {
    pub fn order_albums(
        &mut self,
        expected: &[(String, String)],
        order: &[String],
    ) -> Result<Vec<Album>> {
        let snapshot = apply(self.access, self, expected, order, std::thread::sleep)?;
        self.bins = Some(snapshot.bins);
        Ok(snapshot.albums)
    }
}

fn apply(
    access: Access,
    service: &mut impl OrderService,
    expected: &[(String, String)],
    order: &[String],
    wait: impl Fn(Duration),
) -> Result<CatalogRead> {
    if !access.allows(METHOD) {
        return Err("儲存網站順序需要編輯與管理權限。".into());
    }
    let ids: HashSet<_> = order.iter().collect();
    if order.len() < 2
        || ids.len() != order.len()
        || order.len() != expected.len()
        || expected
            .iter()
            .any(|(id, _)| !super::okid(id) || !ids.contains(id))
    {
        return Err("相簿順序不完整或含重複項目，未送出排序。".into());
    }
    let before = service
        .snapshot()
        .map_err(|why| format!("讀取網站順序失敗，未送出排序。{why}"))?;
    if before.gap.is_some()
        || !before
            .albums
            .iter()
            .map(|a| (&a.id, &a.title))
            .eq(expected.iter().map(|(id, name)| (id, name)))
    {
        return Err(CHANGED.into());
    }
    // Flickr appends omitted sets in ID order. Replace only visible slots in the full list.
    let mut desired = before.raw_ids.clone();
    let mut positions = order.iter();
    for slot in &mut desired {
        if ids.contains(slot) {
            slot.clone_from(positions.next().ok_or(CHANGED)?);
        }
    }
    if positions.next().is_some() {
        return Err(CHANGED.into());
    }
    if desired == before.raw_ids {
        return Ok(before);
    }
    let sent = service.send_once(&desired.join(","));
    let mut cause = String::from("Flickr 仍回傳先前的相簿順序。");
    // Retry reads only. A concurrent reorder or an incomplete response never authorizes another POST.
    for delay in [0, 1200, 3200] {
        if delay > 0 {
            wait(Duration::from_millis(delay));
        }
        match service.snapshot() {
            Ok(after)
                if after.gap.is_none()
                    && after.raw_ids == desired
                    && after.albums.iter().map(|a| &a.id).eq(order.iter()) =>
            {
                return Ok(after)
            }
            Ok(after) if after.gap.is_none() && after.raw_ids == before.raw_ids => {}
            Ok(_) => {
                cause = "相簿清單不完整或其他裝置已變更排列。".into();
                break;
            }
            Err(why) => {
                cause = why;
                break;
            }
        }
        if sent.is_err() {
            break;
        }
    }
    if let Err(why) = sent {
        cause = format!("{why} {cause}");
    }
    Err(format!(
        "網站順序尚未核實，未重送排序。請先重新讀取網站順序。{cause}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::read_catalog;
    use serde_json::json;
    use std::collections::VecDeque;
    fn snapshot(ids: &[&str]) -> CatalogRead {
        read_catalog(|_,_|Ok(json!({"photosets":{"page":1,"pages":1,"total":ids.len(),"photoset":ids.iter().map(|&id|
            if id=="99" {json!({"id":id,"title":"待刪除相簿","description":"tzKflickrmanager-trash-v1 a6ecb874-f354-4615-953a-8f071b863aca 2026-12-20 cb22fc47-425e-4944-962d-f66b9e9562db"})}
            else {json!({"id":id,"title":"同名","date_create":if id=="1"{json!("123")}else{json!(456)},"date_update":"999"})}
        ).collect::<Vec<_>>()}}))).unwrap()
    }
    #[derive(Default)]
    struct Service {
        reads: VecDeque<CatalogRead>,
        writes: Vec<String>,
        timeout: bool,
    }
    impl OrderService for Service {
        fn snapshot(&mut self) -> Result<CatalogRead> {
            Ok(self.reads.pop_front().expect("unexpected catalog request"))
        }
        fn send_once(&mut self, ids: &str) -> Result<()> {
            self.writes.push(ids.into());
            if self.timeout {
                Err("逾時".into())
            } else {
                Ok(())
            }
        }
    }
    fn run(service: &mut Service, access: Access, order: &[&str]) -> Result<CatalogRead> {
        apply(
            access,
            service,
            &[("1".into(), "同名".into()), ("2".into(), "同名".into())],
            &order.iter().map(|id| id.to_string()).collect::<Vec<_>>(),
            |_| {},
        )
    }
    #[test]
    fn order_across_pages_keeps_full_precision_and_unknown_dates() {
        let ids: Vec<_> = (0..742)
            .map(|i| (72157700000000000_u64 + i).to_string())
            .collect();
        let catalog = |names: &[String]| {
            read_catalog(|page, limit| {
                let rows = names
                    .chunks(limit as usize)
                    .nth(page as usize - 1)
                    .unwrap()
                    .iter()
                    .map(|id| json!({"id":id,"title":"旅行","date_create":"0","date_update":"900"}))
                    .collect::<Vec<_>>();
                Ok(json!({"photosets":{"page":page,"pages":2,"total":742,"photoset":rows}}))
            })
            .unwrap()
        };
        let target: Vec<_> = ids.iter().cloned().rev().collect();
        let expected: Vec<_> = ids
            .iter()
            .map(|id| (id.clone(), "旅行".to_string()))
            .collect();
        let mut s = Service {
            reads: [catalog(&ids), catalog(&target)].into(),
            ..Default::default()
        };
        let result = apply(Access::Write, &mut s, &expected, &target, |_| {}).unwrap();
        assert_eq!(s.writes, [target.join(",")]);
        assert_eq!(result.raw_ids, target);
        assert_eq!(result.albums[0].created, None);
    }

    #[test]
    fn single_write_preserves_bin_and_waits_for_visible_order() {
        let before = || snapshot(&["1", "99", "2"]);
        let mut s = Service {
            reads: [before(), before(), snapshot(&["2", "99", "1"])].into(),
            ..Default::default()
        };
        let verified = run(&mut s, Access::Write, &["2", "1"]).unwrap();
        assert_eq!(s.writes, ["2,99,1"]);
        assert_eq!(verified.albums[0].created, Some(456));
        assert_eq!(verified.albums[1].created, Some(123));
        assert_eq!(verified.albums[0].updated, Some(999));
    }
    #[test]
    fn invalid_readonly_partial_or_stale_orders_never_write() {
        let mut s = Service::default();
        assert!(run(&mut s, Access::Read, &["2", "1"]).is_err());
        for invalid in [
            &["2"][..],
            &["2", "2"],
            &["@local-1", "1"],
            &["1", "3"],
            &["2", "1", "3"],
        ] {
            assert!(run(&mut s, Access::Write, invalid).is_err());
        }
        let mut partial = snapshot(&["1", "2"]);
        partial.gap = Some(crate::CatalogGap {
            reported: 3,
            received: 2,
        });
        let mut renamed = snapshot(&["1", "2"]);
        renamed.albums[0].title = "已變更".into();
        for bad in [
            partial,
            renamed,
            snapshot(&["2", "1"]),
            snapshot(&["1", "2", "3"]),
        ] {
            s.reads.push_back(bad);
            assert!(run(&mut s, Access::Delete, &["2", "1"]).is_err());
        }
        s.reads.push_back(snapshot(&["1", "2"]));
        assert!(run(&mut s, Access::Write, &["1", "2"]).is_ok());
        assert!(s.writes.is_empty());
    }
    #[test]
    fn uncertain_writes_are_never_replayed() {
        for timeout in [true, false] {
            let mut s = Service {
                reads: (0..4).map(|_| snapshot(&["1", "2"])).collect(),
                timeout,
                ..Default::default()
            };
            assert!(run(&mut s, Access::Delete, &["2", "1"])
                .unwrap_err()
                .contains("未重送"));
            assert_eq!(s.writes, ["2,1"]);
        }
    }
}

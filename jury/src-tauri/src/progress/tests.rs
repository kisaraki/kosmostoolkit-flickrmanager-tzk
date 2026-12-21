use super::*;
use crate::scan;
use serde_json::json;
use tempfile::tempdir;

fn example() -> Snapshot<usize> {
    serde_json::from_value(json!({
      "settings":{"group":"","range":["2026-01-01T00:00",""],"text":"","order":"new",
          "min":0,"top":12,"extra":3,"reviewCloud":false},
      "marks":[
        {"id":0,"star":4,"selected":true,"local":{"name":"午後","reason":"明暗有層次","advice":"排除左側雜物","scores":[14,11,8,7,12,9,8,9]},"pending":false},
        {"id":1,"star":0,"selected":false,"pending":true}
      ]
    })).unwrap()
}

fn gallery(dir: &Path) -> PathBuf {
    let root = dir.join("未公開的相簿");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("私人作品.png"), b"file-one").unwrap();
    fs::write(root.join("私人作品2.png"), b"file-two").unwrap();
    root
}
fn load(dir: &Path, root: &Path) -> (Checkpoint, Option<Restored>) {
    let (items, _) = scan(root).unwrap();
    Checkpoint::open(dir, root, &items).unwrap()
}

#[test]
fn restore_follows_files_not_indices_and_keeps_originals_untouched() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path();
    let root = gallery(dir);
    let (mut store, prior) = load(dir, &root);
    assert!(prior.is_none() && !store.path.exists());
    store.write(Some(example())).unwrap();
    let text = fs::read_to_string(&store.path).unwrap();
    assert!(
        !text.contains("私人作品") && !text.contains("未公開的相簿") && !text.contains("file-one")
    );
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
    fs::write(root.join("000.png"), b"earlier").unwrap();
    let got = load(dir, &root).1.unwrap();
    assert_eq!(got.skipped, 0);
    let m = &got.data.marks[0];
    assert!(m.selected && m.star == 4 && m.id == 1);
    assert_eq!(m.local.as_ref().unwrap().name, "午後");
    assert!(got.data.marks[1].pending && got.data.marks[1].id == 2);
    assert_eq!(got.data.settings.top, 12);
    assert_eq!(got.data.settings.range[0], "2026-01-01T00:00");
    assert!(load(dir, &gallery(&dir.join("second"))).1.is_none());
    store.write(None).unwrap();
    assert!(load(dir, &root).1.is_none());
    assert_eq!(fs::read(root.join("私人作品.png")).unwrap(), b"file-one");
}
#[test]
fn changed_and_missing_files_do_not_inherit_results() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path();
    let root = gallery(dir);
    let (mut store, _) = load(dir, &root);
    store.write(Some(example())).unwrap();
    let mut items = scan(&root).unwrap().0;
    items[0].modified = Some(std::time::UNIX_EPOCH);
    let prior = Checkpoint::open(dir, &root, &items).unwrap().1.unwrap();
    assert_eq!(prior.skipped, 1);
    assert!(prior.data.marks[0].pending);
    fs::write(root.join("私人作品.png"), b"changed-file-size").unwrap();
    fs::remove_file(root.join("私人作品2.png")).unwrap();
    let prior = load(dir, &root).1.unwrap();
    assert!(prior.data.marks.is_empty());
    assert_eq!(prior.skipped, 2);
}
#[test]
fn stale_copies_cannot_replace_or_delete_newer_progress() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path();
    let root = gallery(dir);
    let (mut a, _) = load(dir, &root);
    let (mut b, _) = load(dir, &root);
    a.write(Some(example())).unwrap();
    assert_eq!(b.write(Some(example())), Err(STALE.into()));
    let (mut c, _) = load(dir, &root);
    let mut updated = example();
    updated.settings.extra = 6;
    a.write(Some(updated)).unwrap();
    assert_eq!(c.write(None), Err(STALE.into()));
    assert_eq!(load(dir, &root).1.unwrap().data.settings.extra, 6);
}
#[test]
fn invalid_input_does_not_replace_a_good_checkpoint() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path();
    let root = gallery(dir);
    let (mut store, _) = load(dir, &root);
    store.write(Some(example())).unwrap();
    let before = fs::read(&store.path).unwrap();
    let mut value = example();
    value.marks[0].local.as_mut().unwrap().scores[1] = 16;
    assert!(store.write(Some(value)).is_err());
    let mut value = example();
    value.marks[0].star = 6;
    assert!(store.write(Some(value)).is_err());
    for bad_id in [1, 999] {
        let mut value = example();
        value.marks[0].id = bad_id;
        assert!(store.write(Some(value)).is_err());
    }
    assert_eq!(before, fs::read(&store.path).unwrap());
}
#[test]
fn corrupt_and_future_versions_are_preserved() {
    let tmp = tempdir().unwrap();
    let dir = tmp.path();
    let root = gallery(dir);
    let (mut store, _) = load(dir, &root);
    store.write(Some(example())).unwrap();
    let future = fs::read_to_string(&store.path)
        .unwrap()
        .replace("\"version\":1", "\"version\":99");
    let items = scan(&root).unwrap().0;
    for bytes in ["{", future.as_str()] {
        fs::write(&store.path, bytes).unwrap();
        assert!(Checkpoint::open(dir, &root, &items).is_err());
        assert_eq!(fs::read_to_string(&store.path).unwrap(), bytes);
    }
}

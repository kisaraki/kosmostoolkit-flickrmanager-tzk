fn main() -> Result<(), String> {
    let root = std::env::args_os().nth(1).ok_or("請傳入本機原始檔目錄")?;
    let (list, _) = frame_jury::scan(std::path::Path::new(&root))?;
    for name in std::env::args().skip(2) {
        let item = list
            .iter()
            .find(|i| i.title == name)
            .ok_or("找不到指定檔案")?;
        let review = frame_jury::judge(item)?;
        println!(
            "{} {} /100 {} {}",
            review.name,
            review.score(),
            review.reason,
            review.advice
        )
    }
    Ok(())
}

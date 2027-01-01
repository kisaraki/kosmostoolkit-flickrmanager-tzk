//! Cheap structural checks before publishing a file or filling the slide cache.
//! These don't require a second transfer or decoding a multi-megapixel original.
use super::{disk, Result};
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
};

const INVALID: &str = "檔案格式不符或內容不完整，未儲存。";
const DIMENSIONS: &str = "下載的圖片尺寸與 Flickr 回報不符，未儲存。";

pub(super) fn check(
    file: &mut File,
    extension: &str,
    expected: (u32, u32),
    original: bool,
) -> Result<()> {
    let length = file.metadata().map_err(disk)?.len();
    file.rewind().map_err(disk)?;
    let mut head = [0; 12];
    file.read_exact(&mut head).map_err(|_| INVALID)?;
    file.rewind().map_err(disk)?;
    let mut pixels = None;
    let valid = match extension {
        "mp4" | "heif" | "heic" | "avif" => {
            container(file, length, extension == "mp4").unwrap_or(false)
        }
        "jpg" | "jpeg" | "png" => {
            let png = extension == "png";
            let format = if png {
                image::ImageFormat::Png
            } else {
                image::ImageFormat::Jpeg
            };
            if image::guess_format(&head).ok() != Some(format) {
                return Err(INVALID.into());
            }
            let reader = image::ImageReader::with_format(io::BufReader::new(&mut *file), format);
            pixels = Some(reader.into_dimensions().map_err(|_| INVALID)?);
            if png {
                let mut end = [0; 12];
                file.seek(SeekFrom::End(-12)).map_err(disk)?;
                file.read_exact(&mut end).map_err(disk)?;
                &end == b"\x00\x00\x00\x00IEND\xaeB\x60\x82"
            } else {
                // A JPEG can have trailing data, including a second image. Check the
                // final scan for EOI without mistaking a thumbnail in EXIF for the image.
                let mut end = [0; 2];
                file.seek(SeekFrom::End(-2)).map_err(disk)?;
                file.read_exact(&mut end).map_err(disk)?;
                end == [0xff, 0xd9]
                    || jpeg_complete(io::BufReader::new(&mut *file)).unwrap_or(false)
            }
        }
        "gif" => {
            pixels = Some((
                u16::from_le_bytes([head[6], head[7]]) as u32,
                u16::from_le_bytes([head[8], head[9]]) as u32,
            ));
            file.seek(SeekFrom::End(-1)).map_err(disk)?;
            let mut end = [0];
            file.read_exact(&mut end).map_err(disk)?;
            head.starts_with(b"GIF8") && end == [0x3b]
        }
        "webp" => {
            head.starts_with(b"RIFF")
                && &head[8..] == b"WEBP"
                && u64::from(u32::from_le_bytes(head[4..8].try_into().unwrap())) + 8 == length
        }
        "tif" | "tiff" => image::guess_format(&head).ok() == Some(image::ImageFormat::Tiff),
        _ => false,
    };
    if !valid {
        return Err(INVALID.into());
    }
    if let Some((w, h)) = pixels {
        // Flickr may report display orientation instead of the stored EXIF axes.
        if (w, h) != expected && !(original && (h, w) == expected) {
            return Err(DIMENSIONS.into());
        }
    }
    file.rewind().map_err(disk)?;
    Ok(())
}

fn jpeg_complete(mut input: impl Read + Seek) -> io::Result<bool> {
    input.seek(SeekFrom::Start(2))?;
    let mut marker = [0; 2];
    loop {
        input.read_exact(&mut marker)?;
        if marker[0] != 0xff {
            return Ok(false);
        }
        while marker[1] == 0xff {
            input.read_exact(&mut marker[1..])?;
        }
        if marker[1] == 0xd9 {
            return Ok(false);
        }
        let scan = marker[1] == 0xda;
        let mut size = [0; 2];
        input.read_exact(&mut size)?;
        let len = u16::from_be_bytes(size);
        if len < 2 {
            return Ok(false);
        }
        input.seek(SeekFrom::Current(i64::from(len - 2)))?;
        if scan {
            break;
        }
    }
    let mut buf = [0u8; 32769];
    loop {
        let n = input.read(&mut buf[1..])?;
        if n == 0 {
            return Ok(false);
        }
        if buf[..=n].windows(2).any(|pair| pair == [0xff, 0xd9]) {
            return Ok(true);
        }
        buf[0] = buf[n];
    }
}

// Walk top-level ISO BMFF boxes. Seeking past media data keeps large videos cheap.
fn container(file: &mut File, len: u64, video: bool) -> io::Result<bool> {
    let (mut at, mut meta, mut media) = (0, false, false);
    for _ in 0..65536 {
        if at == len {
            return Ok(meta && media);
        }
        file.seek(SeekFrom::Start(at))?;
        let mut header = [0; 8];
        file.read_exact(&mut header)?;
        let kind = &header[4..];
        if at == 0 && kind != b"ftyp" {
            return Ok(false);
        }
        let (size, prefix) = match u32::from_be_bytes(header[..4].try_into().unwrap()) {
            0 => (len - at, 8),
            1 => {
                let mut large = [0; 8];
                file.read_exact(&mut large)?;
                (u64::from_be_bytes(large), 16)
            }
            n => (u64::from(n), 8),
        };
        if size < prefix || size > len - at {
            return Ok(false);
        }
        if size > prefix {
            meta |= kind == if video { b"moov" } else { b"meta" };
            media |= kind == b"mdat";
        }
        at += size;
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn png_integrity_and_display_orientation() {
        let mut f = tempfile::tempfile().unwrap();
        image::DynamicImage::new_rgb8(60, 40)
            .write_to(&mut f, image::ImageFormat::Png)
            .unwrap();
        assert!(check(&mut f, "png", (60, 40), false).is_ok());
        assert!(check(&mut f, "png", (40, 60), true).is_ok());
        assert!(check(&mut f, "png", (40, 60), false).is_err());
        assert!(check(&mut f, "jpg", (60, 40), true).is_err());
        f.set_len(f.metadata().unwrap().len() - 1).unwrap();
        assert!(check(&mut f, "png", (60, 40), true).is_err());
    }

    #[test]
    fn movie_requires_metadata_and_complete_media() {
        let mut f = tempfile::tempfile().unwrap();
        f.write_all(b"\0\0\0\x0cftypisom\0\0\0\x0cmoovdata\0\0\0\x0cmdat")
            .unwrap();
        assert!(check(&mut f, "mp4", (640, 480), false).is_err());
        f.seek(SeekFrom::End(0)).unwrap();
        f.write_all(b"data").unwrap();
        assert!(check(&mut f, "mp4", (640, 480), false).is_ok());
        assert!(check(&mut f, "heic", (640, 480), false).is_err());
    }
}

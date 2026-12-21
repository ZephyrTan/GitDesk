use super::{
    command, hash, protected, root, safe_path, verify_oid, Change, Result, GIT_ERROR, STALE,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    ffi::CString,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    os::unix::{ffi::OsStrExt, io::AsRawFd},
    path::Path,
    process::Stdio,
    time::Duration,
};
use wait_timeout::ChildExt;

const INLINE: u64 = 1024 * 1024;
const PAGE: u64 = 8192;
const IMAGE: u64 = 8 * INLINE;
// Keep at most 8 MiB of page hashes per side. Direct page access remains available beyond this.
const MAX_PAGES: usize = 262144;
const STALE_PAGE: &str = "该页已失效，请刷新文件";

#[derive(Default)]
pub(super) struct Content {
    pub(super) digest: String,
    size: u64,
    bytes: Vec<u8>,
    pages: Vec<[u8; 32]>,
}

// The scan and the commit verifier only need the digest. Detail also collects a
// window and the page hashes needed to navigate changes, never the whole large blob.
fn collect(mut input: impl Read, size: u64, offset: Option<u64>) -> Result<Content> {
    let mut data = Content {
        size,
        ..Default::default()
    };
    let mut sha = Sha256::new();
    let mut buf = [0; PAGE as usize];
    let mut pos = 0;
    let mut keep = size <= INLINE;
    while pos < size {
        let n = (size - pos).min(PAGE);
        let part = &mut buf[..n as usize];
        input.read_exact(part).map_err(|_| STALE)?;
        sha.update(&*part);
        if let Some(start) = offset {
            if data.pages.len() < MAX_PAGES {
                data.pages.push(Sha256::digest(&*part).into());
            }
            if pos == 0 && start == 0 && size <= IMAGE && raster(part).is_some() {
                keep = true;
            }
            if keep || pos == start {
                data.bytes.extend_from_slice(part);
            } else if pos == start + PAGE {
                // A multibyte character that starts on this page may end on the next.
                data.bytes.extend_from_slice(&part[..part.len().min(4)]);
            }
        }
        pos += n;
    }
    data.digest = format!("{:x}", sha.finalize());
    Ok(data)
}

// Git stores a symlink's target name. Anchor readlinkat to a verified parent
// so a replaced path component can never redirect us into another directory.
fn link_bytes(path: &Path) -> Result<Vec<u8>> {
    let parent = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_DIRECTORY | libc::O_NONBLOCK)
        .open(path.parent().ok_or(STALE)?)
        .map_err(|_| STALE)?;
    let name = CString::new(path.file_name().ok_or(STALE)?.as_bytes()).map_err(|_| STALE)?;
    let mut bytes = vec![0u8; libc::PATH_MAX as usize + 1];
    // SAFETY: parent and NUL-terminated name outlive the call. The output buffer
    // is writable for exactly bytes.len() bytes. readlinkat does not follow the link.
    let n = unsafe {
        libc::readlinkat(
            parent.as_raw_fd(),
            name.as_ptr(),
            bytes.as_mut_ptr().cast(),
            bytes.len(),
        )
    };
    if n < 0 || n as usize >= bytes.len() {
        return Err(STALE.into());
    }
    bytes.truncate(n as usize);
    Ok(bytes)
}

pub(crate) fn regular_file(path: &Path) -> Result<(fs::File, fs::Metadata)> {
    // Darwin O_NOFOLLOW_ANY | O_NONBLOCK, including all parent components.
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "无法读取文件或路径包含链接")?;
    let meta = f.metadata().map_err(|_| STALE)?;
    if !meta.is_file() {
        return Err(STALE.into());
    }
    Ok((f, meta))
}

pub(super) fn disk(dir: &Path, path: &str, offset: Option<u64>) -> Result<(Content, String)> {
    safe_path(path)?;
    let path = dir.join(path);
    let entry = fs::symlink_metadata(&path).map_err(|_| STALE)?;
    if entry.is_symlink() {
        let bytes = link_bytes(&path)?;
        return Ok((
            collect(bytes.as_slice(), bytes.len() as u64, offset)?,
            "120000".into(),
        ));
    }
    if !entry.is_file() {
        return Err("目录、子模块或特殊设备无法作为文件读取".into());
    }
    let (mut f, meta) = regular_file(&path)?;
    let mode = if meta.permissions().mode() & 0o111 != 0 {
        "100755"
    } else {
        "100644"
    };
    let data = collect(&mut f, meta.len(), offset)?;
    let end = f.metadata().map_err(|_| STALE)?;
    if meta.len() != end.len()
        || meta.modified().ok() != end.modified().ok()
        || meta.permissions() != end.permissions()
    {
        return Err(STALE.into());
    }
    Ok((data, mode.into()))
}

// Git batch framing is ASCII headers followed by exactly size bytes and one LF.
// Consume one object at a time so neither invalid UTF-8 nor a long diff can corrupt framing.
fn objects(dir: &Path, ids: &[&str], offset: Option<u64>) -> Result<Vec<Content>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    if ids.iter().any(|s| !verify_oid(s)) {
        return Err("对象标识无效".into());
    }
    let mut child = command(dir)
        .args([
            "--no-optional-locks",
            "--no-replace-objects",
            "cat-file",
            "--batch",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| GIT_ERROR)?;
    let mut stdin = child.stdin.take().ok_or(GIT_ERROR)?;
    let stdout = child.stdout.take().ok_or(GIT_ERROR)?;
    std::thread::scope(|scope| {
        let writer = scope.spawn(move || -> Result<()> {
            for id in ids {
                writeln!(stdin, "{id}").map_err(|_| GIT_ERROR)?;
            }
            Ok(())
        });
        let reader = scope.spawn(move || -> Result<Vec<Content>> {
            let mut input = BufReader::new(stdout);
            let mut out = Vec::with_capacity(ids.len());
            for id in ids {
                let mut header = String::new();
                input
                    .by_ref()
                    .take(128)
                    .read_line(&mut header)
                    .map_err(|_| GIT_ERROR)?;
                let size = header
                    .strip_prefix(&format!("{id} blob "))
                    .and_then(|h| h.strip_suffix('\n'))
                    .and_then(|s| s.parse::<u64>().ok())
                    .ok_or(GIT_ERROR)?;
                out.push(collect(&mut input, size, offset)?);
                let mut sep = [0];
                input.read_exact(&mut sep).map_err(|_| GIT_ERROR)?;
                if sep[0] != b'\n' {
                    return Err(GIT_ERROR.into());
                }
            }
            Ok(out)
        });
        let Ok(Some(status)) = child.wait_timeout(Duration::from_secs(90)) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("读取 Git 文件超时，请重试".into());
        };
        if !status.success() {
            return Err(GIT_ERROR.into());
        }
        writer.join().map_err(|_| GIT_ERROR)??;
        reader.join().map_err(|_| GIT_ERROR)?
    })
}
pub(crate) fn verify_blobs(dir: &Path, batch: &[(String, String)]) -> Result<()> {
    let ids = batch.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>();
    let blobs = objects(dir, &ids, None)?;
    if blobs
        .iter()
        .zip(batch)
        .any(|(data, (_, digest))| data.digest != *digest)
    {
        return Err("Git 转换后的内容与所选文件不一致。请先暂存并核对暂存版本。".into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub before: String,
    pub after: String,
    pub identical: bool,
    pub local_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes: Option<BytePage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BytePage {
    pub offset: u64,
    pub step: u64,
    pub before_size: u64,
    pub after_size: u64,
    pub prev_change: Option<u64>,
    pub next_change: Option<u64>,
    pub before_image: Option<String>,
    pub after_image: Option<String>,
}

impl Content {
    fn text(&self) -> Option<&str> {
        (self.size <= INLINE
            && !self
                .bytes
                .iter()
                .any(|c| *c < 32 && ![9, 10, 13].contains(c)))
        .then(|| std::str::from_utf8(&self.bytes).ok())
        .flatten()
    }
    fn page(&self, offset: u64) -> String {
        let start = if self.size <= INLINE {
            offset.min(self.size) as usize
        } else {
            0
        };
        STANDARD.encode(&self.bytes[start..self.bytes.len().min(start + PAGE as usize + 4)])
    }
    fn image(&self) -> Option<String> {
        if self.size > IMAGE || self.bytes.len() as u64 != self.size {
            return None;
        }
        let mime = raster(&self.bytes)?;
        Some(format!(
            "data:image/{mime};base64,{}",
            STANDARD.encode(&self.bytes)
        ))
    }
}

fn raster(bytes: &[u8]) -> Option<&'static str> {
    Some(match bytes {
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => "png",
        [255, 216, 255, ..] => "jpeg",
        [71, 73, 70, 56, 55 | 57, 97, ..] => "gif",
        [82, 73, 70, 70, _, _, _, _, 87, 69, 66, 80, ..] => "webp",
        _ => return None,
    })
}

pub fn detail_page(path: &str, f: &Change, staged: bool, offset: u64) -> Result<Detail> {
    let dir = root(path)?;
    safe_path(&f.path)?;
    if !f.issue.is_empty() || (staged && !f.staged) {
        return Err(STALE.into());
    }
    if !offset.is_multiple_of(PAGE) || offset > (1 << 53) - PAGE {
        return Err(STALE_PAGE.into());
    }
    let same_base = !staged
        && f.staged
        && f.head == f.old
        && f.head_mode == f.old_mode
        && f.index_mode == f.mode;
    let left = if staged { &f.head } else { &f.old };
    let right = if staged || same_base { &f.index } else { "" };
    let ids = [left.as_str(), right]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let mut blobs = objects(&dir, &ids, Some(offset))?.into_iter();
    let mut get = |id: &str| -> Result<Content> {
        if id.is_empty() {
            Ok(Content {
                digest: hash(&[]),
                ..Default::default()
            })
        } else {
            blobs.next().ok_or_else(|| STALE.into())
        }
    };
    let before = get(left)?;
    let index = get(right)?;
    let identical = same_base
        && if f.kind == "D" {
            right.is_empty()
        } else {
            !right.is_empty() && f.digest == index.digest
        };
    let after = if staged {
        index
    } else if f.kind == "D" {
        get("")?
    } else {
        let (work, mode) = disk(&dir, &f.path, Some(offset))?;
        if work.digest != f.digest || mode != f.mode {
            return Err(STALE.into());
        }
        work
    };
    let local_only = protected(&f.path) || f.is_link();
    if offset == 0 {
        if let (Some(a), Some(b)) = (before.text(), after.text()) {
            return Ok(Detail {
                before: a.to_owned(),
                after: b.to_owned(),
                identical,
                local_only,
                bytes: None,
            });
        }
    }
    if offset >= before.size.max(after.size) {
        return Err(STALE_PAGE.into());
    }
    let page = (offset / PAGE) as usize;
    let count = before.pages.len().max(after.pages.len());
    let changed = |i: &usize| before.pages.get(*i) != after.pages.get(*i);
    let start = |i: usize| i as u64 * PAGE;
    let bytes = BytePage {
        offset,
        step: PAGE,
        before_size: before.size,
        after_size: after.size,
        prev_change: (0..page.min(count)).rev().find(changed).map(start),
        next_change: (page + 1..count).find(changed).map(start),
        before_image: (offset == 0).then(|| before.image()).flatten(),
        after_image: (offset == 0).then(|| after.image()).flatten(),
    };
    Ok(Detail {
        before: before.page(offset),
        after: after.page(offset),
        identical,
        local_only,
        bytes: Some(bytes),
    })
}

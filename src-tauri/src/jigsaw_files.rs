use crate::structures::{JavaTemplate, decode_java_template};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};
use tauri::ipc::Response;

const MAX_ENTRIES: usize = 50_000;
const MAX_DEPTH: usize = 32;

fn message(error: std::io::Error) -> String {
    error.to_string()
}

fn collect(
    base: &Path,
    folder: &Path,
    extension: &str,
    depth: usize,
    remaining: &mut usize,
    files: &mut Vec<String>,
) -> Result<(), String> {
    let entries = match fs::symlink_metadata(folder) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
            fs::read_dir(folder).map_err(message)?
        }
        Ok(_) => return Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(message(error)),
    };
    if depth > MAX_DEPTH {
        return Err("数据包目录嵌套过深。".into());
    }
    for entry in entries {
        *remaining = remaining.checked_sub(1).ok_or("数据包目录条目过多。")?;
        let entry = entry.map_err(message)?;
        let kind = entry.file_type().map_err(message)?;
        let path = entry.path();
        if kind.is_dir() {
            collect(base, &path, extension, depth + 1, remaining, files)?;
        } else if kind.is_file() && path.extension().is_some_and(|value| value == extension) {
            let relative = path.strip_prefix(base).map_err(|error| error.to_string())?;
            if let Some(text) = relative.to_str() {
                files.push(text.replace('\\', "/"));
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn list_jigsaw_files(path: PathBuf) -> Result<Vec<String>, String> {
    if !path.is_absolute() {
        return Err("请提供数据包目录的绝对路径。".into());
    }
    crate::file_io(move || {
        let data = path.join("data");
        if !fs::symlink_metadata(&data).map_err(message)?.is_dir() {
            return Err("数据包目录中缺少 data 文件夹。".into());
        }
        let mut files = Vec::new();
        let mut remaining = MAX_ENTRIES;
        for entry in fs::read_dir(data).map_err(message)? {
            remaining = remaining.checked_sub(1).ok_or("数据包目录条目过多。")?;
            let entry = entry.map_err(message)?;
            if !entry.file_type().map_err(message)?.is_dir() {
                continue;
            }
            let namespace = entry.path();
            let worldgen = namespace.join("worldgen");
            if fs::symlink_metadata(&worldgen).is_ok_and(|meta| meta.is_dir()) {
                for name in ["structure", "template_pool"] {
                    collect(
                        &path,
                        &worldgen.join(name),
                        "json",
                        0,
                        &mut remaining,
                        &mut files,
                    )?;
                }
            }
            for name in ["structure", "structures"] {
                collect(
                    &path,
                    &namespace.join(name),
                    "nbt",
                    0,
                    &mut remaining,
                    &mut files,
                )?;
            }
        }
        files.sort_unstable();
        Ok(files)
    })
    .await
}

fn read_jigsaw_file(path: &Path, extension: &str, limit: u64) -> Result<Vec<u8>, String> {
    if !path.is_absolute() {
        return Err("请提供结构生成资源的绝对路径。".into());
    }
    if !path
        .extension()
        .is_some_and(|value| value.eq_ignore_ascii_case(extension))
    {
        return Err(format!("请选择 .{extension} 结构生成资源。"));
    }
    let meta = fs::metadata(path).map_err(message)?;
    if !meta.is_file() || meta.len() > limit {
        return Err("结构生成资源不是文件或超过允许大小。".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(message)?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(message)?;
    if bytes.len() as u64 > limit {
        return Err("结构生成资源超过允许大小。".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn read_jigsaw_config(path: PathBuf) -> Result<Response, String> {
    crate::file_io(move || read_jigsaw_file(&path, "json", 4 * 1024 * 1024))
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn read_jigsaw_template(path: PathBuf) -> Result<JavaTemplate, String> {
    crate::file_io(move || decode_java_template(&read_jigsaw_file(&path, "nbt", 32 * 1024 * 1024)?))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_returns_only_worldgen_and_template_files() {
        let root = tempfile::tempdir().unwrap();
        for name in [
            "data/example/worldgen/structure/nested/site.json",
            "data/example/worldgen/template_pool/room.json",
            "data/example/structure/room.nbt",
            "data/example/structures/legacy.nbt",
            "data/example/loot_table/ignore.json",
        ] {
            let path = root.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"fixture").unwrap();
        }
        let files = tauri::async_runtime::block_on(list_jigsaw_files(root.path().into())).unwrap();
        assert_eq!(
            files,
            [
                "data/example/structure/room.nbt",
                "data/example/structures/legacy.nbt",
                "data/example/worldgen/structure/nested/site.json",
                "data/example/worldgen/template_pool/room.json",
            ]
        );
    }
}

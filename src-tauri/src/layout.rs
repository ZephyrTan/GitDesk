use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io, path::Path};

pub type Panes = BTreeMap<String, f64>;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Layout {
    pub window: Option<[u32; 2]>,
    pub panes: Panes,
}

pub fn valid_panes(mut panes: Panes) -> Panes {
    panes.retain(|key, v| match key.as_str() {
        "diff" | "ours" | "theirs" => *v > 0.0 && *v < 1.0,
        "files" | "operations" | "scripts" | "dock" | "parked" | "gitWidth" | "gitHeight"
        | "mergeWidth" | "mergeHeight" => (1.0..=65536.0).contains(v),
        _ => false,
    });
    panes
}

impl Layout {
    pub fn read(path: &Path) -> Self {
        let mut data: Self = fs::symlink_metadata(path)
            .ok()
            .filter(|m| m.is_file() && m.len() <= 4096)
            .and_then(|_| fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        data.window = data
            .window
            .filter(|[w, h]| (960..=65536).contains(w) && (610..=65536).contains(h));
        data.panes = valid_panes(data.panes);
        data
    }

    pub fn fitted(&self, [max_w, max_h]: [u32; 2]) -> Option<[u32; 2]> {
        self.window
            .map(|[w, h]| [w.min(max_w.max(960)), h.min(max_h.max(610))])
    }

    pub fn write(&self, path: &Path) -> io::Result<()> {
        let mut tmp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        serde_json::to_writer(tmp.as_file_mut(), self)?;
        tmp.persist(path)?;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_keeps_window_and_panes_but_reset_removes_only_selected_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("layout-v1.json");
        let mut state = Layout::read(&path);
        assert_eq!(state.window, None);
        state.window = Some([1380, 820]);
        state.panes = Panes::from([
            ("dock".into(), 340.),
            ("diff".into(), 0.6),
            ("parked".into(), 385.),
        ]);
        state.write(&path).unwrap();
        let mut again = Layout::read(&path);
        assert_eq!(again.window, state.window);
        assert_eq!(again.panes, state.panes);
        again.panes.remove("parked");
        again.write(&path).unwrap();
        assert_eq!(
            Layout::read(&path).panes,
            Panes::from([("dock".into(), 340.), ("diff".into(), 0.6)])
        );
        again.panes.remove("diff");
        again.write(&path).unwrap();
        assert_eq!(
            Layout::read(&path).panes,
            Panes::from([("dock".into(), 340.)])
        );
        assert!(!dir.path().join("review-v1.json").exists());
    }

    #[test]
    fn invalid_entries_fall_back_without_losing_valid_sizes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("layout-v1.json");
        std::fs::write(
            &path,
            r#"{"window":[0,0],"panes":{"files":360,"diff":1.2,"dock":-20,"extra":2}}"#,
        )
        .unwrap();
        let state = Layout::read(&path);
        assert!(state.window.is_none());
        assert_eq!(state.panes, Panes::from([("files".into(), 360.)]));
        std::fs::write(&path, b"{").unwrap();
        assert!(Layout::read(&path).panes.is_empty());
    }

    #[test]
    fn smaller_screen_does_not_overwrite_preferred_window() {
        let state = Layout {
            window: Some([1600, 920]),
            ..Default::default()
        };
        assert_eq!(state.fitted([1280, 750]), Some([1280, 750]));
        assert_eq!(state.fitted([2000, 1200]), Some([1600, 920]));
    }
}

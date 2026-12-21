use super::*;
use crate::repo;
use std::{fs, os::unix::fs::PermissionsExt, path::Path};
use tempfile::{tempdir, TempDir};
struct Fixture {
    _temp: TempDir,
    path: String,
    access: Access,
}
fn raw(path: &Path, args: &[&str]) -> String {
    let o = repo::command(path).args(args).output().unwrap();
    assert!(o.status.success(), "fixture command {args:?} failed");
    String::from_utf8(o.stdout)
        .unwrap()
        .trim_end_matches('\n')
        .to_string()
}
impl Fixture {
    fn new(initial: bool) -> Self {
        let t = tempdir().unwrap();
        let path = t
            .path()
            .canonicalize()
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let f = Self {
            _temp: t,
            path: path.clone(),
            access: Access {
                sources: vec![Source {
                    root: path,
                    base: "HEAD".into(),
                    node: None,
                }],
                ..Default::default()
            },
        };
        f.git(&["init", "-b", "topic"]);
        f.git(&["config", "user.name", "Fixture"]);
        f.git(&["config", "user.email", "fixture@example.invalid"]);
        if initial {
            f.save("a", "base\n");
            f.save("delete", "remove");
            f.git(&["add", "--", "a", "delete"]);
            f.git(&["commit", "-m", "baseline"]);
        }
        f
    }
    fn dir(&self) -> &Path {
        Path::new(&self.path)
    }
    fn save(&self, path: &str, s: &str) {
        fs::write(self.dir().join(path), s).unwrap()
    }
    fn git(&self, args: &[&str]) -> String {
        raw(self.dir(), args)
    }
    fn request(&self, action: Action) -> Request {
        let r = Repository::open(&self.path).unwrap();
        Request {
            path: self.path.clone(),
            head: r.head().unwrap(),
            branch: r.branch().unwrap(),
            action,
        }
    }
    fn preview(&self, q: &Request) -> Preview {
        preview(&self.access, q).unwrap()
    }
    fn run(&self, action: Action) {
        let q = self.request(action);
        let p = self.preview(&q);
        assert!(p.blocked.is_empty(), "{}", p.blocked);
        execute(&self.access, &q, &p.token, &p.branch).unwrap();
    }
    fn picks(&mut self, chosen: &[&str]) -> Request {
        let s = repo::scan(&self.path, "HEAD").unwrap();
        let mut files = vec![];
        for f in s.files {
            if chosen.contains(&f.path.as_str()) {
                let key =
                    serde_json::to_string(&[&self.path, &s.branch, &s.base, &f.path]).unwrap();
                self.access.marks.insert(key.clone(), f.version.clone());
                if f.staged {
                    self.access
                        .marks
                        .insert(format!("{key}#"), f.stage_version.clone());
                }
                files.push(Pick {
                    path: f.path,
                    version: f.version,
                    stage_version: f.stage_version,
                    blocks: None,
                });
            }
        }
        assert_eq!(files.len(), chosen.len());
        self.request(Action::Commit {
            files,
            message: "验证所选改动".into(),
        })
    }
}
#[test]
fn selected_only_preserves_index_and_later_edits() {
    let mut f = Fixture::new(true);
    f.save("a", "staged");
    f.save("other", "keep");
    f.git(&["add", "--", "a", "other"]);
    f.save("a", "disk");
    f.save("new [1]\n文件", "hello\n\n");
    f.save("empty", "");
    f.save(":(glob)*", "literal");
    fs::remove_file(f.dir().join("delete")).unwrap();
    let q = f.picks(&["a", "delete", "new [1]\n文件", "empty", ":(glob)*"]);
    f.run(q.action);
    assert_eq!(f.git(&["show", "HEAD:a"]), "staged");
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "other");
    assert_eq!(f.git(&["diff", "--name-only"]), "a");
    assert_eq!(fs::read_to_string(f.dir().join("a")).unwrap(), "disk");
    assert_eq!(f.git(&["show", "HEAD:new [1]\n文件"]), "hello");
    assert_eq!(f.git(&["show", "HEAD::(glob)*"]), "literal");
    assert_eq!(
        f.git(&["ls-tree", "--name-only", "HEAD", "--", "delete"]),
        ""
    );
    assert!(!f.dir().join(".git/index.lock").exists());
}
#[test]
fn initial_commit() {
    let mut f = Fixture::new(false);
    f.save("a", "first\n");
    let q = f.picks(&["a"]);
    f.run(q.action);
    assert_eq!(f.git(&["status", "--porcelain"]), "");
    assert_eq!(f.git(&["show", "HEAD:a"]), "first");
}
#[test]
fn review_and_notes_are_informational_but_scope_and_versions_are_required() {
    let mut f = Fixture::new(true);
    f.save("a", "v1");
    let q = f.picks(&["a"]);
    let p = f.preview(&q);
    f.access.notes.push(Note {
        path: "a".into(),
        root: f.path.clone(),
        branch: "topic".into(),
        resolved: false,
    });
    let annotated = f.preview(&q);
    assert!(annotated.files[0].contains("有批注"));
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    f.access.notes.clear();
    f.save("a", "v2");
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    let q = f.picks(&["a"]);
    f.access.marks.clear();
    assert!(f.preview(&q).files[0].contains("未审阅"));
    assert!(info(&Access::default(), &f.path, "").is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "");
}
#[test]
fn commit_hooks_can_veto() {
    let mut f = Fixture::new(true);
    f.save("a", "new");
    let q = f.picks(&["a"]);
    f.save(".git/hooks/pre-commit", "#!/bin/sh\nexit 1\n");
    fs::set_permissions(
        f.dir().join(".git/hooks/pre-commit"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let before = fs::read(f.dir().join(".git/index")).unwrap();
    let p = f.preview(&q);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    assert_eq!(fs::read(f.dir().join(".git/index")).unwrap(), before);
    assert!(!f.dir().join(".git/index.lock").exists());
}
#[test]
fn local_push_fetch_and_nonfastforward() {
    let mut f = Fixture::new(true);
    let d = tempdir().unwrap();
    raw(d.path(), &["init", "--bare", "-b", "topic"]);
    f.git(&["remote", "add", "origin", d.path().to_str().unwrap()]);
    let push = Action::Push {
        remote: "origin".into(),
    };
    // Another remote may already point to HEAD. The initial preview must still show its history.
    f.git(&["update-ref", "refs/remotes/elsewhere/topic", "HEAD"]);
    let first = f.preview(&f.request(push.clone()));
    assert_eq!(first.commits[0].id, f.git(&["rev-parse", "HEAD"]));
    f.run(push.clone());
    assert_eq!(
        raw(d.path(), &["rev-parse", "refs/heads/topic"]),
        f.git(&["rev-parse", "HEAD"])
    );
    f.save("a", "next\n");
    let q = f.picks(&["a"]);
    f.run(q.action);
    f.run(push.clone());
    assert_eq!(
        f.preview(&f.request(push.clone())).blocked,
        "远端已是这个版本，无需推送。"
    );
    f.git(&["branch", "older", "HEAD~1"]);
    f.run(Action::Switch {
        source: "refs/heads/older".into(),
    });
    f.run(Action::Fetch {
        remote: "origin".into(),
    });
    assert_eq!(
        f.git(&["rev-parse", "origin/topic"]),
        raw(d.path(), &["rev-parse", "HEAD"])
    );
    let other = Fixture::new(true);
    other.git(&["remote", "add", "origin", d.path().to_str().unwrap()]);
    assert!(preview(&other.access, &other.request(push)).is_err());
}
#[test]
fn branch_switch_ff_three_way_and_pick() {
    let mut f = Fixture::new(true);
    f.run(Action::Create {
        name: "next".into(),
    });
    f.save("new", "one");
    let q = f.picks(&["new"]);
    f.run(q.action);
    f.run(Action::Switch {
        source: "refs/heads/topic".into(),
    });
    f.run(Action::Merge {
        source: "refs/heads/next".into(),
    });
    assert_eq!(f.git(&["rev-parse", "HEAD"]), f.git(&["rev-parse", "next"]));
    f.save("a", "left");
    let q = f.picks(&["a"]);
    f.run(q.action);
    f.run(Action::Switch {
        source: "refs/heads/next".into(),
    });
    f.save("new", "right");
    let q = f.picks(&["new"]);
    f.run(q.action);
    f.run(Action::Merge {
        source: "refs/heads/topic".into(),
    });
    assert_eq!(
        f.git(&["log", "-1", "--format=%P"])
            .split_whitespace()
            .count(),
        2
    );
    f.save("pick", "three");
    let q = f.picks(&["pick"]);
    f.run(q.action);
    let sha = f.git(&["rev-parse", "HEAD"]);
    f.run(Action::Switch {
        source: "refs/heads/topic".into(),
    });
    f.run(Action::CherryPick { sha });
    assert_eq!(f.git(&["show", "HEAD:pick"]), "three");
}
#[test]
fn conflict_preview_and_dirty_guard() {
    let f = Fixture::new(true);
    f.git(&["switch", "-c", "release"]);
    f.save("a", "left");
    f.git(&["commit", "-am", "left"]);
    f.git(&["switch", "topic"]);
    f.save("a", "right");
    f.git(&["commit", "-am", "right"]);
    let q = f.request(Action::Merge {
        source: "refs/heads/release".into(),
    });
    let p = f.preview(&q);
    assert!(!p.blocked.is_empty());
    assert_eq!(p.files, vec!["a"]);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert!(!f.dir().join(".git/MERGE_HEAD").exists());
    f.save("pending", "new");
    assert!(preview(&f.access, &q).is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
}
#[test]
fn protected_and_bad_target() {
    let mut f = Fixture::new(true);
    f.git(&["branch", "-m", "test"]);
    f.save("a", "new");
    let q = f.picks(&["a"]);
    let p = f.preview(&q);
    assert!(p.protect);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert!(preview(
        &f.access,
        &f.request(Action::Push {
            remote: "--all".into()
        })
    )
    .is_err());
    assert!(preview(
        &f.access,
        &f.request(Action::Create {
            name: "-abc".into()
        })
    )
    .is_err());
    assert!(preview(&f.access, &f.request(Action::Create { name: "..".into() })).is_err());
}
#[test]
fn changed_remote_or_advanced_source_invalidates_plan() {
    let mut f = Fixture::new(true);
    let a = tempdir().unwrap();
    let b = tempdir().unwrap();
    for t in [&a, &b] {
        raw(t.path(), &["init", "--bare", "-b", "topic"]);
    }
    f.git(&["remote", "add", "origin", a.path().to_str().unwrap()]);
    let q = f.request(Action::Push {
        remote: "origin".into(),
    });
    let p = f.preview(&q);
    f.git(&["remote", "set-url", "origin", b.path().to_str().unwrap()]);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    for t in [&a, &b] {
        assert_eq!(raw(t.path(), &["for-each-ref", "refs/heads"]), "");
    }
    f.git(&["switch", "-c", "incoming"]);
    f.save("a", "new");
    let first = f.picks(&["a"]);
    f.run(first.action);
    f.git(&["switch", "topic"]);
    let q = f.request(Action::Merge {
        source: "refs/heads/incoming".into(),
    });
    let p = f.preview(&q);
    f.git(&["switch", "incoming"]);
    f.save("a", "later");
    f.git(&["commit", "-am", "later"]);
    f.git(&["switch", "topic"]);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
}
#[test]
fn identical_branch_and_tag_names() {
    let f = Fixture::new(true);
    f.git(&["tag", "topic"]);
    assert_eq!(info(&f.access, &f.path, "").unwrap().branch, "topic");
    assert_eq!(repo::scan(&f.path, "HEAD").unwrap().branch, "topic");
}
#[test]
fn large_commit_preview() {
    let mut f = Fixture::new(true);
    let names: Vec<_> = (0..1000).map(|n| format!("src-{n:04}.ts")).collect();
    for name in &names {
        f.save(name, &"x".repeat(1024));
    }
    let q = f.picks(&names.iter().map(String::as_str).collect::<Vec<_>>());
    let mut samples = vec![];
    for _ in 0..20 {
        let t = std::time::Instant::now();
        let plan = f.preview(&q);
        assert_eq!(plan.files.len(), 1000);
        assert!(plan.blocked.is_empty());
        samples.push(t.elapsed().as_millis());
    }
    samples.sort();
    println!(
        "1000 files x 20 commit previews, median {}ms p95 {}ms",
        samples[9], samples[18]
    );
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "");
}

fn mixed_conflicts() -> (Fixture, Request, Preview) {
    let f = Fixture::new(true);
    f.git(&["switch", "-c", "incoming"]);
    f.save("a", "new from other\n");
    f.save("first [new].ts", "right\n");
    f.save("auto", "untouched\n");
    f.git(&["rm", "delete"]);
    f.git(&["add", "--", "a", "first [new].ts", "auto"]);
    f.git(&["commit", "-m", "incoming"]);
    f.git(&["switch", "topic"]);
    f.save("first [new].ts", "left\n");
    f.save("delete", "keep\n");
    f.save("a", "local\n");
    f.git(&["add", "--", "a", "delete", "first [new].ts"]);
    f.git(&["commit", "-m", "local"]);
    let q = f.request(Action::Merge {
        source: "refs/heads/incoming".into(),
    });
    let p = f.preview(&q);
    assert_eq!(p.conflicts.len(), 3, "{}", p.blocked);
    assert!(p.conflicts[0].merged.contains("|||||||"));
    assert_eq!(p.conflicts[1].theirs, None);
    assert!(p.conflicts[2].base.is_none());
    (f, q, p)
}
fn solutions(p: &Preview) -> Action {
    Action::Resolve {
        source: "refs/heads/incoming".into(),
        original: p.token.clone(),
        files: vec![
            Resolution {
                path: "a".into(),
                content: Some("manual\n".into()),
            },
            Resolution {
                path: "delete".into(),
                content: None,
            },
            Resolution {
                path: "first [new].ts".into(),
                content: Some("left\nright\n".into()),
            },
        ],
    }
}
#[test]
fn resolve_text_add_delete_and_preserve_automatic_changes() {
    let (f, _, p) = mixed_conflicts();
    let action = solutions(&p);
    let preview = f.preview(&f.request(action.clone()));
    assert!(preview.blocked.is_empty());
    assert!(preview.files.contains(&"auto".to_string()));
    assert_eq!(f.git(&["status", "--porcelain"]), "");
    assert!(!f.dir().join(".git/MERGE_HEAD").exists());
    f.run(action);
    assert_eq!(f.git(&["show", "HEAD:a"]), "manual");
    assert_eq!(f.git(&["show", "HEAD:first [new].ts"]), "left\nright");
    assert_eq!(f.git(&["show", "HEAD:auto"]), "untouched");
    assert!(!f.dir().join("delete").exists());
    assert_eq!(f.git(&["status", "--porcelain"]), "");
    assert_eq!(f.git(&["rev-parse", "HEAD^1"]), p.head);
    assert_eq!(f.git(&["rev-parse", "HEAD^2"]), p.other);
}
#[test]
fn reject_missing_injected_unresolved_stale_and_dirty_solutions() {
    let (f, q, p) = mixed_conflicts();
    for kind in 0..4 {
        let mut a = solutions(&p);
        if let Action::Resolve { files, .. } = &mut a {
            match kind {
                0 => {
                    files.pop();
                }
                1 => files[0].path = "../unsafe".into(),
                2 => files[0].content = Some("<<<<<<< HEAD\n".into()),
                _ => files[0].content = None,
            }
        }
        assert!(preview(&f.access, &f.request(a)).is_err())
    }
    let ready = f.request(solutions(&p));
    let plan = f.preview(&ready);
    f.save("pending", "do not overwrite");
    assert!(execute(&f.access, &ready, &plan.token, "").is_err());
    assert_eq!(
        std::fs::read_to_string(f.dir().join("pending")).unwrap(),
        "do not overwrite"
    );
    std::fs::remove_file(f.dir().join("pending")).unwrap();
    f.git(&["switch", "incoming"]);
    f.save("a", "incoming edit");
    f.git(&["commit", "-am", "update"]);
    f.git(&["switch", "topic"]);
    assert!(execute(&f.access, &ready, &plan.token, "").is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    assert!(!f.dir().join(".git/MERGE_HEAD").exists());
}
#[test]
fn binary_conflict_stays_blocked() {
    let f = Fixture::new(true);
    f.git(&["switch", "-c", "incoming"]);
    f.save("a", "binary\0right");
    f.git(&["commit", "-am", "a"]);
    f.git(&["switch", "topic"]);
    f.save("a", "binary\0left");
    f.git(&["commit", "-am", "b"]);
    let q = f.request(Action::Merge {
        source: "refs/heads/incoming".into(),
    });
    let p = f.preview(&q);
    assert!(!p.blocked.is_empty());
    assert!(p.conflicts.is_empty());
    let report = feedback::preview(&f.access, &q, &p.token, &all_feedback()).unwrap();
    assert_eq!((report.snippets, report.summaries), (0, 1));
    assert!(report.text.contains("仅列出路径") && !report.text.contains("binary"));
}

#[test]
fn ai_input_uses_commit_tree_only_and_scrubs_credentials() {
    let mut f = Fixture::new(true);
    f.save("a", "approved-only\n");
    f.save("other", "not chosen\n");
    f.git(&["add", "--", "a", "other"]);
    f.save("a", "unselected workspace\n");
    f.save(
        "新增.ts",
        "新增功能\npassword='fixture-value'\nemail='test@example.invalid'\n",
    );
    let q = f.picks(&["a", "新增.ts"]);
    let before = f.git(&["write-tree"]);
    let data = ai::input(&f.access, &q).unwrap();
    assert!(data.payload.contains("+approved-only"));
    assert!(data.payload.contains("-base"));
    assert!(data.payload.contains("+新增功能") && data.payload.contains("新增.ts"));
    assert_eq!(data.hidden, 2);
    for excluded in [
        "unselected workspace",
        "other",
        "fixture-value",
        "@example",
        "not chosen",
        &f.path,
    ] {
        assert!(!data.payload.contains(excluded));
    }
    assert_eq!(f.git(&["write-tree"]), before);
    assert!(ai::generate(&f.access, &q, "stale").is_err());
    f.save("新增.ts", "v2");
    assert!(ai::input(&f.access, &q).is_err());
}
#[test]
fn ai_new_repository_and_size_bound() {
    let mut f = Fixture::new(false);
    f.save("a", "hello\n");
    f.save("b", &"line\n".repeat(14000));
    f.save("c", "tail\n");
    let q = f.picks(&["a", "b", "c"]);
    let data = ai::input(&f.access, &q).unwrap();
    assert!(data.shortened && data.payload.contains("+hello") && data.payload.contains("+tail"));
    assert!(data.payload.len() <= 48 * 1024);
    assert!(!f.dir().join(".git/index").exists());
}

#[test]
fn preview_cost_for_many_conflicts_and_ai_paths() {
    let mut f = Fixture::new(true);
    f.git(&["switch", "-c", "incoming"]);
    for (side, label) in [("incoming", "source"), ("topic", "ours")] {
        if side == "topic" {
            f.git(&["switch", "topic"]);
        }
        for i in 0..32 {
            f.save(&format!("payment-{i}.ts"), &format!("{label}\n"));
        }
        f.git(&["add", "--", "."]);
        f.git(&["commit", "-m", label]);
    }
    let q = f.request(Action::Merge {
        source: "refs/heads/incoming".into(),
    });
    let mut samples = vec![];
    for _ in 0..20 {
        let t = std::time::Instant::now();
        let plan = f.preview(&q);
        assert_eq!(plan.conflicts.len(), 32);
        samples.push(t.elapsed().as_millis());
    }
    samples.sort();
    println!(
        "32 conflicts x 20 previews, median {}ms p95 {}ms",
        samples[9], samples[18]
    );
    assert_eq!(f.git(&["status", "--porcelain"]), "");
    let merge = f.preview(&q);
    samples.clear();
    for _ in 0..20 {
        let t = std::time::Instant::now();
        let report = feedback::preview(&f.access, &q, &merge.token, &all_feedback()).unwrap();
        assert_eq!(
            (report.snippets, report.skipped, report.overflow),
            (32, 0, 0)
        );
        assert!(report.text.contains("payment-31.ts"));
        samples.push(t.elapsed().as_millis())
    }
    samples.sort();
    println!(
        "32 conflicts x 20 feedback previews (offline), median {}ms p95 {}ms",
        samples[9], samples[18]
    );
    let suggest = f.request(Action::Suggest {
        source: "refs/heads/incoming".into(),
        original: merge.token,
        file: "payment-23.ts".into(),
        index: 0,
    });
    samples.clear();
    for _ in 0..20 {
        let t = std::time::Instant::now();
        let input = ai::input(&f.access, &suggest).unwrap();
        assert!(input.payload.contains("payment-23.ts") && !input.payload.contains("payment-2.ts"));
        samples.push(t.elapsed().as_millis())
    }
    samples.sort();
    println!(
        "1 of 32 conflicts x 20 AI previews (offline), median {}ms p95 {}ms",
        samples[9], samples[18]
    );
    let paths: Vec<_> = (0..150).map(|i| format!("module-{i}.ts")).collect();
    for path in &paths {
        f.save(path, &"const count = 123;\n".repeat(54));
    }
    let q = f.picks(&paths.iter().map(String::as_str).collect::<Vec<_>>());
    samples.clear();
    for _ in 0..20 {
        let t = std::time::Instant::now();
        let input = ai::input(&f.access, &q).unwrap();
        assert_eq!(input.payload.matches("文件 ").count(), 150);
        assert!(input.payload.len() <= 48 * 1024 && input.shortened);
        samples.push(t.elapsed().as_millis());
    }
    samples.sort();
    println!(
        "150 files x 20 AI input previews (offline), median {}ms p95 {}ms",
        samples[9], samples[18]
    );
}
#[test]
fn protected_conflicting_merge_needs_branch_confirmation() {
    let (f, _, _) = mixed_conflicts();
    f.git(&["branch", "-m", "main"]);
    let p = f.preview(&f.request(Action::Merge {
        source: "refs/heads/incoming".into(),
    }));
    let q = f.request(solutions(&p));
    let plan = f.preview(&q);
    assert!(plan.protect);
    assert!(execute(&f.access, &q, &plan.token, "").is_err());
    assert_eq!(f.git(&["status", "--porcelain"]), "");
    assert!(!f.dir().join(".git/MERGE_HEAD").exists());
}

#[test]
fn batch_validation_handles_exact_megabytes_and_empty_blobs() {
    let mut f = Fixture::new(true);
    let names = ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"];
    for (i, name) in names.iter().enumerate() {
        f.save(
            name,
            &i.to_string().repeat(if i == 8 { 0 } else { 1024 * 1024 }),
        );
    }
    let request = f.picks(&names);
    f.run(request.action);
    assert_eq!(f.git(&["status", "--porcelain"]), "");
    assert_eq!(f.git(&["cat-file", "-s", "HEAD:n7"]), "1048576");
    assert_eq!(f.git(&["cat-file", "-s", "HEAD:n8"]), "0");
}
#[test]
fn ai_conflict_requires_exact_block_and_no_sensitive_data() {
    let (f, q, p) = mixed_conflicts();
    let suggest = |file: &str, index, original: &str| Request {
        action: Action::Suggest {
            source: "refs/heads/incoming".into(),
            original: original.into(),
            file: file.into(),
            index,
        },
        ..q.clone()
    };
    let req = suggest("a", 0, &p.token);
    assert!(preview(&f.access, &req).is_err());
    let a = ai::input(&f.access, &req).unwrap();
    assert!(a.model.is_none());
    let settings = serde_json::json!({"sources":[{"root":f.path,"base":"HEAD"}],"marks":{},"notes":[],"commitAi":{"model":"custom-id","endpoint":"https://example.invalid/v1/chat/completions","enabled":true}});
    let custom = Access::load(&settings.to_string()).unwrap();
    let conflict = ai::input(&custom, &req).unwrap();
    assert!(conflict.model.is_none());
    assert_eq!(a.token, conflict.token);
    assert!(["base", "new from other", "local"]
        .iter()
        .all(|s| a.payload.contains(s)));
    assert!(
        !a.payload.contains("untouched")
            && !a.payload.contains("left")
            && !a.payload.contains(&f.path)
    );
    for invalid in [
        suggest("a", 1, &p.token),
        suggest("delete", 0, &p.token),
        suggest("auto", 0, &p.token),
        suggest("a", 0, "old"),
    ] {
        assert!(ai::input(&f.access, &invalid).is_err())
    }
    assert!(ai::generate(&f.access, &req, "old").is_err());
    f.save("a", "password = fixture\n");
    f.git(&["commit", "-am", "sensitive"]);
    let p2 = f.preview(&f.request(q.action.clone()));
    assert!(ai::input(&f.access, &req).is_err());
    assert!(
        ai::input(&f.access, &f.request(suggest("a", 0, &p2.token).action))
            .err()
            .unwrap()
            .contains("拦截")
    );
}

#[test]
fn mr_is_same_project_preview_bound_and_creation_only() {
    use serde_json::{json, Value};
    use std::cell::Cell;
    struct Local {
        head: String,
        target: String,
        duplicate: bool,
        count: Cell<usize>,
        failed: bool,
    }
    impl gitlab::Api for Local {
        fn request(&self, path: &str, body: Option<&Value>) -> Result<Value> {
            let mr = json!({"iid":7,"source_project_id":9,"target_project_id":9,"state":"opened","source_branch":"topic","target_branch":"master","sha":self.head});
            if let Some(post) = body {
                self.count.set(self.count.get() + 1);
                assert_eq!(path, "projects/9/merge_requests");
                assert_eq!(
                    *post,
                    json!({"title":"标题","description":"测试\n说明","source_branch":"topic","target_branch":"master"})
                );
                if self.failed {
                    return Err("response lost".into());
                }
                return Ok(mr);
            }
            Ok(match path {
            "user"=>json!({"id":3,"state":"active"}),
            "projects/team%2Fapp"=>json!({"id":9,"path_with_namespace":"team/app"}),
            "projects/9/repository/branches/topic"=>json!({"name":"topic","commit":{"id":self.head}}),
            "projects/9/repository/branches/master"=>json!({"name":"master","commit":{"id":self.target}}),
            "projects/9/merge_requests?state=opened&scope=all&source_branch=topic&target_branch=master&per_page=20"=>if self.duplicate{json!([mr])}else{json!([])},
            _=>panic!("unexpected endpoint")
        })
        }
    }
    let f = Fixture::new(true);
    let base = f.git(&["rev-parse", "HEAD"]);
    f.save("a", "first\n");
    f.git(&["commit", "-am", "first"]);
    let next = f.git(&["rev-parse", "HEAD"]);
    f.save("b", "second\n");
    f.git(&["add", "b"]);
    f.git(&["commit", "-m", "second"]);
    f.git(&["remote", "add", "origin", "git@gitlab.com:team/app.git"]);
    let action = Action::MergeRequest(gitlab::Draft {
        remote: "origin".into(),
        target: "master".into(),
        title: "标题".into(),
        description: "测试\n说明".into(),
    });
    let q = f.request(serde_json::from_value(serde_json::to_value(action).unwrap()).unwrap());
    let r = Repository::open(&f.path).unwrap();
    let mut api = Local {
        head: q.head.clone(),
        target: base.clone(),
        duplicate: false,
        count: Cell::new(0),
        failed: false,
    };
    let p = plan(&r, &f.access, &q, &api).unwrap();
    let mut elapsed = Vec::new();
    for _ in 0..20 {
        let start = std::time::Instant::now();
        let check = plan(&r, &f.access, &q, &api).unwrap();
        elapsed.push(start.elapsed().as_millis());
        assert_eq!(p.token, check.token)
    }
    elapsed.sort();
    println!(
        "Mock MR x 20 previews, median {}ms p95 {}ms",
        elapsed[9], elapsed[18]
    );
    assert!(p.protect && p.blocked.is_empty());
    assert_eq!(p.target, "master");
    assert_eq!(
        p.summary,
        format!(
            "team/app · 源提交 {} · 目标提交 {}",
            &q.head[..10],
            &base[..10]
        )
    );
    assert_eq!(p.files, vec!["a", "b"]);
    assert_eq!(p.commits.len(), 2);
    let run = |api: &Local, guard: &str| execute_with(&f.access, &q, &p.token, guard, api);
    assert!(run(&api, "topic").is_err());
    api.duplicate = true;
    assert!(run(&api, "master")
        .unwrap_err()
        .message
        .contains("merge_requests/7"));
    api.duplicate = false;
    api.target = next.clone();
    assert!(run(&api, "master").is_err());
    api.target = base;
    api.head = next;
    assert!(run(&api, "master").is_err());
    api.head = q.head.clone();
    assert_eq!(api.count.get(), 0);
    let result = run(&api, "master").unwrap();
    assert!(result
        .message
        .ends_with("gitlab.com/team/app/-/merge_requests/7"));
    assert_eq!(api.count.get(), 1);
    api.failed = true;
    assert!(run(&api, "master").is_err());
    assert_eq!(api.count.get(), 2);
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    for (target, description) in [("topic", ""), ("master", "abc\n /merge")] {
        let bad = f.request(Action::MergeRequest(gitlab::Draft {
            remote: "origin".into(),
            target: target.into(),
            title: "t".into(),
            description: description.into(),
        }));
        assert!(plan(&r, &f.access, &bad, &api).is_err())
    }
}

#[test]
fn ai_conflict_window_excludes_other_hunks_and_refuses_large_data() {
    let (_, _, mut p) = mixed_conflicts();
    let file = &mut p.conflicts[0];
    let hunk = "<<<<<<< HEAD\nlocal\n||||||| common\nold\n=======\nremote\n>>>>>>> incoming\n";
    file.merged = format!(
        "far-away\na\nb\nc\nd\n{hunk}e\nf\ng\nh\ntoo-far\n{}",
        hunk.replace("local", "password")
    );
    let first = ai::conflict_payload(file, 0).unwrap();
    assert!(first.contains("a\nb\nc\nd") && first.contains("e\nf\ng\nh"));
    assert!(!first.contains("far") && !first.contains("password"));
    assert!(ai::conflict_payload(file, 1).is_err());
    file.merged = hunk.replace("local", &"a ".repeat(13000));
    assert!(ai::conflict_payload(file, 0).is_err());
    file.merged = hunk.replace("=======", "");
    assert!(ai::conflict_payload(file, 0).is_err());
}

fn local_destination(f: &Fixture) -> TempDir {
    let d = tempdir().unwrap();
    raw(d.path(), &["init", "--bare", "-b", "topic"]);
    f.git(&["remote", "add", "origin", d.path().to_str().unwrap()]);
    d
}
fn combined(f: &mut Fixture, chosen: &[&str]) -> Request {
    let q = f.picks(chosen);
    let Action::Commit { files, message } = q.action else {
        unreachable!()
    };
    Request {
        action: Action::CommitAndPush {
            files,
            message,
            remote: "origin".into(),
        },
        ..q
    }
}
#[test]
fn commit_and_push_pins_files_history_and_branch() {
    let mut f = Fixture::new(true);
    let dest = local_destination(&f);
    f.save("a", "staged");
    f.save("other", "keep");
    f.git(&["add", "a", "other"]);
    f.save("a", "work");
    f.save("new", "new");
    let q = combined(&mut f, &["a", "new"]);
    let plan = f.preview(&q);
    assert!(plan.blocked.is_empty() && plan.files.len() == 2 && plan.target == "origin/topic");
    assert!(plan.summary.contains("新建"));
    assert_eq!(plan.commits.len(), 1);
    assert_eq!(plan.commits[0].id, q.head);
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    assert_eq!(raw(dest.path(), &["for-each-ref"]), "");
    let receipt = execute(&f.access, &q, &plan.token, "").unwrap();
    assert_eq!(receipt.push_error, None);
    let published = raw(dest.path(), &["rev-parse", "refs/heads/topic"]);
    assert_eq!(published, f.git(&["rev-parse", "HEAD"]));
    assert_eq!(repo::scan(&f.path, "").unwrap().base, "origin/topic");
    assert_eq!(raw(dest.path(), &["show", "HEAD:a"]), "staged");
    assert_eq!(raw(dest.path(), &["show", "HEAD:new"]), "new");
    assert_eq!(f.git(&["diff", "--name-only"]), "a");
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "other");
    assert!(execute(&f.access, &q, &plan.token, "").is_err());
    // The next combined operation must still work when both tips are initially equal.
    let q = combined(&mut f, &["a"]);
    let plan = f.preview(&q);
    assert!(plan.blocked.is_empty() && plan.commits.is_empty());
    assert!(execute(&f.access, &q, &plan.token, "")
        .unwrap()
        .push_error
        .is_none());
    assert_eq!(raw(dest.path(), &["show", "HEAD:a"]), "work");
}
#[test]
fn commit_and_push_stops_on_ineligible_or_stale_plan() {
    let mut f = Fixture::new(true);
    f.save("a", "change");
    let q = combined(&mut f, &["a"]);
    assert!(preview(&f.access, &q).is_err());
    let _dest = local_destination(&f);
    f.access.marks.clear();
    assert!(f.preview(&q).files[0].contains("未审阅"));
    let q = combined(&mut f, &["a"]);
    let p = f.preview(&q);
    f.git(&["push", "origin", "topic"]);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    let p = f.preview(&q);
    f.save("a", "edited after preview");
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
}
#[test]
fn commit_and_push_failure_retains_commit_and_retries_only_push() {
    let mut f = Fixture::new(false);
    let dest = local_destination(&f);
    f.save("first", "one");
    let q = combined(&mut f, &["first"]);
    let p = f.preview(&q);
    assert!(p.head.is_empty() && p.commits.is_empty());
    let hook = dest.path().join("hooks/pre-receive");
    fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
    let result = execute(&f.access, &q, &p.token, "").unwrap();
    assert!(result.push_error.unwrap().contains("本地提交已保留"));
    assert_eq!(raw(dest.path(), &["for-each-ref"]), "");
    let local = f.git(&["rev-parse", "HEAD"]);
    assert_eq!(f.git(&["status", "--porcelain"]), "");
    fs::remove_file(hook).unwrap();
    f.run(Action::Push {
        remote: "origin".into(),
    });
    assert_eq!(raw(dest.path(), &["rev-parse", "refs/heads/topic"]), local);
    assert_eq!(f.git(&["rev-list", "--count", "HEAD"]), "1");
}
#[test]
fn commit_and_push_respects_hooks_and_protected_branches() {
    let mut f = Fixture::new(true);
    let dest = local_destination(&f);
    f.git(&["branch", "-m", "main"]);
    f.save("a", "new");
    let q = combined(&mut f, &["a"]);
    let p = f.preview(&q);
    assert!(p.protect);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    f.save(".git/hooks/pre-commit", "#!/bin/sh\nexit 1\n");
    fs::set_permissions(
        f.dir().join(".git/hooks/pre-commit"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    assert!(execute(&f.access, &q, &p.token, "main").is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    assert_eq!(raw(dest.path(), &["for-each-ref"]), "");
    f.git(&["branch", "-m", "master"]);
    f.git(&[
        "remote",
        "set-url",
        "origin",
        "https://gitlab.com/fixture/example.git",
    ]);
    let q = combined(&mut f, &["a"]);
    assert!(preview(&f.access, &q).unwrap_err().contains("合并请求"));
}
#[test]
fn commit_and_push_does_not_follow_post_commit_remote_change() {
    let mut f = Fixture::new(true);
    let dest = local_destination(&f);
    let other = tempdir().unwrap();
    raw(other.path(), &["init", "--bare", "-b", "topic"]);
    f.save("a", "changed");
    f.save(
        ".git/hooks/post-commit",
        &format!(
            "#!/bin/sh\ngit remote set-url origin '{}'\n",
            other.path().display()
        ),
    );
    fs::set_permissions(
        f.dir().join(".git/hooks/post-commit"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let q = combined(&mut f, &["a"]);
    let result = execute(&f.access, &q, &f.preview(&q).token, "").unwrap();
    assert!(result.push_error.is_some());
    assert_ne!(f.git(&["rev-parse", "HEAD"]), q.head);
    for path in [dest.path(), other.path()] {
        assert_eq!(raw(path, &["for-each-ref"]), "")
    }
}

#[test]
fn local_only_selection_never_reaches_ai() {
    let mut f = Fixture::new(true);
    f.save(".env", "DEMO=before\n");
    f.git(&["add", "-f", ".env"]);
    f.git(&["commit", "-m", "fixture"]);
    fs::remove_file(f.dir().join(".env")).unwrap();
    f.git(&["add", "-u"]);
    f.save("A.KEY", "synthetic-A\n");
    f.save(".env.example", "synthetic-B\n");
    f.save("a", "ordinary\n");
    let private = f.picks(&[".env", "A.KEY", ".env.example"]);
    assert!(ai::input(&f.access, &private).is_err());
    let mixed = f.picks(&[".env", "A.KEY", ".env.example", "a"]);
    let data = ai::input(&f.access, &mixed).unwrap();
    assert_eq!(data.excluded, 3);
    assert!(data.payload.contains("ordinary"));
    for forbidden in [".env", "DEMO", "synthetic", "A.KEY"] {
        assert!(!data.payload.contains(forbidden));
    }
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), ".env");
    f.run(mixed.action);
    assert_eq!(f.git(&["status", "--porcelain"]), "");
}

#[test]
fn local_only_conflict_is_manual() {
    let f = Fixture::new(true);
    f.git(&["switch", "-c", "incoming"]);
    for branch in ["incoming", "topic"] {
        f.git(&["switch", branch]);
        f.save(".env", &format!("MODE={branch}\n"));
        f.git(&["add", "-f", ".env"]);
        f.git(&["commit", "-m", branch]);
    }
    let q = f.request(Action::Merge {
        source: "refs/heads/incoming".into(),
    });
    let p = f.preview(&q);
    assert_eq!(p.conflicts.len(), 1);
    assert_eq!(p.conflicts[0].ours.as_deref(), Some("MODE=topic\n"));
    assert!(ai::conflict_payload(&p.conflicts[0], 0).is_err());
    let report = feedback::preview(&f.access, &q, &p.token, &all_feedback()).unwrap();
    assert_eq!(report.skipped, 1);
    assert!(report.text.is_empty());
}

#[test]
fn raw_commit_and_local_push_preserve_reviewed_bytes() {
    let mut f = Fixture::new(true);
    let dest = local_destination(&f);
    let staged = [0, 0xff, b'\n', 0x88];
    let legacy = [0xd6, 0xd0, 0xce, 0xc4];
    let large = vec![0x80; 9 * 1024 * 1024 + 1];
    f.save(".env", "MODE=synthetic\n");
    fs::write(f.dir().join("a"), staged).unwrap();
    f.git(&["add", "a"]);
    fs::write(f.dir().join("a"), [0, 1, 2]).unwrap();
    fs::write(f.dir().join("gb.txt"), legacy).unwrap();
    fs::write(f.dir().join("big.bin"), &large).unwrap();
    f.save("keep", "not selected");
    let review = repo::scan(&f.path, "HEAD").unwrap();
    for x in &review.files {
        assert!(x.issue.is_empty());
        let d = repo::detail(&f.path, x, false).unwrap();
        if x.path == "a" {
            assert!(!d.identical);
            assert!(repo::detail(&f.path, x, true).unwrap().bytes.is_some());
        }
    }
    let files = [".env", "a", "gb.txt", "big.bin"];
    let q = combined(&mut f, &files);
    f.access.marks.clear();
    let p = f.preview(&q);
    assert!(p.files.iter().all(|x| x.contains("未审阅")));
    assert!(p.blocked.is_empty());
    assert_eq!(raw(dest.path(), &["for-each-ref"]), "");
    let receipt = execute(&f.access, &q, &p.token, "").unwrap();
    assert_eq!(receipt.push_error, None);
    assert_eq!(
        raw(dest.path(), &["rev-parse", "HEAD"]),
        f.git(&["rev-parse", "HEAD"])
    );
    for (file, bytes) in files
        .iter()
        .zip([&b"MODE=synthetic\n"[..], &staged, &legacy, &large])
    {
        let out = repo::command(dest.path())
            .args(["cat-file", "blob", &format!("HEAD:{file}")])
            .output()
            .unwrap();
        assert!(out.status.success() && out.stdout == bytes);
    }
    assert_eq!(f.git(&["diff", "--name-only"]), "a");
    assert_eq!(f.git(&["ls-files", "--others"]), "keep");
}

#[test]
fn direct_link_commit_does_not_read_link_target() {
    use std::os::unix::fs::symlink;
    let mut f = Fixture::new(true);
    fs::remove_file(f.dir().join("a")).unwrap();
    symlink("missing-demo", f.dir().join("a")).unwrap();
    symlink("missing-demo", f.dir().join("other")).unwrap();
    let q = f.picks(&["a", "other"]);
    f.access.marks.clear();
    assert!(ai::input(&f.access, &q).is_err());
    let plan = f.preview(&q);
    fs::remove_file(f.dir().join("a")).unwrap();
    symlink("changed", f.dir().join("a")).unwrap();
    assert!(execute(&f.access, &q, &plan.token, "").is_err());
    let q = f.picks(&["a", "other"]);
    f.access.marks.clear();
    f.run(q.action);
    assert!(f.git(&["ls-tree", "HEAD", "a"]).starts_with("120000 blob"));
    assert_eq!(f.git(&["show", "HEAD:a"]), "changed");
    assert_eq!(f.git(&["show", "HEAD:other"]), "missing-demo");
    assert!(f.access.marks.is_empty());
}

#[test]
fn native_ignore_rules_apply_to_review_selection_and_confirmation() {
    let mut f = Fixture::new(true);
    fs::create_dir_all(f.dir().join("src/pkg")).unwrap();
    f.save("tracked.log", "base\n");
    f.git(&["add", "tracked.log"]);
    f.git(&["commit", "-m", "track log"]);
    f.save("tracked.log", "edit\n");
    f.save("staged.log", "stage\n");
    f.git(&["add", "staged.log"]);
    f.save("debug.log", "ignore");
    f.save("allowed.log", "keep");
    f.save("src/pkg/cache.tmp", "ignore");
    f.save("src/pkg/pass.tmp", "keep");
    let stale = f.picks(&["debug.log"]);
    let token = f.preview(&stale).token;
    f.save(".gitignore", "*.log\n!allowed.log\n");
    f.save("src/pkg/.gitignore", "*.tmp\n!pass.tmp\n");
    assert!(execute(&f.access, &stale, &token, "").is_err());
    let review = repo::scan(&f.path, "").unwrap();
    let files: Vec<_> = review.files.iter().map(|x| x.path.as_str()).collect();
    assert_eq!(
        files,
        [
            ".gitignore",
            "allowed.log",
            "src/pkg/.gitignore",
            "src/pkg/pass.tmp",
            "staged.log",
            "tracked.log"
        ]
    );
    let q = f.picks(&files);
    f.run(q.action);
    assert_eq!(f.git(&["show", "HEAD:tracked.log"]), "edit");
    assert_eq!(f.git(&["show", "HEAD:staged.log"]), "stage");
    assert_eq!(f.git(&["ls-files", "debug.log", "src/pkg/cache.tmp"]), "");
    assert!(repo::scan(&f.path, "HEAD").unwrap().files.is_empty());
}

#[test]
fn only_push_publishes_missing_same_name_and_auto_base_tracks_it() {
    let mut f = Fixture::new(true);
    let dest = local_destination(&f);
    f.git(&["switch", "-c", "feature/checkout"]);
    f.access.sources[0].base.clear();
    f.save("a", "first change");
    let local = f.picks(&["a"]);
    f.run(local.action);
    let branches = || {
        raw(
            dest.path(),
            &["for-each-ref", "--format=%(refname)", "refs/heads"],
        )
    };
    assert_eq!(branches(), "");
    assert_eq!(repo::scan(&f.path, "").unwrap().base, "HEAD");
    let q = f.request(Action::Push {
        remote: "origin".into(),
    });
    let plan = f.preview(&q);
    assert_eq!(plan.target, "origin/feature/checkout");
    assert!(plan.summary.contains("新建"));
    assert_eq!(branches(), "");
    execute(&f.access, &q, &plan.token, "").unwrap();
    assert_eq!(branches(), "refs/heads/feature/checkout");
    assert_eq!(
        raw(dest.path(), &["rev-parse", "refs/heads/feature/checkout"]),
        q.head
    );
    let review = repo::scan(&f.path, "").unwrap();
    assert_eq!(review.base, "origin/feature/checkout");
    assert!(review.files.is_empty());
    f.save("a", "next change");
    let q = f.picks(&["a"]);
    f.run(q.action);
    let ahead = repo::scan(&f.path, "").unwrap();
    assert_eq!(ahead.files.len(), 1);
    assert!(ahead.files[0].committed);
    f.run(Action::Push {
        remote: "origin".into(),
    });
    assert!(repo::scan(&f.path, "").unwrap().files.is_empty());
}

#[test]
fn commit_message_input_cost() {
    let mut f = Fixture::new(true);
    f.save("a", "const limit = 40;\n");
    let q = f.picks(&["a"]);
    for count in [0, 1000] {
        if count > 0 {
            let item = "x".repeat(65_536);
            for i in 0..count {
                f.save(&format!("unselected-{i}.txt"), &item);
            }
        }
        let mut samples = Vec::new();
        for _ in 0..20 {
            let start = std::time::Instant::now();
            let data = ai::input(&f.access, &q).unwrap();
            assert!(data.payload.contains("const limit") && !data.payload.contains("unselected"));
            samples.push(start.elapsed().as_millis());
        }
        samples.sort();
        println!(
            "AI input: 1 selected, {count} unselected x 64KiB, n=20 P50={}ms P95={}ms",
            samples[9], samples[18]
        );
    }
}

#[test]
fn commit_model_is_bound_to_preview_and_never_added_to_diff() {
    let mut f = Fixture::new(true);
    f.save("a", "let limit = 36;\n");
    let q = f.picks(&["a"]);
    let original = ai::input(&f.access, &q).unwrap();
    assert!(original.model.is_none());
    let configured = serde_json::json!({
        "sources":[{"root":f.path,"base":"HEAD"}],
        "marks":{}, "notes":[], "commitAi":{"model":"custom-model.1","endpoint":"https://example.invalid/v1/chat/completions","enabled":true}
    });
    let mut access = Access::load(&configured.to_string()).unwrap();
    let first = ai::input(&access, &q).unwrap();
    assert_eq!(first.model.as_ref().unwrap().model, "custom-model.1");
    assert_eq!(first.payload, original.payload);
    assert_ne!(first.token, original.token);
    assert!(ai::generate(&access, &q, &original.token).is_err());
    access.commit_ai.as_mut().unwrap().endpoint =
        "https://other.invalid/v1/chat/completions".into();
    let changed = ai::input(&access, &q).unwrap();
    assert_ne!(changed.token, first.token);
    assert_eq!(first.payload, changed.payload);
    access.commit_ai.as_mut().unwrap().model = "--config".into();
    assert!(ai::input(&access, &q).is_err());
}

fn all_feedback() -> feedback::Scope {
    serde_json::from_str(r#"{"kind":"pending","resolved":[]}"#).unwrap()
}

#[test]
fn feedback_snapshot_verifies_scope_direction_and_unchanged_git_state() {
    let (f, q, p) = mixed_conflicts();
    let report = |scope: &feedback::Scope| feedback::preview(&f.access, &q, &p.token, scope);
    let all = report(&all_feedback()).unwrap();
    assert!(all.branch.starts_with("topic（") && all.source.starts_with("incoming（"));
    assert_eq!(
        (all.snippets, all.summaries, all.skipped, all.overflow),
        (2, 1, 0, 0)
    );
    for s in [
        "冲突 1",
        "冲突 2",
        "冲突 3",
        "当前分支修改，来源分支删除",
        "双方新增",
        "first [new].ts",
        "local",
        "base",
        "new from other",
    ] {
        assert!(all.text.contains(s), "{s}");
    }
    assert!(!all.text.contains("untouched") && !all.text.contains(&f.path));
    let rest =
        report(&serde_json::from_str(r#"{"kind":"pending","total":3,"resolved":[0,1]}"#).unwrap())
            .unwrap();
    assert_eq!((rest.snippets, rest.summaries), (1, 0));
    assert!(!rest.text.contains("local") && !rest.text.contains("delete"));
    let one = report(&feedback::Scope::Current {
        current: 2,
        total: 3,
    })
    .unwrap();
    assert_eq!(one.text, rest.text);
    assert!(report(&feedback::Scope::Current {
        current: 0,
        total: 4
    })
    .is_err());
    assert!(report(&feedback::Scope::Current {
        current: 3,
        total: 3
    })
    .is_err());
    assert!(feedback::preview(&f.access, &q, "stale", &all_feedback()).is_err());
    let wrong = f.request(Action::Fetch {
        remote: "origin".into(),
    });
    assert!(feedback::preview(&f.access, &wrong, &p.token, &all_feedback()).is_err());
    assert_eq!(f.git(&["status", "--porcelain"]), "");
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    assert!(!f.dir().join(".git/MERGE_HEAD").exists());
    f.git(&["switch", "incoming"]);
    f.save("a", "source moved\n");
    f.git(&["commit", "-am", "source update"]);
    f.git(&["switch", "topic"]);
    assert!(report(&all_feedback()).is_err());
}

#[test]
fn filters_sensitive_and_resolved_neighbors_without_renumbering() {
    let hunk = "<<<<<<< HEAD\nleft\n||||||| base\nancestor\n=======\nright\n>>>>>>> side\n";
    let (_, _, mut p) = mixed_conflicts();
    p.branch = "secret-name".into();
    p.conflicts.truncate(1);
    let file = &mut p.conflicts[0];
    file.merged = format!(
        "{}{}middle\n{}",
        hunk.replace("left", "password"),
        hunk.replace("left", "resolved"),
        hunk
    );

    let scope = feedback::Scope::Pending {
        resolved: [1].into(),
        total: Some(3),
    };
    let data = feedback::build(&p, "refs/heads/incoming", &scope).unwrap();
    assert!(!data.branch.contains("secret-name"));
    assert_eq!((data.skipped, data.snippets), (1, 1));
    assert!(data.text.contains("冲突 3") && data.text.contains("middle"));
    assert!(!data.text.contains("password") && !data.text.contains("resolved"));
    p.conflicts[0].merged = hunk.replace("left", &"x ".repeat(10000)).repeat(3);
    let all = feedback::Scope::Pending {
        resolved: Default::default(),
        total: None,
    };
    let data = feedback::build(&p, "refs/heads/incoming", &all).unwrap();
    assert_eq!((data.snippets, data.overflow), (2, 1));
    assert!(data.text.len() <= 48 * 1024 && !data.text.contains("冲突 3"));
    p.conflicts[0].merged = hunk.replace("left", &"x ".repeat(13000));
    let data = feedback::build(&p, "refs/heads/incoming", &all).unwrap();
    assert_eq!((data.snippets, data.skipped), (0, 1));
    p.conflicts[0].path = ".env".into();
    p.conflicts[0].merged = hunk.into();
    let data = feedback::build(&p, "refs/heads/incoming", &all).unwrap();
    assert!(data.text.is_empty() && data.skipped == 1);
}

#[test]
fn switch_remote_is_local_only_rechecks_and_tracks_exact_ref() {
    let f = Fixture::new(true);
    let source = "refs/remotes/origin/feature/team/cart";
    f.git(&["remote", "add", "origin", "../no-server"]);
    f.git(&["update-ref", source, "HEAD"]);
    let expected = f.git(&["rev-parse", "HEAD"]);
    f.save("a", "another version\n");
    f.git(&["commit", "-am", "local change"]);
    let q = f.request(Action::Switch {
        source: source.into(),
    });
    let p = f.preview(&q);
    assert_eq!(p.target, "feature/team/cart");
    assert!(p.summary.contains("跟踪") && p.summary.contains("origin/feature/team/cart"));
    assert_eq!(p.files, vec!["a"]);
    assert_eq!(f.git(&["branch", "--show-current"]), "topic");
    assert_eq!(f.git(&["branch", "--list", "feature/team/cart"]), "");
    f.git(&["update-ref", source, "HEAD"]);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert_eq!(f.git(&["branch", "--list", "feature/team/cart"]), "");
    f.git(&["update-ref", source, &expected]);
    f.save("pending", "preserve");
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert_eq!(
        fs::read_to_string(f.dir().join("pending")).unwrap(),
        "preserve"
    );
    fs::remove_file(f.dir().join("pending")).unwrap();
    let receipt = execute(&f.access, &q, &p.token, "").unwrap();
    assert!(receipt.message.contains("origin/feature/team/cart"));
    assert_eq!(f.git(&["branch", "--show-current"]), "feature/team/cart");
    assert_eq!(f.git(&["rev-parse", "HEAD"]), expected);
    assert_eq!(
        f.git(&["rev-parse", "--symbolic-full-name", "@{u}"]),
        source
    );
    assert_eq!(
        repo::scan(&f.path, "").unwrap().base,
        "origin/feature/team/cart"
    );
    assert_eq!(f.git(&["status", "--porcelain"]), "");
}

#[test]
fn switch_never_replaces_local_or_guesses_another_remote() {
    let f = Fixture::new(true);
    let source = "refs/remotes/fork/cart";
    for remote in ["origin", "fork"] {
        f.git(&["remote", "add", remote, "../no-server"]);
        f.git(&["update-ref", &format!("refs/remotes/{remote}/cart"), "HEAD"]);
    }
    let q = f.request(Action::Switch {
        source: source.into(),
    });
    let p = f.preview(&q);
    f.git(&["branch", "cart"]);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert!(preview(&f.access, &q).is_err());
    assert_eq!(f.git(&["branch", "--show-current"]), "topic");
    f.run(Action::Switch {
        source: "refs/heads/cart".into(),
    });
    assert_eq!(
        f.git(&["for-each-ref", "--format=%(upstream)", "refs/heads/cart"]),
        ""
    );
    f.git(&["update-ref", "refs/remotes/missing/feature", "HEAD"]);
    f.git(&["symbolic-ref", "refs/remotes/fork/alias", source]);
    for bad in [
        "refs/remotes/missing/feature",
        "refs/remotes/fork/alias",
        "refs/remotes/fork/HEAD",
        "refs/remotes/fork/no-such",
        "refs/heads/cart",
        "refs/tags/other",
        "-f",
    ] {
        assert!(
            preview(&f.access, &f.request(Action::Switch { source: bad.into() })).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn attribution_tracks_merge_base_commits_and_local_lines() {
    let f = Fixture::new(true);
    let base = f.git(&["rev-parse", "HEAD"]);
    f.git(&["branch", "base"]);
    f.save("a", "base\nnext\n");
    f.git(&[
        "commit",
        "--author=Second <second@example.invalid>",
        "-am",
        "new line",
    ]);
    let head = f.git(&["rev-parse", "HEAD"]);
    f.save("a", "base\nnext\nlocal\n");
    let review = repo::scan(&f.path, "base").unwrap();
    assert_eq!(review.origin_commit, base);
    assert_eq!(review.head_commit, head);
    let authors =
        attribution::authors(&f.access, &f.path, "a", &[base.clone(), head.clone()]).unwrap();
    assert_eq!(authors[0].as_ref().unwrap().author, "Fixture");
    assert_eq!(authors[1].as_ref().unwrap().author, "Second");
    assert_eq!(
        info(&f.access, &f.path, "").unwrap().history[0].author,
        "Second"
    );
    let read = |commit: &str, end, contents: Option<&str>| {
        attribution::lines(
            &f.access,
            &f.path,
            attribution::Query {
                file: "a".into(),
                commit: commit.into(),
                start: 1,
                end,
                contents: contents.map(String::from),
            },
        )
    };
    let lines = read(&head, 3, Some("base\nnext\nlocal\n")).unwrap();
    assert!(lines
        .iter()
        .any(|b| b.start == 3 && b.id.bytes().all(|x| x == b'0')));
    assert!(lines
        .iter()
        .any(|b| b.start == 2 && b.author == "Second" && b.subject == "new line"));
    assert_eq!(read(&base, 1, None).unwrap()[0].author, "Fixture");
    assert!(read(&base, 1, Some("stale\n")).is_err());
    assert!(read("--help", 1, None).is_err());
    assert!(read(&head, 129, None).is_err());
    assert!(attribution::authors(&f.access, &f.path, "../a", &[head]).is_err());
}

#[test]
fn attribution_reuses_metadata_and_does_not_read_an_unrelated_worktree_edit() {
    let f = Fixture::new(true);
    let path = "app [1].ts";
    f.save(path, "old\nmiddle\nlast\n");
    f.git(&["add", "--", path]);
    f.git(&["commit", "-m", "original"]);
    let head = f.git(&["rev-parse", "HEAD"]);
    let staged = "old\nstaged\nlast\n";
    f.save(path, staged);
    f.git(&["add", "--", path]);
    f.save(path, "unstaged\n");
    let result = attribution::lines(
        &f.access,
        &f.path,
        attribution::Query {
            file: path.into(),
            commit: head.clone(),
            start: 1,
            end: 3,
            contents: Some(staged.into()),
        },
    )
    .unwrap();
    for n in [1, 3] {
        let b = result.iter().find(|b| b.start == n).unwrap();
        assert_eq!(b.author, "Fixture");
        assert_eq!(b.subject, "original");
    }
    assert!(result
        .iter()
        .any(|b| b.start == 2 && b.id.bytes().all(|x| x == b'0')));
    assert!(attribution::authors(&Access::default(), &f.path, path, &[head]).is_err());
}

fn split_fixture(staged: bool) -> (Fixture, Request) {
    let mut f = Fixture::new(true);
    f.save("a", "line one\r\nkeep\r\nline last");
    f.git(&["commit", "-am", "second"]);
    f.save("a", "chosen\r\nkeep\r\nnot chosen");
    if staged {
        f.git(&["add", "a"]);
        f.save("a", "later\n");
    }
    let mut req = f.picks(&["a"]);
    let view = hunks::view(&f.access, &req).unwrap();
    assert_eq!(view.blocks.len(), 2);
    let Action::Commit { files, .. } = &mut req.action else {
        unreachable!()
    };
    files[0].blocks = Some(hunks::Selection {
        token: view.token,
        ids: vec![0],
    });
    (f, req)
}

#[test]
fn desk15_partial_commit_preserves_staged_and_worktree() {
    for staged in [false, true] {
        let (f, q) = split_fixture(staged);
        let original = fs::read(f.dir().join("a")).unwrap();
        let index = fs::read(f.dir().join(".git/index")).unwrap();
        let p = f.preview(&q);
        assert!(p.files[0].contains("1/2 块"));
        let data = ai::input(&f.access, &q).unwrap();
        assert!(
            data.payload.contains("+chosen")
                && !data.payload.contains("not chosen")
                && !data.payload.contains("later")
        );
        assert_eq!(index, fs::read(f.dir().join(".git/index")).unwrap());
        execute(&f.access, &q, &p.token, &p.branch).unwrap();
        assert_eq!(f.git(&["show", "HEAD:a"]), "chosen\r\nkeep\r\nline last");
        assert_eq!(
            f.git(&["show", ":a"]),
            if staged {
                "chosen\r\nkeep\r\nnot chosen"
            } else {
                "chosen\r\nkeep\r\nline last"
            }
        );
        assert_eq!(fs::read(f.dir().join("a")).unwrap(), original);
    }
}
#[test]
fn desk15_reject_stale_and_invalid_blocks() {
    let (f, q) = split_fixture(false);
    for ids in [vec![], vec![0, 0], vec![2], vec![1, 0]] {
        let mut bad = q.clone();
        let Action::Commit { files, .. } = &mut bad.action else {
            unreachable!()
        };
        files[0].blocks.as_mut().unwrap().ids = ids;
        assert!(preview(&f.access, &bad).is_err());
    }
    let p = f.preview(&q);
    f.save("a", "replaced");
    assert!(execute(&f.access, &q, &p.token, &p.branch).is_err());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
}
#[test]
fn desk15_review_scoped_and_redacted() {
    let (mut f, q) = split_fixture(false);
    f.save(".env", "local-only");
    f.save("b", "api_key=sample\nhello\n");
    let mut req = f.picks(&["a", "b", ".env"]);
    let Action::Commit { files, .. } = &mut req.action else {
        unreachable!()
    };
    let Action::Commit { files: split, .. } = q.action else {
        unreachable!()
    };
    *files.iter_mut().find(|p| p.path == "a").unwrap() = split[0].clone();
    req.action = Action::Review {
        files: files.clone(),
    };
    let input = ai::input(&f.access, &req).unwrap();
    assert_eq!(input.excluded, 1);
    assert_eq!(input.hidden, 1);
    for s in ["not chosen", "api_key", "sample", ".env", "local-only"] {
        assert!(!input.payload.contains(s))
    }
    assert!(input.payload.contains("+1 chosen") && input.payload.contains("+2 hello"));
    assert!(preview(&f.access, &req).is_err());
    assert!(ai::generate(&f.access, &req, "invalid").is_err());
}

#[test]
fn desk15_status_independent_of_base() {
    let f = Fixture::new(true);
    assert!(repo::scan(&f.path, "HEAD").unwrap().sync.is_none());
    f.git(&["update-ref", "refs/remotes/origin/topic", "HEAD"]);
    assert_eq!(
        repo::scan(&f.path, "").unwrap().sync.unwrap().counts,
        Some((0, 0))
    );
    f.git(&["commit", "--allow-empty", "-m", "ahead"]);
    assert_eq!(
        repo::scan(&f.path, "HEAD").unwrap().sync.unwrap().counts,
        Some((1, 0))
    );
    f.git(&["switch", "-c", "remote", "HEAD~1"]);
    f.git(&["commit", "--allow-empty", "-m", "other"]);
    f.git(&["update-ref", "refs/remotes/origin/topic", "HEAD"]);
    f.git(&["switch", "topic"]);
    let sync = repo::scan(&f.path, "HEAD").unwrap().sync.unwrap();
    assert_eq!(sync.remote, "origin/topic");
    assert_eq!(sync.counts, Some((1, 1)));
}

#[test]
fn desk15_mixed_add_remove_partial_push_to_fixture() {
    let mut f = Fixture::new(true);
    f.save("a", "keep\nremove\nend\n");
    f.git(&["commit", "-am", "before"]);
    let remote = local_destination(&f);
    f.save("a", "insert\nkeep\nend\n");
    f.save("whole", "whole");
    f.save("untouched", "staged");
    f.git(&["add", "untouched"]);
    let single = f.picks(&["a"]);
    let data = hunks::view(&f.access, &single).unwrap();
    assert_eq!(data.blocks.len(), 2);
    assert_eq!(data.blocks[0].removed, "");
    assert_eq!(data.blocks[1].added, "");
    let mut req = combined(&mut f, &["a", "whole"]);
    let Action::CommitAndPush { files, .. } = &mut req.action else {
        unreachable!()
    };
    files[0].blocks = Some(hunks::Selection {
        token: data.token,
        ids: vec![1],
    });
    f.run(req.action);
    assert_eq!(raw(remote.path(), &["show", "topic:a"]), "keep\nend");
    assert_eq!(raw(remote.path(), &["show", "topic:whole"]), "whole");
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "untouched");
    assert_eq!(f.git(&["diff", "--name-only"]), "a");
}

#[test]
fn desk15_review_loopback() {
    model_loopback(true)
}

#[test]
fn conventional_commit_loopback() {
    model_loopback(false)
}

fn model_loopback(reviewing: bool) {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        time::{Duration, Instant},
    };
    let (mut f, mut q) = split_fixture(true);
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    f.access.commit_ai = Some(
        provider::configure(
            &format!("http://{}", socket.local_addr().unwrap()),
            "fixture-model",
            "",
        )
        .unwrap(),
    );
    let initial = ai::input(&f.access, &q).unwrap();
    let marker = "never-send-fixture";
    f.save(
        ".commitlintrc.cjs",
        "module.exports = {extends: ['@commitlint/config-conventional']}; // never-send-fixture",
    );
    if reviewing {
        let Action::Commit { files, .. } = q.action else {
            unreachable!()
        };
        q.action = Action::Review { files };
    } else {
        assert_eq!(
            ai::generate(&f.access, &q, &initial.token).unwrap_err(),
            STALE
        );
    }
    let shown = ai::input(&f.access, &q).unwrap();
    assert_eq!(shown.conventional, !reviewing);
    let handle = std::thread::spawn(move || {
        socket.set_nonblocking(true).unwrap();
        let start = Instant::now();
        let mut stream = loop {
            if let Ok((s, _)) = socket.accept() {
                break s;
            }
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(10))
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut reader = BufReader::new(&stream);
        let mut size = 0usize;
        for row in reader.by_ref().lines() {
            let row = row.unwrap().to_lowercase();
            if row.is_empty() {
                break;
            }
            if let Some(s) = row.strip_prefix("content-length: ") {
                size = s.parse().unwrap()
            }
        }
        assert!((1..8192).contains(&size));
        let mut bytes = vec![0; size];
        reader.read_exact(&mut bytes).unwrap();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["messages"][1]["content"], shown.payload);
        assert_eq!(body["model"], "fixture-model");
        assert!(!body.to_string().contains(marker));
        assert!(body["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains(if reviewing {
                "审阅"
            } else {
                "Conventional Commits"
            }));
        let answer = if reviewing {
            r#"{"findings":[{"file":1,"line":"+1","severity":"low","issue":"示例问题","fix":"示例建议"}]}"#
        } else {
            "修复校验错误"
        };
        let reply =
            serde_json::json!({"choices":[{"message":{"content":answer},"finish_reason":"stop"}]})
                .to_string();
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            reply.len(),
            reply
        )
        .unwrap();
    });
    let answer = ai::generate(&f.access, &q, &shown.token).unwrap();
    handle.join().unwrap();
    if reviewing {
        assert!(answer.contains("示例建议") && answer.contains(r#""path":"a""#));
    } else {
        assert_eq!(answer, "fix: 修复校验错误");
    }
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
}

#[test]
fn review_location_binds_partial_index_and_head() {
    for staged in [false, true] {
        let (mut f, mut q) = split_fixture(staged);
        let Action::Commit { files, .. } = q.action else {
            unreachable!()
        };
        q.action = Action::Review { files };
        let data = ai::input(&f.access, &q).unwrap();
        let token = data.token.clone();
        let raw = r#"{"findings":[{"file":1,"line":"+1","severity":"high","issue":"one","fix":"two","path":"wrong"},{"file":1,"line":"-1","severity":"medium","issue":"three","fix":"four"}]}"#;
        let links = data.locations(&q, raw).unwrap().unwrap();
        f.save("a", "new disk text");
        f.git(&["add", "a"]);
        f.git(&["commit", "-m", "later"]);
        let before = f.git(&["status", "--porcelain"]);
        let page = links.page(&f.access, &token, 0, None).unwrap();
        assert_eq!(page.lines, ["chosen", "keep", "line last"]);
        assert_eq!(page.target, 1);
        assert_eq!(
            links.page(&f.access, &token, 1, None).unwrap().lines[0],
            "line one"
        );
        assert!(links.page(&f.access, "old", 0, None).is_err());
        assert!(links.page(&f.access, &token, 2, None).is_err());
        assert!(links.page(&f.access, &token, 0, Some(usize::MAX)).is_err());
        assert_eq!(before, f.git(&["status", "--porcelain"]));
        f.access.sources.clear();
        assert!(links.page(&f.access, &token, 0, None).is_err());
    }
}

#[test]
fn review_location_uses_git_order_without_hidden_or_excluded_paths_in_feedback() {
    let mut f = Fixture::new(true);
    f.save(".env", "skip");
    f.save("z.ts", "last");
    f.save(
        "token.ts",
        &(0..30001).map(|n| format!("row {n}\n")).collect::<String>(),
    );
    let mut q = f.picks(&["z.ts", ".env", "token.ts"]);
    let Action::Commit { mut files, .. } = q.action else {
        unreachable!()
    };
    files.reverse();
    q.action = Action::Review { files };
    let data = ai::input(&f.access, &q).unwrap();
    let preview = serde_json::to_string(&data).unwrap();
    assert!(
        !preview.contains("token.ts") && !preview.contains(".env") && !preview.contains("snapshot")
    );
    let token = data.token.clone();
    let raw =
        r#"{"findings":[{"file":1,"line":"+151","severity":"high","issue":"one","fix":"two"}]}"#;
    let links = data.locations(&q, raw).unwrap().unwrap();
    let page = links.page(&f.access, &token, 0, None).unwrap();
    assert_eq!(page.lines[page.target - page.first], "row 150");
    assert!(page.more && page.lines.len() == 121);
    let end = links.page(&f.access, &token, 0, Some(30001)).unwrap();
    assert!(!end.more);
    assert_eq!(end.lines.last().unwrap(), "row 30000");
    let mut samples = Vec::new();
    for n in 0..20 {
        let start = std::time::Instant::now();
        let center = 1 + n * 1500;
        let window = links.page(&f.access, &token, 0, Some(center)).unwrap();
        assert_eq!(
            window.lines[center - window.first],
            format!("row {}", center - 1)
        );
        samples.push(start.elapsed().as_millis());
    }
    samples.sort();
    println!(
        "snapshot pages 30001 lines x 20, median {}ms p95 {}ms over500 {}",
        samples[9],
        samples[18],
        samples.iter().filter(|&&t| t > 500).count()
    );
}

#[test]
fn editor_only_opens_regular_workspace_files_as_one_document() {
    use editor::{command, Editor};
    use std::os::unix::fs::symlink;
    let f = Fixture::new(true);
    let file = "src/-示例 ; $name.ts";
    let root = Path::new(&f.path);
    fs::create_dir(root.join("src")).unwrap();
    fs::write(root.join(file), "sample").unwrap();
    for (app, id) in [
        (Editor::Vscode, "com.microsoft.VSCode"),
        (Editor::Webstorm, "com.jetbrains.WebStorm"),
    ] {
        let cmd = command(&f.access, &f.path, file, app).unwrap();
        assert_eq!(cmd.get_program(), "/usr/bin/open");
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            ["-b", id, root.join(file).to_str().unwrap()]
        );
    }
    assert!(serde_json::from_str::<Editor>("\"terminal\"").is_err());
    assert!(command(&Access::default(), &f.path, file, Editor::Vscode).is_err());
    symlink(root.join(file), root.join("link")).unwrap();
    symlink(root.join("src"), root.join("alias")).unwrap();
    for path in [
        "/etc/hosts",
        "../a",
        ".Git/config",
        "missing",
        "src",
        "link",
        "alias/-示例 ; $name.ts",
    ] {
        assert!(command(&f.access, &f.path, path, Editor::Vscode).is_err());
    }
}

#[test]
fn first_push_ignores_different_upstream_and_publishes_only_current_branch() {
    let mut f = Fixture::new(true);
    let dest = local_destination(&f);
    f.git(&["push", "origin", "topic"]);
    let original = f.git(&["rev-parse", "HEAD"]);
    f.git(&["switch", "-c", "feature/ui", "--track", "origin/topic"]);
    f.save("a", "current change");
    let q = combined(&mut f, &["a"]);
    let plan = f.preview(&q);
    assert!(plan.summary.contains("新建"));
    assert_eq!(plan.target, "origin/feature/ui");
    assert_eq!(raw(dest.path(), &["branch", "--list", "feature/ui"]), "");
    let result = execute(&f.access, &q, &plan.token, "").unwrap();
    assert_eq!(result.push_error, None);
    assert_eq!(
        raw(dest.path(), &["rev-parse", "refs/heads/feature/ui"]),
        f.git(&["rev-parse", "HEAD"])
    );
    assert_eq!(
        raw(dest.path(), &["rev-parse", "refs/heads/topic"]),
        original
    );
    assert_eq!(
        f.git(&["rev-parse", "--abbrev-ref", "@{upstream}"]),
        "origin/topic"
    );
}

#[test]
#[ignore = "run with Finder PATH, local nvm and offline disposable npm cache"]
fn git_hooks_with_finder_path() {
    let mut f = Fixture::new(true);
    assert!(terminal::git_node(f.dir(), None).unwrap().is_none());
    let dest = local_destination(&f);
    f.save("package.json", r#"{"engines":{"node":">=22"}}"#);
    let expected = terminal::tools(&f.access, &f.path)
        .unwrap()
        .versions
        .into_iter()
        .find(|s| s.starts_with("v22."))
        .unwrap();
    let auto = terminal::tools(&f.access, &f.path)
        .unwrap()
        .recommended
        .unwrap();
    assert!(
        auto[1..]
            .split('.')
            .next()
            .unwrap()
            .parse::<usize>()
            .unwrap()
            >= 22
    );
    assert_eq!(
        terminal::git_node(f.dir(), None)
            .unwrap()
            .unwrap()
            .file_name()
            .unwrap()
            .to_str()
            .unwrap(),
        auto
    );
    f.save(".nvmrc", "18");
    assert!(terminal::tools(&f.access, &f.path)
        .unwrap()
        .recommended
        .unwrap()
        .starts_with("v18."));
    f.access=Access::load(&serde_json::json!({"sources":[{"root":f.path,"base":"HEAD","node":expected}],"marks":{},"notes":[]}).to_string()).unwrap();
    for hook in ["pre-commit", "commit-msg", "pre-push", "post-merge"] {
        let file = format!(".git/hooks/{hook}");
        f.save(&file,&format!("#!/bin/sh\nset -e\nnpx --version >/dev/null\ntest \"$(node -v)\" = \"{expected}\"\necho {hook} >> .git/ran\n"));
        fs::set_permissions(f.dir().join(file), fs::Permissions::from_mode(0o700)).unwrap();
    }
    fs::remove_file(f.dir().join(".nvmrc")).unwrap();
    fs::remove_file(f.dir().join("package.json")).unwrap();
    f.save("a", "example");
    let q = combined(&mut f, &["a"]);
    let p = f.preview(&q);
    let receipt = execute(&f.access, &q, &p.token, "").unwrap();
    assert_eq!(receipt.push_error, None);
    assert_eq!(
        raw(dest.path(), &["rev-parse", "topic"]),
        f.git(&["rev-parse", "HEAD"])
    );
    f.git(&["switch", "-c", "side"]);
    f.save("a", "other");
    f.git(&["add", "a"]);
    let q = f.picks(&["a"]);
    f.run(q.action);
    f.git(&["switch", "topic"]);
    f.run(Action::Merge {
        source: "refs/heads/side".into(),
    });
    let ran = fs::read_to_string(f.dir().join(".git/ran")).unwrap();
    assert!(ran.starts_with("pre-commit\ncommit-msg\npre-push\n") && ran.ends_with("post-merge\n"));
}

#[test]
fn veto_is_actionable_and_never_forwards_hook_output() {
    let mut f = Fixture::new(true);
    f.save("a", "edited");
    f.save("delete", "keep staged");
    f.git(&["add", "delete"]);
    let before = f.git(&["write-tree"]);
    let q = f.picks(&["a"]);
    let plan = f.preview(&q);
    f.save(".git/hooks/pre-commit","#!/bin/sh\necho 'pre-commit: npx: command not found; private-fixture /demo' >&2\nexit 127\n");
    fs::set_permissions(
        f.dir().join(".git/hooks/pre-commit"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let msg = execute(&f.access, &q, &plan.token, "").unwrap_err().message;
    assert!(
        msg.contains("Git 提交失败")
            && msg.contains("找不到 npx")
            && !msg.contains("fixture")
            && !msg.contains("/demo")
    );
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    assert_eq!(f.git(&["write-tree"]), before);
    f.access.sources[0].node = Some("../../invalid".into());
    assert!(execute(&f.access, &q, &plan.token, "")
        .unwrap_err()
        .message
        .contains("Node 不可用"));
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
}

#[test]
#[ignore = "isolated offline test with GITDESK_HOOK_MODULES pointing to fixture CLI dependencies"]
fn offline_commit_tools() {
    let mut f = Fixture::new(true);
    let modules = std::env::var_os("GITDESK_HOOK_MODULES").unwrap();
    std::os::unix::fs::symlink(modules, f.dir().join("node_modules")).unwrap();
    f.save(".gitignore", "node_modules\n");
    f.save("package.json",r#"{"name":"sample","private":true,"engines":{"node":">=22"},"lint-staged":{"*.js":"eslint --fix --no-warn-ignored"}}"#);
    f.save(
        ".commitlintrc.cjs",
        "module.exports = {extends:['@commitlint/config-conventional']}\n",
    );
    f.save(
        "eslint.config.cjs",
        "module.exports = [{rules:{'no-undef':'error'}}]\n",
    );
    f.git(&[
        "add",
        ".gitignore",
        "package.json",
        ".commitlintrc.cjs",
        "eslint.config.cjs",
    ]);
    f.git(&["commit", "-m", "chore: 初始化校验"]);
    for (hook, cmd) in [
        ("pre-commit", "npx lint-staged --allow-empty"),
        ("commit-msg", "npx --no-install commitlint --edit \"$1\""),
    ] {
        let path = format!(".git/hooks/{hook}");
        f.save(
            &path,
            &format!("#!/bin/sh\nexport PATH=\"node_modules/.bin:$PATH\"\n{cmd}\n"),
        );
        fs::set_permissions(f.dir().join(path), fs::Permissions::from_mode(0o700)).unwrap();
    }
    f.save("delete", "keep staged");
    f.git(&["add", "delete"]);
    let before = f.git(&["write-tree"]);
    for (code, subject, cause) in [
        ("missingValue();\n", "fix: 修复逻辑", "ESLint"),
        ("const a = 1;\n", "修复逻辑", "Commitlint"),
        ("const a = 1;\n", "fix: 修复逻辑", ""),
    ] {
        f.save("demo.js", code);
        let mut q = f.picks(&["demo.js"]);
        let Action::Commit { message, .. } = &mut q.action else {
            unreachable!()
        };
        *message = subject.into();
        let p = f.preview(&q);
        let result = execute(&f.access, &q, &p.token, "");
        if cause.is_empty() {
            result.unwrap();
            assert_eq!(
                f.git(&["show", "--pretty=", "--name-only", "HEAD"]),
                "demo.js"
            );
            assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "delete");
        } else {
            let error = result.unwrap_err();
            assert!(error.message.contains(cause), "{}", error.message);
            let report = serde_json::to_string(&error).unwrap();
            if cause == "ESLint" {
                assert!(
                    report.contains("demo.js")
                        && report.contains("no-undef")
                        && report.contains("missingValue")
                );
            } else {
                assert!(report.contains("type-empty") && report.contains("subject-empty"));
            }
            assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
            assert_eq!(f.git(&["write-tree"]), before);
        }
        assert_eq!(fs::read_to_string(f.dir().join("demo.js")).unwrap(), code);
    }
}

#[test]
fn commit_and_push_reports_only_the_failed_check_without_pushing() {
    let mut f = Fixture::new(true);
    let dest = local_destination(&f);
    f.save("demo.ts", "const total: number = 'string'\n");
    let q = combined(&mut f, &["demo.ts"]);
    let plan = f.preview(&q);
    let hook = ".git/hooks/pre-commit";
    f.save(hook,"#!/bin/sh\necho \"$PWD/demo.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\"\necho 'private-fixture' >&2\nexit 1\n");
    fs::set_permissions(f.dir().join(hook), fs::Permissions::from_mode(0o700)).unwrap();
    let failure = execute(&f.access, &q, &plan.token, "").unwrap_err();
    assert!(failure.message.contains("TypeScript"));
    let json = serde_json::to_value(failure).unwrap();
    assert_eq!(json["issues"][0]["path"], "demo.ts");
    assert_eq!(json["issues"][0]["line"], 1);
    assert_eq!(json["issues"][0]["column"], 7);
    assert_eq!(json["issues"][0]["rule"], "TS2322");
    assert!(!json.to_string().contains("private-fixture"));
    assert_eq!(f.git(&["rev-parse", "HEAD"]), q.head);
    assert!(raw(dest.path(), &["for-each-ref"]).is_empty());
}

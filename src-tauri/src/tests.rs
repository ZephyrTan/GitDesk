use super::repo::*;
use std::{fs, os::unix::fs::symlink, path::Path, process::Command};
use tempfile::{tempdir, TempDir};
fn git(d: &Path, args: &[&str]) {
    assert!(
        Command::new("/usr/bin/git")
            .current_dir(d)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid"
            ])
            .args(args)
            .output()
            .unwrap()
            .status
            .success(),
        "{args:?}"
    );
}
fn fixture() -> TempDir {
    let d = tempdir().unwrap();
    let p = d.path();
    git(p, &["init", "-b", "main"]);
    fs::write(p.join("a"), "base\n").unwrap();
    fs::write(p.join(".gitignore"), "exclude/\n").unwrap();
    git(p, &["add", "--", "a", ".gitignore"]);
    git(p, &["commit", "-m", "baseline"]);
    d
}
#[test]
fn combined() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    git(p, &["switch", "-c", "review"]);
    fs::write(p.join("a"), "commit\n").unwrap();
    git(p, &["commit", "-am", "first"]);
    fs::write(p.join("a"), "index\n").unwrap();
    git(p, &["add", "--", "a"]);
    fs::write(p.join("a"), "disk\n").unwrap();
    fs::create_dir(p.join("exclude")).unwrap();
    fs::write(p.join("exclude/no"), "ignore").unwrap();
    fs::write(p.join("新 文件\n.ts"), "new").unwrap();
    let raw = fs::read(p.join(".git/index")).unwrap();
    let auto = scan(dir, "").unwrap();
    assert_eq!(auto.base, "HEAD");
    assert!(!auto.files[0].committed);
    let r = scan(dir, "main").unwrap();
    assert_eq!(r.base, "main");
    assert_eq!(r.files.len(), 2);
    let f = &r.files[0];
    assert!(f.committed && f.staged && f.unstaged);
    let all = detail(dir, f, false).unwrap();
    assert_eq!(all.before, "base\n");
    assert_eq!(all.after, "disk\n");
    assert!(!all.identical);
    let stage = detail(dir, f, true).unwrap();
    assert_eq!(stage.before, "commit\n");
    assert_eq!(stage.after, "index\n");
    assert_eq!(r.files[1].kind, "U");
    assert_eq!(detail(dir, &r.files[1], false).unwrap().after, "new");
    assert_eq!(fs::read(p.join(".git/index")).unwrap(), raw);
    fs::write(p.join("新 文件\n.ts"), "v2!").unwrap();
    assert!(detail(dir, &r.files[1], false).is_err());
    let next = scan(dir, "main").unwrap();
    assert_ne!(r.files[1].version, next.files[1].version);
    assert_eq!(r.files[0].version, next.files[0].version);
    assert_eq!(
        detail(dir, &scan(dir, "HEAD").unwrap().files[0], false)
            .unwrap()
            .before,
        "commit\n"
    );
}
#[test]
fn new_repo_and_guardrails() {
    let d = tempdir().unwrap();
    let p = d.path();
    let dir = p.to_str().unwrap();
    git(p, &["init", "-b", "main"]);
    assert!(scan(dir, "").unwrap().files.is_empty());
    fs::write(p.join("file"), "ok").unwrap();
    fs::write(p.join("binary"), [0u8, 2]).unwrap();
    fs::write(p.join(".env"), "private fixture").unwrap();
    symlink(p.join(".env"), p.join("link")).unwrap();
    fs::write(p.join("large"), vec![1; 1048577]).unwrap();
    let s = scan(dir, "").unwrap();
    assert_eq!(s.files.len(), 5);
    for f in s.files {
        if f.path == "link" {
            let link = detail(dir, &f, false).unwrap();
            assert!(link.local_only && f.mode == "120000");
            assert_eq!(link.after, p.join(".env").to_str().unwrap());
            assert_ne!(link.after, "private fixture");
            continue;
        }
        assert!(f.issue.is_empty());
        let d = detail(dir, &f, false).unwrap();
        assert_eq!(d.local_only, f.path == ".env");
        match f.path.as_str() {
            "file" => assert_eq!(d.after, "ok"),
            ".env" => assert_eq!(d.after, "private fixture"),
            "binary" => assert_eq!(d.after, "AAI="),
            "large" => {
                assert_eq!(d.bytes.unwrap().after_size, 1048577);
                assert_eq!(detail_page(dir, &f, false, 1048576).unwrap().after, "AQ==");
            }
            _ => panic!("unexpected file"),
        }
    }
    assert!(scan(dir, "--bad").is_err());
}
#[test]
fn deletes_and_stage() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    fs::remove_file(p.join("a")).unwrap();
    git(p, &["add", "-u"]);
    let f = &scan(dir, "").unwrap().files[0];
    assert_eq!(f.kind, "D");
    assert!(detail(dir, f, false).unwrap().identical);
    fs::write(p.join("a"), "reborn").unwrap();
    let r = scan(dir, "").unwrap();
    assert_eq!(r.files.len(), 1);
    let f = &r.files[0];
    assert!(f.staged && f.unstaged);
    assert_eq!(f.kind, "U");
    assert!(!detail(dir, f, false).unwrap().identical);
}
#[test]
fn branch_only_and_clean() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    git(p, &["switch", "-c", "topic"]);
    fs::write(p.join("a"), "newcommit").unwrap();
    git(p, &["commit", "-am", "commit"]);
    let f = &scan(dir, "main").unwrap().files[0];
    assert!(f.committed && !f.unstaged && !f.staged);
    assert_eq!(detail(dir, f, false).unwrap().after, "newcommit");
    assert!(scan(dir, "HEAD").unwrap().files.is_empty());
}
#[test]
fn performance() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    for n in 0..1000 {
        fs::write(p.join(format!("new{n:04}.ts")), "x".repeat(1024)).unwrap()
    }
    let mut samples = vec![];
    for _ in 0..20 {
        let t = std::time::Instant::now();
        let r = scan(dir, "").unwrap();
        assert_eq!(r.files.len(), 1000);
        samples.push(t.elapsed().as_millis());
    }
    samples.sort();
    println!(
        "1000 files x 20 scan, median {}ms p95 {}ms",
        samples[9], samples[18]
    );
}

#[test]
fn rename_and_index_only_changes() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    git(p, &["mv", "a", "renamed.ts"]);
    let r = scan(dir, "HEAD").unwrap();
    assert_eq!(r.files.len(), 2);
    assert_eq!(r.files[0].kind, "D");
    assert_eq!(r.files[1].kind, "A");
    assert!(detail(dir, &r.files[1], false).unwrap().identical);
    fs::write(p.join("renamed.ts"), "changed").unwrap();
    git(p, &["add", "--", "renamed.ts"]);
    fs::write(p.join("renamed.ts"), "base\n").unwrap();
    let r2 = scan(dir, "HEAD").unwrap();
    assert_eq!(r.files[1].version, r2.files[1].version);
    assert_ne!(r.files[1].stage_version, r2.files[1].stage_version);
    assert!(!detail(dir, &r2.files[1], false).unwrap().identical);
}
#[test]
fn conflict_stays_pending() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    git(p, &["switch", "-c", "topic"]);
    fs::write(p.join("a"), "topic\n").unwrap();
    git(p, &["commit", "-am", "topic"]);
    git(p, &["switch", "main"]);
    fs::write(p.join("a"), "main\n").unwrap();
    git(p, &["commit", "-am", "main"]);
    let e = Command::new("/usr/bin/git")
        .current_dir(p)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "merge",
            "--no-commit",
            "topic",
        ])
        .output()
        .unwrap();
    assert!(!e.status.success());
    let r = scan(dir, "").unwrap();
    assert_eq!(r.files[0].kind, "!");
    assert!(detail(dir, &r.files[0], false).is_err());
}

#[test]
fn paged_bytes_compare_versions_and_reject_stale_reads() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    let mut data = vec![b'a'; 2 * 1024 * 1024 + 1];
    fs::write(p.join("a"), &data).unwrap();
    git(p, &["commit", "-am", "before"]);
    data[8192] = b'b';
    *data.last_mut().unwrap() = b'z';
    fs::write(p.join("a"), &data).unwrap();
    git(p, &["add", "a"]);
    let f = &scan(dir, "HEAD").unwrap().files[0];
    let d = detail(dir, f, false).unwrap();
    assert!(d.identical && d.before[..100] == d.after[..100]);
    let first = d.bytes.unwrap();
    assert_eq!(first.next_change, Some(8192));
    let last = detail_page(dir, f, true, 2 * 1024 * 1024).unwrap();
    assert_eq!(last.before, "YQ==");
    assert_eq!(last.after, "eg==");
    assert_eq!(last.bytes.unwrap().prev_change, Some(8192));
    for n in [1, 3 * 1024 * 1024, u64::MAX] {
        assert!(detail_page(dir, f, false, n).is_err());
    }
    data[0] = b'c';
    fs::write(p.join("a"), &data).unwrap();
    assert!(detail_page(dir, f, false, 8192).is_err());
    let changed = &scan(dir, "HEAD").unwrap().files[0];
    assert_ne!(f.version, changed.version);
    assert!(!detail(dir, changed, false).unwrap().identical);
    assert_eq!(f.stage_version, changed.stage_version);
    fs::remove_file(p.join("a")).unwrap();
    let deleted = &scan(dir, "HEAD").unwrap().files[0];
    let d = detail(dir, deleted, false).unwrap();
    assert!(d.bytes.is_some() && d.after.is_empty() && !d.identical);
}

#[test]
fn paged_review_cost() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    let data = vec![0x91; 16 * 1024 * 1024];
    fs::write(p.join("asset"), &data).unwrap();
    let mut times = vec![];
    for i in 0..20 {
        let now = std::time::Instant::now();
        let review = scan(dir, "HEAD").unwrap();
        let d = detail_page(dir, &review.files[0], false, i * 8192).unwrap();
        assert!(d.bytes.is_some() && d.after.len() < 11000);
        times.push(now.elapsed().as_millis());
    }
    times.sort();
    println!(
        "16 MiB scan + page x 20, median {}ms p95 {}ms",
        times[9], times[18]
    );
}

#[test]
fn auto_base_uses_exact_remote_branch_and_respects_manual_choice() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    git(p, &["switch", "-c", "feature/cart"]);
    git(p, &["remote", "add", "origin", "."]);
    git(p, &["remote", "add", "team", "."]);
    git(p, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(
        p,
        &["update-ref", "refs/remotes/team/other/feature/cart", "HEAD"],
    );
    git(p, &["branch", "origin/feature/cart"]);
    fs::write(p.join("published"), "done").unwrap();
    git(p, &["add", "published"]);
    git(p, &["commit", "-m", "published"]);
    git(p, &["branch", "--set-upstream-to=origin/main"]);
    fs::write(p.join("pending"), "next").unwrap();
    git(p, &["add", "pending"]);
    git(p, &["commit", "-m", "pending"]);
    fs::write(p.join("local"), "local").unwrap();
    let auto = || scan(dir, "").unwrap();
    let local = auto();
    assert_eq!(local.base, "HEAD");
    assert_eq!(local.files.len(), 1);
    assert_eq!(local.files[0].path, "local");
    git(
        p,
        &["update-ref", "refs/remotes/team/feature/cart", "HEAD~1"],
    );
    let team = auto();
    assert_eq!(team.base, "team/feature/cart");
    assert_eq!(team.files.len(), 2);
    assert!(team
        .files
        .iter()
        .any(|f| f.path == "pending" && f.committed));
    git(
        p,
        &["update-ref", "refs/remotes/second/feature/cart", "HEAD"],
    );
    assert_eq!(auto().base, "HEAD"); // Multiple equally good matches.
    git(
        p,
        &["update-ref", "refs/remotes/origin/feature/cart", "HEAD"],
    );
    let origin = auto();
    assert!(origin.base.ends_with("origin/feature/cart"));
    assert_eq!(origin.files.len(), 1); // Local branch with that spelling is older.
    assert_eq!(scan(dir, &origin.base).unwrap().files.len(), 1);
    git(
        p,
        &["branch", "--set-upstream-to=refs/remotes/team/feature/cart"],
    );
    assert_eq!(auto().base, "team/feature/cart");
    assert_eq!(scan(dir, "HEAD").unwrap().files.len(), 1);
    assert_eq!(scan(dir, "main").unwrap().files.len(), 3);
    assert!(scan(dir, "gone").is_err());
    git(p, &["switch", "--detach"]);
    assert_eq!(auto().base, "HEAD");
    git(p, &["switch", "main"]);
    assert_eq!(auto().base, "origin/main");
}

#[test]
fn scoped_scan_matches_reviewed_versions_and_only_returns_requested_files() {
    let d = fixture();
    let p = d.path();
    let dir = p.to_str().unwrap();
    git(p, &["switch", "-c", "topic"]);
    fs::write(p.join("a"), "committed\n").unwrap();
    git(p, &["commit", "-am", "topic change"]);
    fs::write(p.join("a"), "staged\n").unwrap();
    git(p, &["add", "a"]);
    fs::write(p.join("a"), "working\n").unwrap();
    fs::write(p.join("untouched-by-selection"), "skip").unwrap();
    fs::write(p.join("new[1]"), "added").unwrap();
    fs::create_dir(p.join("exclude")).unwrap();
    fs::write(p.join("exclude/hidden"), "ignored").unwrap();
    let full = scan(dir, "main").unwrap();
    assert_eq!(full.files.len(), 3);
    let selected = scan_matching(dir, "main", |path| {
        matches!(path, "a" | "new[1]" | "exclude/hidden")
    })
    .unwrap();
    assert_eq!((selected.branch, selected.base), (full.branch, full.base));
    assert_eq!(selected.files.len(), 2);
    for (before, after) in full.files.iter().zip(&selected.files) {
        assert_eq!(
            serde_json::to_value(before).unwrap(),
            serde_json::to_value(after).unwrap()
        );
    }
}

#[test]
fn parked_import_deduplicates_aliases_but_keeps_separate_worktrees() {
    let base = fixture();
    let temp = tempdir().unwrap();
    let alias = temp.path().join("link");
    symlink(base.path(), &alias).unwrap();
    let work = temp.path().join("linked");
    git(
        base.path(),
        &[
            "worktree",
            "add",
            "--detach",
            work.to_str().unwrap(),
            "HEAD",
        ],
    );
    let paths = |p: &Path| p.to_str().unwrap().to_string();
    let report = discover_projects(
        vec![
            paths(base.path()),
            paths(&work),
            paths(&work),
            paths(temp.path()),
        ],
        false,
        vec![paths(&alias)],
    )
    .unwrap();
    assert_eq!(report.roots, vec![paths(&work.canonicalize().unwrap())]);
    assert_eq!((report.duplicates, report.invalid), (2, 1));
    let report = discover_projects(vec![paths(&alias), paths(base.path())], false, vec![]).unwrap();
    assert_eq!(
        report.roots,
        vec![paths(&base.path().canonicalize().unwrap())]
    );
    assert_eq!(report.duplicates, 1);
}

#[test]
fn parked_import_parent_checks_immediate_directories_only() {
    let d = tempdir().unwrap();
    let root = d.path().canonicalize().unwrap();
    let p = |s: &str| root.join(s).to_str().unwrap().to_string();
    for name in ["a", "b", "not-repo/nested", "broken/.git"] {
        fs::create_dir_all(root.join(name)).unwrap()
    }
    for name in ["a", "b", "not-repo/nested"] {
        git(&root.join(name), &["init", "-b", "main"])
    }
    symlink(root.join("not-repo/nested"), root.join("outside-link")).unwrap();
    fs::write(root.join("ignore.txt"), "ignored").unwrap();
    let report = discover_projects(vec![p("")], true, vec![p("a")]).unwrap();
    assert_eq!(report.roots, vec![p("b")]);
    assert_eq!((report.duplicates, report.invalid), (1, 2));
    assert!(discover_projects(vec![p("missing")], true, vec![]).is_err());
    assert!(discover_projects(vec![], true, vec![]).is_err());
}

#[test]
fn parked_import_same_name_is_not_identity() {
    let d = tempdir().unwrap();
    let mut roots = vec![];
    for side in ["east", "west"] {
        let path = d
            .path()
            .canonicalize()
            .unwrap()
            .join(side)
            .join("同名 目录");
        fs::create_dir_all(&path).unwrap();
        git(&path, &["init", "-b", "main"]);
        roots.push(path.to_str().unwrap().to_string());
    }
    let report = discover_projects(roots.clone(), false, vec![]).unwrap();
    assert_eq!(report.roots, roots);
}

#[test]
fn parked_import_cost_for_mixed_parent() {
    let t = tempdir().unwrap();
    let parent = t.path().canonicalize().unwrap();
    let mut existing = vec![];
    for i in 0..100 {
        let dir = parent.join(format!("project-{i:03}"));
        fs::create_dir(&dir).unwrap();
        if i < 80 {
            git(&dir, &["init", "-b", "main"])
        }
        if i < 40 {
            existing.push(dir.to_str().unwrap().to_owned());
        }
    }
    let mut ms = vec![];
    for _ in 0..20 {
        let start = std::time::Instant::now();
        let report = discover_projects(
            vec![parent.to_str().unwrap().to_owned()],
            true,
            existing.clone(),
        )
        .unwrap();
        ms.push(start.elapsed().as_millis());
        assert_eq!(
            (report.roots.len(), report.duplicates, report.invalid),
            (40, 40, 20)
        );
    }
    ms.sort_unstable();
    eprintln!("100 parked candidates x20 (40 new/40 duplicates/20 invalid): median {}ms p95 {}ms max {}ms",ms[9],ms[18],ms[19]);
}

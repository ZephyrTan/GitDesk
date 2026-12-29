use super::*;
use journal::{page, summary, Mode, Query, Side};

#[test]
fn important_branch_names_are_consistent_and_do_not_match_feature_prefixes() {
    for branch in [
        "main",
        "master",
        "prod",
        "production",
        "test",
        "dev",
        "develop",
        "develop-all",
        "develop-team",
        "it",
        "pre",
        "staging",
        "uat",
        "release/v5",
    ] {
        assert!(important(branch), "{branch}");
    }
    for branch in [
        "feature/release/v5",
        "feature/prod",
        "testing",
        "preview",
        "development",
        "feature/main",
        "fix/it",
    ] {
        assert!(!important(branch), "{branch}");
    }
}
fn diff(access: &Access, path: &str, id: &str, file: &str) -> Result<journal::Pair> {
    journal::diff(access, path, id, file, None)
}

#[test]
fn history_compares_snapshots_in_either_direction_without_changing_index() {
    let f = Fixture::new(true);
    let base = f.git(&["rev-parse", "HEAD"]);
    f.save("a", "edit\n");
    f.save("新增", "one\n");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-m", "middle"]);
    f.save("a", "base\n");
    f.save("新增", "two\n");
    f.git(&["commit", "-am", "end"]);
    let tip = f.git(&["rev-parse", "HEAD"]);
    f.save("新增", "unrelated\n");
    f.git(&["add", "新增"]);
    let index = fs::read(f.dir().join(".git/index")).unwrap();
    let files = journal::files_between(&f.access, &f.path, &base, &tip).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].kind, "A");
    let patch = journal::diff(&f.access, &f.path, &tip, "新增", Some(&base)).unwrap();
    assert_eq!(patch.before, "");
    assert_eq!(patch.after, "two\n");
    let reverse = journal::diff(&f.access, &f.path, &base, "新增", Some(&tip)).unwrap();
    assert_eq!((reverse.before, reverse.after), (patch.after, patch.before));
    assert!(journal::diff(&f.access, &f.path, &tip, "a", Some(&base)).is_err());
    let blob = f.git(&["rev-parse", "HEAD:a"]);
    assert!(journal::files_between(&f.access, &f.path, &blob, &tip).is_err());
    assert!(journal::files_between(&f.access, &f.path, &base, "HEAD~1").is_err());
    assert!(journal::files_between(&f.access, &f.path, &base, &base)
        .unwrap()
        .is_empty());
    assert_eq!(index, fs::read(f.dir().join(".git/index")).unwrap());
}

#[test]
fn history_reads_real_parents_modes_and_literal_files_without_writes() {
    let f = Fixture::new(true);
    let root = f.git(&["rev-parse", "HEAD"]);
    let base = summary(&f.access, &f.path, &root).unwrap();
    assert!(base.parents.is_empty());
    assert_eq!(base.files.len(), 2);
    let new = diff(&f.access, &f.path, &root, "a").unwrap();
    assert_eq!((new.before.as_str(), new.after.as_str()), ("", "base\n"));
    let unusual = ":(glob)*\t\n文件";
    f.save(unusual, "literal\n\n");
    f.save(".env", "SAMPLE=true\n");
    f.save("a", "one\n");
    fs::remove_file(f.dir().join("delete")).unwrap();
    f.git(&["add", "-A"]);
    f.git(&["commit", "-m", "改动\t主题", "-m", "一行\n下一行"]);
    let i = info(&f.access, &f.path, "").unwrap();
    assert_eq!(i.history[0].parents, vec![root.clone()]);
    assert_eq!(i.ref_tips["refs/heads/topic"], i.head);
    let index = fs::read(f.dir().join(".git/index")).unwrap();
    let files = summary(&f.access, &f.path, &i.head).unwrap();
    assert_eq!(files.body, "一行\n下一行");
    assert!(!files.truncated);
    assert_eq!(files.parents, vec![root]);
    assert_eq!(files.files.len(), 4);
    assert_eq!(
        diff(&f.access, &f.path, &i.head, unusual).unwrap().after,
        "literal\n\n"
    );
    let removed = diff(&f.access, &f.path, &i.head, "delete").unwrap();
    assert_eq!(removed.before, "remove");
    assert_eq!(removed.after, "");
    assert!(
        diff(&f.access, &f.path, &i.head, ".env")
            .unwrap()
            .local_only
    );
    assert!(diff(&f.access, &f.path, &i.head, "../b").is_err());
    assert!(diff(&f.access, &f.path, &i.head, ".git/config").is_err());
    assert!(diff(&f.access, &f.path, &i.head, "missing").is_err());
    assert!(summary(&f.access, &f.path, "--help").is_err());
    assert!(summary(&Access::default(), &f.path, &i.head).is_err());
    assert_eq!(index, fs::read(f.dir().join(".git/index")).unwrap());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), i.head);
}

#[test]
fn history_filters_direction_file_and_merge_vs_first_parent() {
    let f = Fixture::new(true);
    f.git(&["switch", "-c", "other"]);
    f.save("extra", "feature\n");
    f.git(&["add", "extra"]);
    f.git(&["commit", "-m", "other"]);
    let tip = f.git(&["rev-parse", "HEAD"]);
    f.git(&["switch", "topic"]);
    f.save("a", "topic\n");
    f.git(&["commit", "-am", "topic"]);
    let head = f.git(&["rev-parse", "HEAD"]);
    let mut q = Query {
        branches: None,
        head: head.clone(),
        tip: tip.clone(),
        source: "refs/heads/other".into(),
        side: Side::Incoming,
        file: None,
        mode: Mode::All,
        period: None,
        skip: 0,
    };
    let incoming = page(&f.access, &f.path, &q).unwrap();
    let counts = journal::compare(&f.access, &f.path, &head, &q.source, &tip).unwrap();
    assert_eq!((counts.outgoing, counts.incoming), (1, 1));
    assert_eq!(counts.latest.unwrap().id, tip);
    assert!(journal::compare(&f.access, &f.path, &head, "refs/heads/topic", &tip).is_err());
    assert!(journal::compare(&f.access, &f.path, &head, &q.source, "--all").is_err());
    assert!(!incoming.more);
    assert_eq!(incoming.commits.len(), 1);
    assert_eq!(incoming.commits[0].id, tip);
    q.side = Side::Outgoing;
    assert_eq!(page(&f.access, &f.path, &q).unwrap().commits[0].id, head);
    q.file = Some("extra".into());
    assert!(page(&f.access, &f.path, &q).unwrap().commits.is_empty());
    q.side = Side::All;
    assert_eq!(page(&f.access, &f.path, &q).unwrap().commits.len(), 1);
    q.file = Some("../x".into());
    assert!(page(&f.access, &f.path, &q).is_err());
    q.file = None;
    q.skip = 2000;
    assert!(page(&f.access, &f.path, &q).is_err());
    q.skip = 0;
    f.git(&["merge", "--no-edit", "other"]);
    assert!(page(&f.access, &f.path, &q).is_err());
    let id = f.git(&["rev-parse", "HEAD"]);
    let detail = summary(&f.access, &f.path, &id).unwrap();
    assert_eq!(detail.parents, vec![head.clone(), tip.clone()]);
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "extra");
    assert!(diff(&f.access, &f.path, &id, "a").is_err());
    q.head = id.clone();
    q.tip = id.clone();
    q.source.clear();
    q.mode = Mode::Merges;
    let merges = page(&f.access, &f.path, &q).unwrap();
    assert_eq!(merges.commits.len(), 1);
    assert_eq!(merges.commits[0].parents, detail.parents);
    q.file = Some("extra".into());
    let filtered = page(&f.access, &f.path, &q).unwrap();
    assert_eq!(filtered.commits.len(), 1);
    assert_eq!(filtered.commits[0].parents, detail.parents);
    q.file = Some("a".into());
    assert!(page(&f.access, &f.path, &q).unwrap().commits.is_empty());
    q.file = None;
    q.mode = Mode::FirstParent;
    let mainline = page(&f.access, &f.path, &q).unwrap();
    assert_eq!(mainline.commits.len(), 3);
    assert_eq!(mainline.commits[1].id, head);
    assert!(!mainline.commits.iter().any(|c| c.id == tip));
    let current = journal::coverage(&f.access, &f.path, &id).unwrap();
    assert_eq!(current.branches["refs/heads/other"], tip);
    assert!(!current.shallow);
    assert!(journal::coverage(&f.access, &f.path, &head).is_err());
    f.git(&["branch", "-d", "other"]);
    // Current refs can advance and source refs can disappear. The first
    // introduction must still resolve to the exact merge, not the new HEAD.
    f.git(&["commit", "--allow-empty", "-m", "after merge"]);
    let updated = f.git(&["rev-parse", "HEAD"]);
    let trace =
        |oid: &str, name: &str, tip: &str| journal::trace(&f.access, &f.path, oid, name, tip);
    match trace(&tip, "refs/heads/topic", &updated).unwrap() {
        journal::Integration::Merge { commit, sources } => {
            assert_eq!(commit.id, id);
            assert_eq!(sources, [1]);
        }
        _ => panic!("expected merge"),
    }
    assert!(matches!(
        trace(&head, "refs/heads/topic", &updated),
        Ok(journal::Integration::Direct)
    ));
    assert!(trace(&tip, "refs/heads/topic", &id).is_err());
    assert!(trace("--all", "refs/heads/topic", &updated).is_err());
    assert!(trace(&tip, "--list", &updated).is_err());
    let merge = journal::context(&f.access, &f.path, &id).unwrap();
    assert_eq!(merge.parents.len(), 2);
    assert_eq!(merge.parents[0].id, head);
    assert_eq!(merge.parents[1].id, tip);
    assert!(!merge.branches.contains_key("refs/heads/other"));
    let side = journal::introduced(&f.access, &f.path, &id, &tip, 0).unwrap();
    assert_eq!(side.total, 1);
    assert_eq!(side.page.commits[0].id, tip);
    assert!(!side.page.more);
    for (m, p, n) in [
        (&id, &head, 0),
        (&head, &tip, 0),
        (&id, &tip, 1),
        (&id, &tip, 2000),
    ] {
        assert!(journal::introduced(&f.access, &f.path, m, p, n).is_err());
    }
    assert!(journal::introduced(&f.access, &f.path, &id, "--all", 0).is_err());
    assert!(journal::context(&f.access, &f.path, "HEAD").is_err());
    assert!(journal::context(&Access::default(), &f.path, &id).is_err());
}

#[test]
fn history_preserves_seconds_offsets_and_both_identities_across_a_fast_forward() {
    let f = Fixture::new(true);
    let base = f.git(&["rev-parse", "HEAD"]);
    f.git(&["switch", "-c", "side"]);
    let authored = "2025-11-16T11:12:13+05:30";
    let committed = "2025-11-17T21:22:23-04:00";
    let result = repo::command(f.dir())
        .args(["commit", "--allow-empty", "-m", "message\twith tab"])
        .env("GIT_AUTHOR_DATE", authored)
        .env("GIT_COMMITTER_DATE", committed)
        .env("GIT_AUTHOR_NAME", "Author")
        .output()
        .unwrap();
    assert!(result.status.success());
    let tip = f.git(&["rev-parse", "HEAD"]);
    f.git(&["tag", "plain"]);
    f.git(&["tag", "-a", "annotated", "-m", "release fixture"]);
    f.git(&["update-ref", "refs/remotes/demo/ship", &tip]);
    f.git(&[
        "symbolic-ref",
        "refs/remotes/demo/HEAD",
        "refs/remotes/demo/ship",
    ]);
    f.git(&["switch", "topic"]);
    let before = journal::coverage(&f.access, &f.path, &base).unwrap();
    assert!(!before.branches.contains_key("refs/heads/side"));
    f.git(&["merge", "--ff-only", "side"]);
    assert!(matches!(
        journal::trace(&f.access, &f.path, &base, "refs/heads/topic", &tip),
        Ok(journal::Integration::Direct)
    ));
    let after = journal::coverage(&f.access, &f.path, &tip).unwrap();
    assert_eq!(after.branches["refs/heads/side"], tip);
    let revs = info(&f.access, &f.path, "").unwrap().history;
    let c = &revs[0];
    assert_eq!((&*c.author, &*c.committer), ("Author", "Fixture"));
    assert_eq!(c.author_date, authored);
    assert_eq!(c.date, committed);
    assert_eq!(c.subject, "message\twith tab");
    assert_eq!(c.parents, vec![base.clone()]);
    assert!(revs.iter().all(|c| c.parents.len() < 2));
    let ctx = journal::context(&f.access, &f.path, &tip).unwrap();
    assert_eq!(ctx.tags, ["annotated", "plain"]);
    assert_eq!(ctx.branches.len(), 3);
    assert_eq!(ctx.branches["refs/remotes/demo/ship"], tip);
    let start = journal::context(&f.access, &f.path, &base).unwrap();
    assert!(start.tags.is_empty());
    assert!(start.parents.is_empty());
    assert_eq!(start.branches["refs/heads/topic"], tip);
}

#[test]
fn history_octopus_shows_each_parent_difference_and_paginates() {
    let f = Fixture::new(true);
    let base = f.git(&["rev-parse", "HEAD"]);
    for branch in ["feature/one", "feature/two"] {
        f.git(&["switch", "-c", branch, &base]);
        let path = branch.strip_prefix("feature/").unwrap();
        f.save(path, "new");
        f.git(&["add", path]);
        f.git(&["commit", "-m", path]);
    }
    for _ in 0..40 {
        f.git(&["commit", "--allow-empty", "-m", "extra"]);
    }
    f.git(&["switch", "topic"]);
    f.git(&[
        "merge",
        "--no-ff",
        "-m",
        "Both",
        "feature/one",
        "feature/two",
    ]);
    let id = f.git(&["rev-parse", "HEAD"]);
    let ctx = journal::context(&f.access, &f.path, &id).unwrap();
    assert_eq!(ctx.parents.len(), 3);
    assert!(
        matches!(journal::trace(&f.access,&f.path,&ctx.parents[2].id,"refs/heads/topic",&id),
        Ok(journal::Integration::Merge{sources,..}) if sources==[2])
    );
    let side = |index: usize, skip| {
        journal::introduced(&f.access, &f.path, &id, &ctx.parents[index].id, skip).unwrap()
    };
    assert_eq!(side(1, 0).total, 1);
    assert_eq!(side(1, 0).page.commits[0].subject, "one");
    let many = side(2, 0);
    assert_eq!(many.total, 41);
    assert_eq!(many.page.commits.len(), 40);
    assert!(many.page.more);
    let last = side(2, 40);
    assert_eq!(last.page.commits[0].subject, "two");
    assert!(!last.page.more);
}

#[test]
fn history_period_covers_inclusive_seconds_even_when_a_child_is_backdated() {
    let f = Fixture::new(true);
    for n in [2000, 2001, 2002, 1999] {
        let date = format!("@{} +0000", 1_700_000_000 + n);
        let result = repo::command(f.dir())
            .args(["commit", "--allow-empty", "-m", &format!("item {n}")])
            .env("GIT_COMMITTER_DATE", &date)
            .env("GIT_AUTHOR_DATE", "@1600000000 +0000")
            .output()
            .unwrap();
        assert!(result.status.success());
    }
    let head = f.git(&["rev-parse", "HEAD"]);
    let query = |start, end| {
        page(
            &f.access,
            &f.path,
            &Query {
                branches: None,
                head: head.clone(),
                tip: head.clone(),
                source: String::new(),
                file: None,
                mode: Mode::All,
                side: Side::All,
                skip: 0,
                period: Some(journal::Period { start, end }),
            },
        )
    };
    let exact = query(1700002000, 1700002001).unwrap();
    assert_eq!(
        exact
            .commits
            .iter()
            .map(|c| c.subject.as_str())
            .collect::<Vec<_>>(),
        ["item 2001", "item 2000"]
    );
    assert_eq!(query(1700002002, 1700002002).unwrap().commits.len(), 1);
    assert!(query(1600000000, 1600000000).unwrap().commits.is_empty());
    assert!(query(2, 1).is_err());
    assert!(query(0, u64::MAX).is_err());
}

#[test]
fn all_branches_report_other_merges_once_ignore_tag_only_and_pin_the_snapshot() {
    let f = Fixture::new(true);
    f.git(&["switch", "-c", "feature/first"]);
    f.save("feature", "added\n");
    f.git(&["add", "feature"]);
    f.git(&["commit", "-m", "side"]);
    f.git(&["switch", "-c", "feature/integration", "topic"]);
    f.git(&["merge", "--no-ff", "-m", "other merge", "feature/first"]);
    let other = f.git(&["rev-parse", "HEAD"]);
    f.git(&["update-ref", "refs/remotes/demo/integration", &other]);
    f.git(&["update-ref", "refs/remotes/demo/alias", &other]);
    f.git(&["commit", "--allow-empty", "-m", "tag only"]);
    f.git(&["tag", "archive"]);
    f.git(&["switch", "topic"]);
    f.git(&["branch", "-D", "feature/integration"]);
    let data = info(&f.access, &f.path, "").unwrap();
    assert_eq!(data.history.len(), 1);
    let mut query = Query {
        branches: Some(data.ref_version),
        head: data.head.clone(),
        tip: data.head,
        source: String::new(),
        side: Side::All,
        mode: Mode::All,
        file: None,
        period: None,
        skip: 0,
    };
    let all = page(&f.access, &f.path, &query).unwrap();
    assert_eq!(all.commits.len(), 3);
    assert!(!all.commits.iter().any(|c| c.subject == "tag only"));
    query.mode = Mode::Merges;
    let merges = page(&f.access, &f.path, &query).unwrap();
    assert_eq!(merges.commits.len(), 1);
    assert_eq!(merges.commits[0].id, other);
    query.file = Some("feature".into());
    assert_eq!(page(&f.access, &f.path, &query).unwrap().commits.len(), 1);
    query.side = Side::Incoming;
    assert!(page(&f.access, &f.path, &query).is_err());
    query.side = Side::All;
    query.source = "--all".into();
    assert!(page(&f.access, &f.path, &query).is_err());
    query.source.clear();
    f.git(&["branch", "feature/new"]);
    assert!(page(&f.access, &f.path, &query).is_err());
}

#[test]
fn history_page_is_bounded_and_does_not_duplicate_the_last_row() {
    let f = Fixture::new(true);
    for i in 1..=40 {
        if i == 40 {
            let exact = info(&f.access, &f.path, "").unwrap();
            assert_eq!(exact.history.len(), 40);
            assert!(!exact.history_more);
        }
        f.git(&["commit", "--allow-empty", "-m", &format!("row {i}")]);
    }
    assert!(info(&f.access, &f.path, "").unwrap().history_more);
    let head = f.git(&["rev-parse", "HEAD"]);
    let mut q = Query {
        branches: None,
        head: head.clone(),
        tip: head,
        source: String::new(),
        side: Side::All,
        file: None,
        mode: Mode::All,
        period: None,
        skip: 0,
    };
    let first = page(&f.access, &f.path, &q).unwrap();
    assert!(first.more);
    assert_eq!(first.commits.len(), 40);
    assert_eq!(first.commits[39].subject, "row 1");
    q.skip = 40;
    let last = page(&f.access, &f.path, &q).unwrap();
    assert!(!last.more);
    assert_eq!(last.commits.len(), 1);
    assert_eq!(last.commits[0].subject, "baseline");
    q.skip = 41;
    assert!(page(&f.access, &f.path, &q).is_err());
    // Large branch sets use stdin, still respecting path filters and pages.
    for i in 1..=36 {
        f.git(&["branch", &format!("feature/page-{i}"), &format!("HEAD~{i}")]);
    }
    q.branches = Some(info(&f.access, &f.path, "").unwrap().ref_version);
    q.skip = 40;
    let last = page(&f.access, &f.path, &q).unwrap();
    assert_eq!(last.commits.len(), 1);
    assert_eq!(last.commits[0].subject, "baseline");
    q.file = Some("a".into());
    q.skip = 0;
    let file = page(&f.access, &f.path, &q).unwrap();
    assert_eq!(file.commits.len(), 1);
    assert_eq!(file.commits[0].subject, "baseline");
}

/// Repeatable, opt-in benchmark. The generated history and all refs belong to
/// the temporary fixture. No network access, global settings or external data.
#[test]
#[ignore = "timing run on a local temporary repository"]
fn history_performance() {
    use std::{io::Write, process::Stdio, time::Instant};
    let f = Fixture::new(true);
    let head = f.git(&["rev-parse", "HEAD"]);
    let source = "refs/heads/history-load";
    let mut child = repo::command(f.dir())
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    for n in 1..=1000 {
        let subject = format!("item {n}");
        let text = format!("line {n}\n");
        writeln!(input,"commit {source}\nmark :{n}\ncommitter Fixture <fixture@example.invalid> {} +0000\ndata {}\n{subject}",1700000000+n,subject.len()).unwrap();
        if n == 1 {
            writeln!(input, "from {head}").unwrap()
        }
        writeln!(input, "M 100644 inline a\ndata {}\n{text}\n", text.len()).unwrap();
    }
    for n in 1..=1000 {
        writeln!(input, "reset refs/heads/feature/item-{n}\nfrom :{n}\n").unwrap()
    }
    drop(input);
    assert!(child.wait().unwrap().success());
    let tip = f.git(&["rev-parse", source]);
    let mut query = Query {
        branches: None,
        head: head.clone(),
        tip: tip.clone(),
        source: source.into(),
        side: Side::Incoming,
        file: None,
        mode: Mode::All,
        period: None,
        skip: 0,
    };
    fn measure(label: &str, mut action: impl FnMut()) {
        action();
        let mut times = Vec::new();
        for _ in 0..30 {
            let start = Instant::now();
            action();
            times.push(start.elapsed().as_micros());
        }
        times.sort_unstable();
        println!(
            "PERF {label} n=30 us p50={} p95={} max={}",
            times[14], times[28], times[29]
        );
    }
    measure("info", || {
        let data = info(&f.access, &f.path, source).unwrap();
        assert_eq!(data.history.len(), 40);
        assert_eq!(data.ref_tips.len(), 1002)
    });
    measure("first-page", || {
        assert_eq!(page(&f.access, &f.path, &query).unwrap().commits.len(), 40)
    });
    let mut all = Query {
        branches: Some(info(&f.access, &f.path, "").unwrap().ref_version),
        head: head.clone(),
        tip: head.clone(),
        source: String::new(),
        side: Side::All,
        mode: Mode::All,
        file: None,
        period: None,
        skip: 0,
    };
    measure("all-branches", || {
        assert_eq!(page(&f.access, &f.path, &all).unwrap().commits.len(), 40)
    });
    all.mode = Mode::Merges;
    measure("all-branches-merges", || {
        assert!(page(&f.access, &f.path, &all).unwrap().commits.is_empty())
    });
    query.file = Some("a".into());
    query.skip = 960;
    measure("last-file-page", || {
        let data = page(&f.access, &f.path, &query).unwrap();
        assert_eq!(data.commits.len(), 40);
        assert!(!data.more)
    });
    query.file = Some("absent".into());
    query.skip = 0;
    measure("absent", || {
        assert!(page(&f.access, &f.path, &query).unwrap().commits.is_empty())
    });
    measure("compare", || {
        let data = journal::compare(&f.access, &f.path, &head, source, &tip).unwrap();
        assert_eq!((data.incoming, data.outgoing), (1000, 0))
    });
    measure("summary", || {
        assert_eq!(summary(&f.access, &f.path, &tip).unwrap().files.len(), 1)
    });
    measure("file", || {
        assert_eq!(
            diff(&f.access, &f.path, &tip, "a").unwrap().after,
            "line 1000\n"
        )
    });
    measure("snapshots", || {
        assert_eq!(
            journal::files_between(&f.access, &f.path, &head, &tip)
                .unwrap()
                .len(),
            1
        )
    });
    query.file = None;
    query.mode = Mode::FirstParent;
    measure("mainline", || {
        assert_eq!(page(&f.access, &f.path, &query).unwrap().commits.len(), 40)
    });
    query.period = Some(journal::Period {
        start: 1700000101,
        end: 1700000120,
    });
    measure("commit-period", || {
        assert_eq!(page(&f.access, &f.path, &query).unwrap().commits.len(), 20)
    });
    query.period = None;
    measure("context", || {
        assert_eq!(
            journal::context(&f.access, &f.path, &head)
                .unwrap()
                .branches
                .len(),
            1002
        )
    });
    f.git(&["merge", "--no-ff", "-m", "Merge", source]);
    let merged = f.git(&["rev-parse", "HEAD"]);
    query.head = merged.clone();
    query.tip = merged.clone();
    query.source.clear();
    query.mode = Mode::Merges;
    query.side = Side::All;
    measure("merged-filter", || {
        assert_eq!(page(&f.access, &f.path, &query).unwrap().commits.len(), 1)
    });
    measure("coverage", || {
        assert_eq!(
            journal::coverage(&f.access, &f.path, &merged)
                .unwrap()
                .branches
                .len(),
            1002
        )
    });
    measure("merge-source", || {
        let side = journal::introduced(&f.access, &f.path, &merged, &tip, 960).unwrap();
        assert_eq!(side.total, 1000);
        assert_eq!(side.page.commits.len(), 40)
    });
    let early = f.git(&["rev-parse", "feature/item-1"]);
    measure("trace", || {
        assert!(matches!(
            journal::trace(&f.access, &f.path, &early, "refs/heads/topic", &merged),
            Ok(journal::Integration::Merge { .. })
        ))
    });
}

#[test]
fn history_create_pins_the_start_and_requires_a_clean_checkout() {
    let f = Fixture::new(true);
    let base = f.git(&["rev-parse", "HEAD"]);
    f.git(&["branch", "start"]);
    f.save("a", "current\n");
    f.git(&["commit", "-am", "advance"]);
    let action = |source: &str| Action::Create {
        name: "my-copy".into(),
        source: Some(source.to_owned()),
    };
    let q = f.request(action("refs/heads/start"));
    let p = f.preview(&q);
    assert_eq!(p.files, vec!["a"]);
    assert_eq!(f.git(&["branch", "--show-current"]), "topic");
    f.git(&["branch", "-f", "start", "HEAD"]);
    assert!(execute(&f.access, &q, &p.token, "").is_err());
    assert!(preview(&f.access, &f.request(action("HEAD~1"))).is_err());
    let blob = f.git(&["rev-parse", "HEAD:a"]);
    assert!(preview(&f.access, &f.request(action(&blob))).is_err());
    f.save("scratch", "keep");
    assert!(preview(&f.access, &f.request(action(&base))).is_err());
    fs::remove_file(f.dir().join("scratch")).unwrap();
    f.run(action(&base));
    assert_eq!(f.git(&["rev-parse", "HEAD"]), base);
    assert_eq!(f.git(&["branch", "--show-current"]), "my-copy");
    assert_eq!(fs::read_to_string(f.dir().join("a")).unwrap(), "base\n");
    assert_eq!(
        f.git(&["for-each-ref", "--format=%(upstream)", "refs/heads/my-copy"]),
        ""
    );
}

#[test]
fn history_commit_inspection_uses_the_exact_selection() {
    for staged in [false, true] {
        let (f, q) = split_fixture(staged);
        let index = fs::read(f.dir().join(".git/index")).unwrap();
        let data = candidate_diff(&f.access, &q).unwrap();
        assert_eq!(data.before, "line one\r\nkeep\r\nline last");
        assert_eq!(data.after, "chosen\r\nkeep\r\nline last");
        assert_eq!(index, fs::read(f.dir().join(".git/index")).unwrap());
        f.save("a", "changed again");
        assert!(candidate_diff(&f.access, &q).is_err());
    }
}

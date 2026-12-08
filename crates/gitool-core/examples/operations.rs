//! Previews and runs every operation on the sample from `bench/make-operations-sample.mjs`,
//! offline and without a window, to see the sample, the fake gh and the operations agree
//! before a self-test does:
//!
//!   node bench/make-operations-sample.mjs <dir>
//!   cargo run -p gitool-core --example operations -- <dir>
//!
//! It changes the sample (it pushes, pulls, merges): make it again before the self-test.
//! Prints what each preview and run said, with the sample's folder written as `<sample>`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use gitool_core::github::{self, PullRequest};
use gitool_core::guard;
use gitool_core::operations::{self, Cancel, Context, Limits, Operation, Outcome};

fn show(text: &str, root: &str) -> String {
    text.replace(root, "<sample>")
}

fn preview_and_run(
    context: &Context,
    repo: &Path,
    operation: &Operation,
    pulls: Option<&[PullRequest]>,
    run: bool,
    root: &str,
) -> Option<Outcome> {
    let preview = match operations::preview(context, repo, operation, pulls) {
        Ok(preview) => preview,
        Err(error) => {
            println!(
                "  {operation:?}: no preview: {}",
                show(&error.to_string(), root)
            );
            return None;
        }
    };
    println!("  {}", show(&preview.title, root));
    for line in &preview.summary {
        println!("    | {}", show(line, root));
    }
    for step in &preview.steps {
        println!("    $ {}", show(&step.display, root));
    }
    for blocker in &preview.blockers {
        println!("    unavailable: {}", show(blocker, root));
    }
    for warning in &preview.warnings {
        println!("    warning: {}", show(warning, root));
    }
    if !preview.conflicts.is_empty() {
        println!("    conflicts: {:?}", preview.conflicts);
    }
    if !run || !preview.available() {
        return None;
    }
    let cancel = Cancel::new();
    let result = operations::run(
        context,
        repo,
        operation,
        &preview.expected,
        pulls,
        &cancel,
        &mut |_| {},
    );
    println!(
        "    -> {:?}: {}",
        result.outcome,
        show(&result.message, root)
    );
    if let Some(sign_in) = &result.sign_in {
        println!("       sign in: {}", show(&sign_in.display, root));
    }
    Some(result.outcome)
}

fn main() {
    let root = PathBuf::from(
        std::env::args()
            .nth(1)
            .expect("usage: operations <sample-dir>"),
    )
    .canonicalize()
    .expect("the sample folder");
    guard::enable();
    let shown_root = root.display().to_string();
    let app = root.join("app");
    let hub = root.join("hub");
    let context = Context {
        environment: None,
        gh: Some(root.join("gh/gh")),
        limits: Limits {
            network: Duration::from_secs(5),
            local: Duration::from_secs(30),
        },
    };
    let branch = |name: &str| name.to_owned();

    println!("app, previews only:");
    for name in [
        "feat/conflict",
        "feat/diverged",
        "feat/merged",
        "fresh",
        "main",
    ] {
        for operation in [
            Operation::Pull {
                branch: branch(name),
                keep_changes: false,
            },
            Operation::Push {
                branch: branch(name),
            },
            Operation::Merge {
                branch: branch(name),
            },
        ] {
            preview_and_run(&context, &app, &operation, None, false, &shown_root);
        }
    }
    println!("app, runs:");
    for operation in [
        Operation::Fetch,
        Operation::Pull {
            branch: branch("main"),
            keep_changes: false,
        },
        Operation::Pull {
            branch: branch("feat/behind"),
            keep_changes: false,
        },
        Operation::Push {
            branch: branch("feat/clean"),
        },
        Operation::Push {
            branch: branch("feat/new"),
        },
        Operation::Merge {
            branch: branch("feat/clean"),
        },
        Operation::Merge {
            branch: branch("feat/conflict"),
        },
        Operation::Push {
            branch: branch("feat/creds"),
        },
        Operation::Push {
            branch: branch("feat/slow"),
        },
    ] {
        preview_and_run(&context, &app, &operation, None, true, &shown_root);
    }

    println!("hub:");
    let read = github::read_pull_requests(&context, &hub);
    println!(
        "  pull requests of {:?}: {} ({:?})",
        read.github,
        read.pulls.len(),
        read.problem
    );
    let overview = gitool_core::repository::overview_with(
        gitool_core::repository::Repository {
            id: 0,
            name: "hub".into(),
            path: hub.display().to_string(),
            added_at: 0,
            position: 0,
            missing: false,
            archived_at: None,
        },
        Some(&read.pulls),
    )
    .expect("hub's overview");
    for found in &overview.branches {
        println!(
            "  {}: merged {:?}, pull request {:?}",
            found.name,
            found
                .against_base
                .map(|against| (against.merged, against.merged_by)),
            found
                .pull_request
                .as_ref()
                .map(|pull| (pull.number, pull.state))
        );
    }
    for operation in [
        Operation::OpenPullRequest {
            branch: branch("feat/open-pr"),
            form: None,
        },
        Operation::OpenPullRequest {
            branch: branch("feat/ready"),
            form: None,
        },
        Operation::Fetch,
    ] {
        preview_and_run(
            &context,
            &hub,
            &operation,
            Some(&read.pulls),
            true,
            &shown_root,
        );
    }
    let calls = std::fs::read_to_string(root.join("gh/calls")).unwrap_or_default();
    println!("  gh was called {} times", calls.lines().count());
}

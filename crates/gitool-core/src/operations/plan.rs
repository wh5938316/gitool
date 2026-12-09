//! From what was read to what will be done: one pure function, so that the commands a preview
//! shows are the commands a run executes, for the same snapshot.

use std::path::Path;

use super::keep;
use super::{
    BranchState, CheckoutState, FolderState, IndexAction, MergePrediction, Operation, Preview,
    Program, PullRequestForm, PushState, Snapshot, Step, UpstreamState,
};
use crate::github;
use crate::staging::{self, FilePick};

/// What `operation` would do given `snapshot`.
#[must_use]
pub fn plan(operation: &Operation, snapshot: Snapshot) -> Preview {
    let mut preview = Preview {
        operation: operation.clone(),
        title: String::new(),
        summary: Vec::new(),
        steps: Vec::new(),
        blockers: Vec::new(),
        warnings: Vec::new(),
        conflicts: Vec::new(),
        cancellable: false,
        form: None,
        keep_changes: None,
        expected: Snapshot::empty(String::new()),
    };
    match operation {
        Operation::Fetch => fetch(&snapshot, &mut preview),
        Operation::Pull { keep_changes, .. } => pull(&snapshot, *keep_changes, &mut preview),
        Operation::Push { .. } => push(&snapshot, &mut preview),
        Operation::Merge { .. } => merge(&snapshot, &mut preview),
        Operation::OpenPullRequest { form, .. } => {
            pull_request(&snapshot, form.as_ref(), &mut preview);
        }
        Operation::Stage { files } => index_operation(&snapshot, files, true, &mut preview),
        Operation::Unstage { files } => index_operation(&snapshot, files, false, &mut preview),
        Operation::Commit { message } => commit(&snapshot, message.as_deref(), &mut preview),
    }
    preview.cancellable = preview.steps.iter().any(|step| step.network);
    // Uncommitted changes that stop the pull: the pull that keeps them, on the same snapshot.
    if let Operation::Pull {
        branch,
        keep_changes: false,
    } = operation
        && snapshot
            .fast_forward
            .as_ref()
            .is_some_and(super::FastForwardState::stops_pull)
    {
        let keeping = Operation::Pull {
            branch: branch.clone(),
            keep_changes: true,
        };
        preview.keep_changes = Some(Box::new(plan(&keeping, snapshot.clone())));
    }
    preview.expected = snapshot;
    preview
}

/// The last part of a path, as the page shows a folder.
pub(super) fn folder_name(path: &str) -> String {
    Path::new(path).file_name().map_or_else(
        || path.to_owned(),
        |name| name.to_string_lossy().into_owned(),
    )
}

pub(super) fn plural(count: u32, one: &str) -> String {
    if count == 1 {
        format!("1 {one}")
    } else {
        format!("{count} {one}s")
    }
}

fn lowercase_first(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_lowercase().chain(chars).collect()
    })
}

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|arg| (*arg).to_owned()).collect()
}

fn short_ref(reference: &str) -> &str {
    reference
        .strip_prefix("refs/heads/")
        .or_else(|| reference.strip_prefix("refs/remotes/"))
        .unwrap_or(reference)
}

/// `git fetch` for every remote. Prune removes remote-tracking branches deleted on the
/// remote (so a branch merged and deleted on GitHub shows its upstream as gone); tags are
/// never pruned, submodules never fetched, whatever the configuration says.
fn fetch(snapshot: &Snapshot, preview: &mut Preview) {
    let repository = &snapshot.repository;
    preview.title = format!("Fetch {}", folder_name(repository));
    let names: Vec<&str> = snapshot
        .remotes
        .iter()
        .map(|remote| remote.name.as_str())
        .collect();
    if names.is_empty() {
        preview
            .blockers
            .push("the repository has no remote to fetch from".to_owned());
        return;
    }
    preview.summary.push(format!(
        "Download what is new on {} and update the remote-tracking branches. No local branch or folder changes.",
        names.join(", ")
    ));
    preview.steps.push(Step::new(
        Program::Git,
        repository,
        args(&[
            "fetch",
            "--all",
            "--prune",
            "--no-prune-tags",
            "--no-recurse-submodules",
            "--progress",
        ]),
        true,
    ));
}

/// A folder the branch is checked out in, if it stands in the way of changing it there.
fn folder_blocker(name: &str, folder: &FolderState) -> Option<String> {
    let shown = folder_name(&folder.path);
    if !folder.present {
        return Some(format!(
            "{name} is checked out in {shown}, which is not there any more"
        ));
    }
    folder
        .in_progress
        .as_ref()
        .map(|what| format!("{what} is under way in {shown}; finish or abort it first"))
}

/// The fast-forward step for `branch` up to `target` (a full ref): in its folder when it is
/// checked out, on the ref alone when it is not (`git fetch .` refuses anything but a
/// fast-forward, and a branch checked out anywhere).
pub(super) fn fast_forward_step(snapshot: &Snapshot, branch: &BranchState, target: &str) -> Step {
    match &branch.folder {
        Some(folder) => Step::new(
            Program::Git,
            &folder.path,
            vec![
                "-c".to_owned(),
                no_merge_options(&branch.name),
                "merge".to_owned(),
                "--ff-only".to_owned(),
                "--no-squash".to_owned(),
                "--no-autostash".to_owned(),
                "--no-overwrite-ignore".to_owned(),
                target.to_owned(),
            ],
            false,
        ),
        None => Step::new(
            Program::Git,
            &snapshot.repository,
            vec![
                "fetch".to_owned(),
                "--no-prune".to_owned(),
                "--no-prune-tags".to_owned(),
                // A move inside the repository, not a fetch: FETCH_HEAD says when the
                // remotes were last fetched (`last_fetched`), and stays as it was.
                "--no-write-fetch-head".to_owned(),
                ".".to_owned(),
                format!("{target}:refs/heads/{}", branch.name),
            ],
            false,
        ),
    }
}

/// A pull; `keep` for the one that keeps the uncommitted changes a fast-forward would
/// overwrite (see `keep`).
fn pull(snapshot: &Snapshot, keep: bool, preview: &mut Preview) {
    let Some(branch) = &snapshot.branch else {
        return;
    };
    let name = &branch.name;
    let place = branch.folder.as_ref().map_or_else(
        || "not checked out".to_owned(),
        |folder| format!("in {}", folder_name(&folder.path)),
    );
    preview.title = if keep {
        format!("Pull {name} keeping uncommitted changes, {place}")
    } else {
        format!("Pull {name}, {place}")
    };
    let Some(upstream) = &branch.upstream else {
        preview.blockers.push(format!(
            "{name} has no upstream, so there is nothing to pull from; push it first to give it one"
        ));
        return;
    };
    if upstream.tip.is_none() {
        preview.blockers.push(format!(
            "{name}'s upstream {} is gone (deleted on the remote)",
            upstream.name
        ));
        return;
    }
    // Uncommitted changes git certainly refuses to fast-forward over, as last fetched; when it
    // is not certain, git decides, as it always did.
    let in_the_way = snapshot
        .fast_forward
        .as_ref()
        .filter(|state| state.stops_pull());
    if let Some(folder) = &branch.folder {
        if let Some(blocker) = folder_blocker(name, folder) {
            preview.blockers.push(blocker);
        }
        match in_the_way {
            Some(state) if !keep => preview
                .blockers
                .push(keep::overwrite_blocker(state, &folder_name(&folder.path))),
            None if folder.tracked_changes && !keep => preview.warnings.push(format!(
                "{} has uncommitted changes; git stops without changing anything if the pull would overwrite them",
                folder_name(&folder.path)
            )),
            _ => {}
        }
    }
    if upstream.ahead > 0 && upstream.behind > 0 {
        preview.blockers.push(format!(
            "{name} and {} have diverged ({} and {} of their own); pull only fast-forwards, it never merges or rebases",
            upstream.name,
            plural(upstream.ahead, "commit"),
            plural(upstream.behind, "commit"),
        ));
    }
    if branch.folder.is_some() && name.contains('=') {
        preview.blockers.push(format!(
            "{name} has an = in its name, which gitool cannot pass to git safely for a fast-forward in its folder"
        ));
    }
    let local = upstream.remote == ".";
    if !local {
        preview.steps.push(Step::new(
            Program::Git,
            &snapshot.repository,
            vec![
                "fetch".to_owned(),
                "--no-prune".to_owned(),
                "--no-prune-tags".to_owned(),
                "--no-recurse-submodules".to_owned(),
                upstream.remote.clone(),
                upstream.merge_ref.clone(),
            ],
            true,
        ));
    }
    let source = if local {
        format!("the local branch {}", upstream.name)
    } else {
        format!("{} (fetched first)", upstream.name)
    };
    if keep {
        match (&branch.folder, &snapshot.fast_forward) {
            (Some(folder), Some(state)) => {
                preview
                    .steps
                    .push(keep::step(name, &folder.path, &state.target));
            }
            (Some(folder), None) => {
                preview
                    .steps
                    .push(keep::step(name, &folder.path, &upstream.tracking_ref))
            }
            (None, _) => {}
        }
        keep::plan_keeping(snapshot, branch, &source, preview);
        if !local && preview.blockers.is_empty() {
            preview.summary.push(format!(
                "If {} has moved on since the last fetch, the run stops after fetching and changes nothing {place}.",
                upstream.name
            ));
        }
        return;
    }
    preview
        .steps
        .push(fast_forward_step(snapshot, branch, &upstream.tracking_ref));
    preview.summary.push(format!(
        "Move {name} forward to {source}, {place}, only if that is a fast-forward."
    ));
    preview.summary.push(as_last_fetched(name, upstream));
}

fn as_last_fetched(name: &str, upstream: &UpstreamState) -> String {
    match (upstream.ahead, upstream.behind) {
        (0, 0) => format!(
            "As last fetched, {name} is even with {}; the fetch may bring more.",
            upstream.name
        ),
        (0, behind) => format!(
            "As last fetched, {name} is {} behind {}.",
            plural(behind, "commit"),
            upstream.name
        ),
        (ahead, 0) => format!(
            "As last fetched, {name} is {} ahead of {}: nothing to take unless the remote has more.",
            plural(ahead, "commit"),
            upstream.name
        ),
        (ahead, behind) => format!(
            "As last fetched, {name} is {} ahead of and {} behind {}.",
            plural(ahead, "commit"),
            plural(behind, "commit"),
            upstream.name
        ),
    }
}

/// The push step for `branch` to `target`: its full refspec on both sides, never forced, no
/// tags, no submodules, whatever `push.default`, `remote.*.push` or `push.followTags` say.
pub(super) fn push_step(
    snapshot: &Snapshot,
    branch: &BranchState,
    target: &PushState,
) -> Option<Step> {
    let remote = target.remote.as_ref()?;
    let mut list = vec![
        "push".to_owned(),
        "--porcelain".to_owned(),
        "--progress".to_owned(),
        "--no-follow-tags".to_owned(),
        "--recurse-submodules=no".to_owned(),
    ];
    if target.set_upstream {
        list.push("--set-upstream".to_owned());
    }
    list.push(remote.clone());
    list.push(format!("refs/heads/{}:{}", branch.name, target.remote_ref));
    Some(Step::new(Program::Git, &snapshot.repository, list, true))
}

/// Why a push of `branch` to `target` cannot go ahead, as far as the last fetch knows.
/// `required`: a push with nothing to send is itself a blocker (Push), not a skipped step
/// (opening a pull request).
fn push_blockers(branch: &BranchState, target: &PushState, required: bool) -> Vec<String> {
    let name = &branch.name;
    if let Some(problem) = &target.problem {
        return vec![problem.clone()];
    }
    let remote = target.remote.as_deref().unwrap_or_default();
    let shown = format!("{remote}/{}", short_ref(&target.remote_ref));
    let mut blockers = Vec::new();
    if let Some(upstream) = branch.upstream.as_ref().filter(|_| !target.set_upstream) {
        if upstream.tip.is_none() {
            return blockers;
        }
        match (upstream.ahead, upstream.behind) {
            (0, 0) if required => {
                blockers.push(format!("{name} is even with {shown}: nothing to push"));
            }
            (0, behind) if behind > 0 && required => blockers.push(format!(
                "{name} is {} behind {shown} and has nothing of its own to push; pull instead",
                plural(behind, "commit")
            )),
            (ahead, behind) if ahead > 0 && behind > 0 => blockers.push(format!(
                "{shown} has {} that {name} does not have, so the remote would refuse the push; gitool never forces a push",
                plural(behind, "commit")
            )),
            _ => {}
        }
        return blockers;
    }
    // A first push: the remote may have a branch of that name already, which must be part
    // of ours for the push to be a fast-forward.
    if target.remote_tip.is_some() && target.remote_ahead > 0 {
        blockers.push(format!(
            "{remote} already has a branch {} with {} that {name} does not have; the remote would refuse the push, and gitool never forces one",
            short_ref(&target.remote_ref),
            plural(target.remote_ahead, "commit")
        ));
    } else if required && target.remote_tip.as_ref() == Some(&branch.tip) {
        blockers.push(format!("{name} is even with {shown}: nothing to push"));
    }
    blockers
}

fn push(snapshot: &Snapshot, preview: &mut Preview) {
    let (Some(branch), Some(target)) = (&snapshot.branch, &snapshot.push) else {
        return;
    };
    let name = &branch.name;
    let remote = target.remote.as_deref().unwrap_or("?");
    let shown = format!("{remote}/{}", short_ref(&target.remote_ref));
    preview.title = format!("Push {name} to {shown}");
    preview.blockers = push_blockers(branch, target, true);
    if target.problem.is_some() {
        return;
    }
    if let Some(step) = push_step(snapshot, branch, target) {
        preview.steps.push(step);
    }
    if target.set_upstream {
        preview
            .summary
            .extend(first_push_words(name, target, remote, &shown));
    } else {
        preview.summary.push(format!(
            "Send {} of {name} to {shown}. If the remote has moved on since the last fetch, it refuses and nothing changes.",
            plural(target.unpushed, "commit")
        ));
    }
    if branch
        .upstream
        .as_ref()
        .is_some_and(|upstream| upstream.tip.is_none())
        && !target.set_upstream
    {
        preview.warnings.push(format!(
            "{shown} was deleted on the remote (merged and cleaned up, perhaps); pushing creates it again"
        ));
    }
}

/// What a first push does, in plain words: where the branch goes and what it follows
/// before and after.
fn first_push_words(name: &str, target: &PushState, remote: &str, shown: &str) -> Vec<String> {
    let commits = plural(target.unpushed, "commit");
    let mut words = vec![if target.remote_tip.is_some() {
        format!(
            "Send {commits} of {name} to {shown}, which {remote} has already, and make it {name}'s upstream."
        )
    } else {
        format!(
            "Send {name} to {remote} as a new branch {} ({commits}), and make {shown} its upstream.",
            short_ref(&target.remote_ref)
        )
    }];
    if let Some(now) = &target.replaces_upstream {
        words.push(format!(
            "{name} follows {now} now; after this push it follows {shown}. Nothing is pushed to {now}."
        ));
    }
    words
}

fn merge(snapshot: &Snapshot, preview: &mut Preview) {
    let Some(branch) = &snapshot.branch else {
        return;
    };
    let name = &branch.name;
    let Some(base) = &snapshot.base else {
        preview.title = format!("Merge {name}");
        preview.blockers.push(
            "there is no branch to merge into: the repository has no commits, or no main, master or default branch".to_owned(),
        );
        return;
    };
    let into = &base.branch_name;
    let Some(receiving) = &snapshot.receiving else {
        preview.title = format!("Merge {name} into {into}");
        preview.blockers.push(format!(
            "there is no local branch {into} to merge into (branches are compared with {}); create it, for instance by checking it out, first",
            base.name
        ));
        return;
    };
    if receiving.name == *name {
        preview.title = format!("Merge {name}");
        preview
            .blockers
            .push(format!("{name} is the branch the others are merged into"));
        return;
    }
    let Some(folder) = &receiving.folder else {
        preview.title = format!("Merge {name} into {into}");
        preview.blockers.push(format!(
            "{into} is not checked out in any folder; a merge happens in the folder where {into} is checked out"
        ));
        return;
    };
    let shown_folder = folder_name(&folder.path);
    preview.title = format!("Merge {name} into {into}, in {shown_folder}");
    if let Some(blocker) = folder_blocker(into, folder) {
        preview.blockers.push(blocker);
    }
    if folder.present && folder.tracked_changes {
        preview.blockers.push(format!(
            "{shown_folder} has uncommitted changes; commit or stash them first, so that a failed merge can put the folder back exactly as it was"
        ));
    }
    let Some(state) = &snapshot.merge else {
        return;
    };
    match &state.prediction {
        MergePrediction::NotNeeded => preview.blockers.push(format!(
            "{into} already has every commit of {name}: nothing to merge"
        )),
        MergePrediction::Conflicts { files } => {
            preview.blockers.push(format!(
                "merging would conflict in {}; resolve that in a terminal or bring {into} into {name} first",
                plural(u32::try_from(files.len()).unwrap_or(u32::MAX), "file")
            ));
            preview.conflicts.clone_from(files);
        }
        MergePrediction::Unknown { reason } => preview.blockers.push(format!(
            "whether the merge would conflict cannot be told: {reason}"
        )),
        MergePrediction::Clean => {}
    }
    if into.contains('=') {
        preview.blockers.push(format!(
            "{into} has an = in its name, which gitool cannot pass to git safely for a merge"
        ));
    }
    let clean = state.prediction == MergePrediction::Clean;
    if clean {
        preview.summary.push(format!(
            "Merge {} of {name} into {into} with a merge commit, in {shown_folder}. No conflicts are expected.",
            plural(state.ahead, "commit")
        ));
    }
    if let Some(upstream) = &receiving.upstream
        && upstream.tip.is_some()
        && upstream.behind > 0
    {
        preview.warnings.push(format!(
            "{into} is {} behind {} as last fetched; pull {into} first to merge into the latest",
            plural(upstream.behind, "commit"),
            upstream.name
        ));
    }
    // Only for a branch that was pushed: one made from origin/main follows origin/main until
    // its first push, and its distance from that is no news about pushing.
    if let Some(upstream) = &branch.upstream
        && upstream.tip.is_some()
        && crate::branch::follows_own_name(name, &upstream.remote, &upstream.merge_ref)
    {
        if upstream.ahead > 0 {
            preview.warnings.push(format!(
                "{name} has {} not pushed to {}; the merge includes them",
                plural(upstream.ahead, "commit"),
                upstream.name
            ));
        }
        if upstream.behind > 0 {
            preview.warnings.push(format!(
                "{} has {} that {name} does not; they are not part of the merge",
                upstream.name,
                plural(upstream.behind, "commit")
            ));
        }
    }
    if let Some(branch_folder) = &branch.folder
        && branch_folder.present
        && branch_folder.tracked_changes
    {
        preview.warnings.push(format!(
            "{name} has uncommitted changes in {}; they are not part of the merge",
            folder_name(&branch_folder.path)
        ));
    }
    // Not offered at all when it would conflict or nobody can tell.
    if clean {
        preview.steps.push(merge_step(&folder.path, name, into));
    }
}

/// `-c branch.<name>.mergeOptions=`: empties the options that configuration adds to every
/// merge into `name`. Most can be overridden on the command line, but not `-s`: a configured
/// `-s ours` would be tried before any strategy given there, and a merge would keep none of
/// the branch's changes.
pub(super) fn no_merge_options(name: &str) -> String {
    format!("branch.{name}.mergeOptions=")
}

/// `git merge` pinned so that no configuration changes what it does: always a merge commit
/// (never a fast-forward, never a squash, always committed), no editor, no autostash, ignored
/// files never overwritten, git's default strategy with no strategy options (as the
/// prediction used) and none added for the receiving branch, and the branch named by its
/// full ref (a tag of the same name cannot be merged instead).
pub(super) fn merge_step(folder: &str, name: &str, into: &str) -> Step {
    Step::new(
        Program::Git,
        folder,
        vec![
            "-c".to_owned(),
            no_merge_options(into),
            "merge".to_owned(),
            "--no-ff".to_owned(),
            "--commit".to_owned(),
            "--no-squash".to_owned(),
            "--no-edit".to_owned(),
            "--no-autostash".to_owned(),
            "--no-overwrite-ignore".to_owned(),
            "--strategy=ort".to_owned(),
            "--no-strategy-option".to_owned(),
            "-m".to_owned(),
            format!("Merge branch '{name}' into {into}"),
            format!("refs/heads/{name}"),
        ],
        false,
    )
}

fn pull_request(snapshot: &Snapshot, form: Option<&PullRequestForm>, preview: &mut Preview) {
    let (Some(branch), Some(target)) = (&snapshot.branch, &snapshot.push) else {
        return;
    };
    let name = &branch.name;
    preview.title = format!("Open a pull request for {name}");
    let defaults = PullRequestForm {
        base: snapshot
            .base
            .as_ref()
            .map_or_else(|| "main".to_owned(), |base| base.branch_name.clone()),
        title: if branch.subject.trim().is_empty() {
            name.clone()
        } else {
            branch.subject.clone()
        },
        body: String::new(),
        draft: false,
    };
    let form = form.cloned().unwrap_or(defaults);
    if let Some(open) = &snapshot.open_pull_request {
        preview.blockers.push(format!(
            "{name} already has an open pull request, #{}; open it on GitHub instead",
            open.number
        ));
    }
    if let Some(problem) = &target.problem {
        preview.blockers.push(problem.clone());
        preview.form = Some(form);
        return;
    }
    let remote = target.remote.clone().unwrap_or_default();
    let head = short_ref(&target.remote_ref).to_owned();
    let Some(github) = snapshot
        .remotes
        .iter()
        .find(|candidate| candidate.name == remote)
        // The fetch URL names the repository; a push URL of its own is only where the
        // branch is sent.
        .and_then(|found| {
            found
                .fetch_url
                .as_deref()
                .and_then(github::repository_of)
                .or_else(|| found.push_url.as_deref().and_then(github::repository_of))
        })
    else {
        preview
            .blockers
            .push(format!("{remote} is not a repository on github.com"));
        preview.form = Some(form);
        return;
    };
    let base = form.base.trim();
    if base.is_empty() || base.starts_with('-') || base.chars().any(char::is_whitespace) {
        preview.blockers.push(format!(
            "{base:?} is not a branch a pull request can go into"
        ));
    } else if base == head {
        preview.blockers.push(format!(
            "a pull request from {head} into {base} would compare the branch with itself"
        ));
    }
    if form.title.trim().is_empty() {
        preview
            .blockers
            .push("the pull request needs a title".to_owned());
    }
    preview
        .blockers
        .extend(push_blockers(branch, target, false));
    let pushes = target.set_upstream
        || branch
            .upstream
            .as_ref()
            .is_none_or(|upstream| upstream.tip.is_none() || upstream.ahead > 0);
    if pushes {
        if let Some(step) = push_step(snapshot, branch, target) {
            preview.steps.push(step);
        }
        if target.set_upstream {
            let mut words = first_push_words(name, target, &remote, &format!("{remote}/{head}"));
            words[0] = format!("First, {}", lowercase_first(&words[0]));
            preview.summary.extend(words);
        } else {
            preview.summary.push(format!(
                "Push {name} to {remote}/{head} first ({}).",
                plural(target.unpushed, "commit")
            ));
        }
    } else if branch
        .upstream
        .as_ref()
        .is_some_and(|upstream| upstream.behind > 0)
    {
        preview.warnings.push(format!(
            "{remote}/{head} has commits {name} does not; the pull request shows the remote's branch"
        ));
    }
    let mut list = vec![
        "pr".to_owned(),
        "create".to_owned(),
        format!("--repo={}", github.repo_argument()),
        format!("--base={base}"),
        format!("--head={head}"),
        format!("--title={}", form.title),
        "--body-file=-".to_owned(),
    ];
    if form.draft {
        list.push("--draft".to_owned());
    }
    let mut step = Step::new(Program::Gh, &snapshot.repository, list, true);
    step.input = Some("the description from the form".to_owned());
    preview.steps.push(step);
    preview.summary.push(format!(
        "Ask GitHub ({}/{}) for a {}pull request from {head} into {base}.",
        github.owner,
        github.name,
        if form.draft { "draft " } else { "" }
    ));
    preview.form = Some(form);
}

/// What stands in the way of changing the index or committing in a checkout, whatever is asked.
fn checkout_blockers(checkout: &CheckoutState, committing: bool) -> Vec<String> {
    let mut blockers = Vec::new();
    if checkout.folder.is_none() {
        blockers.push(staging::NO_WORK_TREE.to_owned());
        return blockers;
    }
    if let Some(what) = &checkout.in_progress
        && (committing || what != "a bisect")
    {
        blockers.push(format!(
            "{what} is under way in this folder; finish or abort it in a terminal first"
        ));
    }
    if checkout.conflict_count > 0 {
        let count = checkout.conflict_count as usize;
        blockers.push(format!(
            "{} {} unresolved conflicts; resolve them in a terminal or an editor first",
            staging::plural(count, "file"),
            if count == 1 { "has" } else { "have" }
        ));
    }
    if committing && checkout.branch.is_none() {
        blockers.push(
            "HEAD is detached (no branch is checked out), and a commit there would belong to no branch; check out a branch first".to_owned(),
        );
    }
    blockers
}

/// How each step of a stage or unstage gets its standard input: the new versions (one on
/// stdin, or several as files in a temporary folder whose paths go on stdin), the entries for
/// `--index-info` (with the ids the step before printed), or the paths taken from the folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum IndexInput {
    Blobs,
    IndexInfo,
    FolderPaths,
}

/// The steps of a stage or unstage, for its snapshot: the new versions written as blobs
/// (`git hash-object -w`, no filters: they are put together from versions git already
/// filtered), every entry set or removed in one `git update-index --index-info`, and every file
/// taken whole from the folder in one `git update-index --add --remove --stdin` (what `git add`
/// does for those paths). Paths go on stdin, NUL-terminated, never as arguments: any bytes, no
/// pathspec magic.
pub(super) fn index_steps(snapshot: &Snapshot) -> Vec<(Step, IndexInput)> {
    let Some(folder) = snapshot
        .checkout
        .as_ref()
        .and_then(|checkout| checkout.folder.as_deref())
    else {
        return Vec::new();
    };
    let mut steps = Vec::new();
    let mut written = Vec::new();
    let mut entries = Vec::new();
    let mut from_folder = Vec::new();
    for change in &snapshot.index_changes {
        match &change.action {
            IndexAction::Nothing => {}
            IndexAction::FromFolder => from_folder.push(change.path.as_str()),
            IndexAction::Set { mode, blob } => {
                entries.push(format!("{mode} {blob} {}", change.path))
            }
            IndexAction::Write { mode, .. } => {
                written.push(change.path.as_str());
                entries.push(format!("{mode} (its new version) {}", change.path));
            }
            IndexAction::Remove => entries.push(format!("remove {}", change.path)),
        }
    }
    match written.as_slice() {
        [] => {}
        [one] => {
            let mut step = Step::new(
                Program::Git,
                folder,
                args(&["hash-object", "-w", "-t", "blob", "--no-filters", "--stdin"]),
                false,
            );
            step.input = Some(format!("the new staged version of {one}"));
            steps.push((step, IndexInput::Blobs));
        }
        several => {
            let mut step = Step::new(
                Program::Git,
                folder,
                args(&[
                    "hash-object",
                    "-w",
                    "-t",
                    "blob",
                    "--no-filters",
                    "--stdin-paths",
                ]),
                false,
            );
            step.input = Some(format!(
                "the new staged versions of {}, from files in the temporary folder",
                several.join(", ")
            ));
            steps.push((step, IndexInput::Blobs));
        }
    }
    if !entries.is_empty() {
        let mut step = Step::new(
            Program::Git,
            folder,
            args(&["update-index", "--add", "-z", "--index-info"]),
            false,
        );
        step.input = Some(entries.join("; "));
        steps.push((step, IndexInput::IndexInfo));
    }
    if !from_folder.is_empty() {
        let mut step = Step::new(
            Program::Git,
            folder,
            args(&["update-index", "--add", "--remove", "-z", "--stdin"]),
            false,
        );
        step.input = Some(from_folder.join(", "));
        steps.push((step, IndexInput::FolderPaths));
    }
    steps
}

fn index_operation(snapshot: &Snapshot, files: &[FilePick], stage: bool, preview: &mut Preview) {
    let verb = if stage { "Stage" } else { "Unstage" };
    let Some(checkout) = &snapshot.checkout else {
        return;
    };
    preview.title = match files {
        [one] => format!("{verb} {}", folder_name(&one.path)),
        _ => format!(
            "{verb} {}",
            plural(u32::try_from(files.len()).unwrap_or(u32::MAX), "file")
        ),
    };
    if let Some(folder) = &checkout.folder {
        preview
            .title
            .push_str(&format!(", in {}", folder_name(folder)));
    }
    preview.blockers = checkout_blockers(checkout, false);
    if checkout.folder.is_none() {
        return;
    }
    if files.is_empty() {
        preview
            .blockers
            .push(format!("nothing to {}", verb.to_lowercase()));
    }
    for (pick, change) in files.iter().zip(&snapshot.index_changes) {
        // A file that changed since the page read it is the reason, whatever else follows
        // from that.
        if change.fingerprint != pick.fingerprint {
            preview.blockers.push(format!(
                "{} changed since it was read; read it again",
                change.path
            ));
        } else if let Some(problem) = &change.problem {
            preview.blockers.push(problem.clone());
        }
        preview.summary.push(format!("{}.", change.summary));
    }
    preview.steps = index_steps(snapshot)
        .into_iter()
        .map(|(step, _)| step)
        .collect();
}

/// `git commit` pinned so that no configuration changes what it records: only what is staged
/// (never `-a`), the message from stdin (never an editor) cleaned up the way git cleans a
/// message it did not open an editor for (`whitespace`: comment lines stay, whatever
/// `commit.cleanup` says) and recorded as UTF-8 whatever `i18n.commitEncoding` says, no
/// template, and no listing of untracked files, which only costs time. Hooks run; identity and
/// signing are the repository's.
pub(super) fn commit_step(folder: &str) -> Step {
    let mut step = Step::new(
        Program::Git,
        folder,
        args(&[
            "-c",
            "i18n.commitEncoding=UTF-8",
            "commit",
            "--cleanup=whitespace",
            "--untracked-files=no",
            "--file=-",
        ]),
        false,
    );
    step.input = Some("the commit message".to_owned());
    step
}

fn commit(snapshot: &Snapshot, message: Option<&str>, preview: &mut Preview) {
    let Some(checkout) = &snapshot.checkout else {
        return;
    };
    let Some(folder) = &checkout.folder else {
        preview.title = "Commit".to_owned();
        preview.blockers = checkout_blockers(checkout, true);
        return;
    };
    let shown = folder_name(folder);
    preview.title = match &checkout.branch {
        Some(branch) => format!("Commit to {branch}, in {shown}"),
        None => format!("Commit, in {shown}"),
    };
    preview.blockers = checkout_blockers(checkout, true);
    let Some(state) = &snapshot.commit else {
        return;
    };
    if state.file_count == 0 {
        preview
            .blockers
            .push("nothing is staged; stage the changes to commit first".to_owned());
    }
    if let Some(problem) = &state.identity_problem {
        preview.blockers.push(format!(
            "git does not know whom to record as the author: {problem}"
        ));
    }
    if message.is_some_and(|message| message.trim().is_empty()) {
        preview
            .blockers
            .push("the commit needs a message".to_owned());
    }
    let first = if checkout.head.is_none() {
        ", the repository's first commit"
    } else {
        ""
    };
    if let Some(branch) = &checkout.branch {
        preview.summary.push(format!(
            "Commit {} (+{} \u{2212}{}) to {branch}{first}, in {shown}. Changes that are not staged stay as they are.",
            plural(state.file_count, "staged file"),
            state.added,
            state.removed,
        ));
    }
    if let Some(author) = &state.author {
        let mut who = format!("As {author}");
        if let Some(committer) = state
            .committer
            .as_ref()
            .filter(|committer| *committer != author)
        {
            who.push_str(&format!(", committed by {committer}"));
        }
        if let Some(signing) = &state.signing {
            who.push_str(&format!(", signed ({signing})"));
        }
        who.push('.');
        preview.summary.push(who);
    }
    preview.summary.push(if state.hooks.is_empty() {
        "No hooks run.".to_owned()
    } else {
        format!(
            "Runs the repository's hooks: {}. They may change files or what is staged; a hook that fails stops the commit.",
            state.hooks.join(", ")
        )
    });
    let hidden = state.files.iter().filter(|file| file.hidden).count();
    if hidden > 0 {
        preview.warnings.push(if hidden == 1 {
            "1 staged change is no longer in the files in the folder; the commit includes it as staged".to_owned()
        } else {
            format!(
                "{hidden} staged changes are no longer in the files in the folder; the commit includes them as staged"
            )
        });
    }
    preview.steps.push(commit_step(folder));
}

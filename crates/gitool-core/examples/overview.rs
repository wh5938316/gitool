//! Times the overview of a repository, the call the branch list makes on every focus:
//!
//!   cargo run --release -p gitool-core --example overview -- <path> [runs]
//!
//! Prints each step on its own (worktree list, base, branches, one status per
//! location) and then the whole call, which runs branches and statuses at once.

use std::path::Path;
use std::time::Instant;

use gitool_core::{branch, repository, status, store::Store, worktree};

fn ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

fn main() {
    let mut args = std::env::args().skip(1);
    let path = args.next().expect("usage: overview <repository> [runs]");
    let runs: usize = args
        .next()
        .map_or(10, |n| n.parse().expect("runs is a number"));
    let mut store = Store::open_in_memory().expect("an in-memory database");
    let repository = repository::add(&mut store, Path::new(&path))
        .expect("a git repository")
        .repository;
    let root = Path::new(&repository.path);

    let started = Instant::now();
    let locations = worktree::locations(root).expect("worktree list");
    let locations_ms = ms(started);
    let started = Instant::now();
    let base = branch::base_branch(root, locations[0].branch.as_deref()).expect("base");
    let base_ms = ms(started);
    let started = Instant::now();
    let branches = branch::branches(root, base.as_ref(), &locations).expect("branches");
    let branches_ms = ms(started);
    println!(
        "{} branches, {} locations, base {:?}",
        branches.len(),
        locations.len(),
        base.as_ref().map(|base| &base.name)
    );
    let contained = branches
        .iter()
        .filter(|branch| {
            branch
                .against_base
                .is_some_and(|against| against.ahead == 0)
        })
        .count();
    let merged = branches
        .iter()
        .filter(|branch| branch.against_base.is_some_and(|against| against.merged))
        .count();
    println!(
        "{contained} contained in the base (ahead 0, the base's local copy included), {merged} of them read as merged"
    );
    println!(
        "worktree list {locations_ms:.1} ms, base {base_ms:.1} ms, branches (listing and merged) {branches_ms:.1} ms"
    );
    for location in locations
        .iter()
        .filter(|location| location.has_working_tree())
    {
        let started = Instant::now();
        let counts = status::location_status(Path::new(&location.path)).map(|s| s.counts());
        println!(
            "  status {:.1} ms {:?} {}",
            ms(started),
            counts.ok(),
            location.path
        );
    }

    let mut times: Vec<f64> = (0..runs)
        .map(|_| {
            let started = Instant::now();
            repository::overview(repository.clone()).expect("overview");
            ms(started)
        })
        .collect();
    times.sort_by(f64::total_cmp);
    println!(
        "overview x{runs}: min {:.1} ms, median {:.1} ms, max {:.1} ms",
        times[0],
        times[times.len() / 2],
        times[times.len() - 1]
    );
}

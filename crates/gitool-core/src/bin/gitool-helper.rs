//! The helper that serves a machine's repositories to gitool on another computer: see
//! `gitool_core::remote::helper`. Only the arguments are read here.

use std::io::Write as _;

use gitool_core::remote::helper::{self, exit};

fn main() {
    let code = match helper::parse(std::env::args_os().skip(1)) {
        Ok(command) => std::panic::catch_unwind(|| helper::run(command)).unwrap_or(exit::SOFTWARE),
        Err(usage) => {
            // Not `eprintln!`, which panics when stderr is gone.
            let _ = writeln!(std::io::stderr(), "{usage}");
            exit::USAGE
        }
    };
    std::process::exit(code);
}

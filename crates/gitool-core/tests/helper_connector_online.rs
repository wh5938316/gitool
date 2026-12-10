//! A helper in a folder is reached only in offline mode: outside it (a normal launch of the app)
//! the connector for self-tests cannot even be made. A process of its own, where nothing turns
//! the guard on: the crate's unit tests always run with it on. Nothing is started here.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use gitool_core::guard;
use gitool_core::remote::links::{HelperConnector, HelperPlace};

#[test]
fn outside_offline_mode_no_helper_in_a_folder_is_reached() {
    assert!(
        !guard::active(),
        "offline mode is on in this process (GITOOL_SELFTEST set?): nothing to check"
    );
    let made = HelperConnector::new(
        Path::new("/x/gitool-helper"),
        Path::new("/tmp/home"),
        Path::new("/tmp"),
        OsString::from("/usr/bin:/bin"),
        BTreeMap::from([(
            "alpha".to_owned(),
            HelperPlace::Data(PathBuf::from("/tmp/d")),
        )]),
    );
    assert!(made.is_err());
}

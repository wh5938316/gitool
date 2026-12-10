//! Where a resident helper keeps what others find it by, in its data folder: the folder `run`
//! (the user's only, like the data folder), the socket `run/helper.sock` (0600) and the file
//! `run/helper.pid`. Only the helper that holds the data folder's lock creates, replaces or
//! removes them; `connect` and `stop` only check and connect.

use std::io;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};

use super::helper::{LOCK_FILE, private_folder};
use super::log::LOG_FILE;

pub const RUN_DIR: &str = "run";
pub const SOCKET_FILE: &str = "helper.sock";
pub const PID_FILE: &str = "helper.pid";

/// The longest socket path this system takes, in bytes (`sun_path` less its closing NUL).
pub const SOCKET_PATH_MAX: usize = if cfg!(target_os = "linux") { 107 } else { 103 };

/// The paths of one data folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub data: PathBuf,
    pub run: PathBuf,
    pub socket: PathBuf,
    pub pid: PathBuf,
    pub lock: PathBuf,
    pub log: PathBuf,
}

impl Place {
    /// The paths in `data` (absolute, as the helper makes it).
    #[must_use]
    pub fn new(data: &Path) -> Self {
        let run = data.join(RUN_DIR);
        Self {
            data: data.to_path_buf(),
            socket: run.join(SOCKET_FILE),
            pid: run.join(PID_FILE),
            run,
            lock: data.join(LOCK_FILE),
            log: data.join(LOG_FILE),
        }
    }

    /// Refuses a socket path longer than this system takes.
    ///
    /// # Errors
    /// The words to say.
    pub fn socket_fits(&self) -> Result<(), String> {
        let length = self.socket.as_os_str().len();
        if length > SOCKET_PATH_MAX {
            return Err(format!(
                "the socket's path would be {length} bytes, more than the {SOCKET_PATH_MAX} this system takes; choose a shorter --data-dir"
            ));
        }
        Ok(())
    }

    /// For `connect` and `stop`: `run`, when it is there, must be the user's only.
    ///
    /// # Errors
    /// The words to say.
    pub fn check_run(&self) -> Result<(), String> {
        match std::fs::symlink_metadata(&self.run) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            _ => private_folder(&self.run),
        }
    }

    /// For the helper holding the lock: creates `run` (0700) when missing; refuses one that is
    /// not the user's only.
    ///
    /// # Errors
    /// The words to say.
    pub fn prepare_run(&self) -> Result<(), String> {
        match std::fs::DirBuilder::new().mode(0o700).create(&self.run) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(format!("cannot create the folder for the socket: {error}")),
        }
        private_folder(&self.run)
    }

    /// For the helper holding the lock: removes a socket left by a helper that ended without
    /// removing it; refuses anything else in its place (a file, a folder, a link), leaving it.
    ///
    /// # Errors
    /// The words to say.
    pub fn clear_stale_socket(&self) -> Result<(), String> {
        match std::fs::symlink_metadata(&self.socket) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("cannot look at the socket's place: {error}")),
            Ok(metadata) if metadata.file_type().is_socket() => std::fs::remove_file(&self.socket)
                .map_err(|error| format!("cannot remove an old socket: {error}")),
            Ok(_) => Err(format!(
                "something that is not a socket is in the socket's place ({}); move it away",
                self.socket.display()
            )),
        }
    }

    /// For the helper holding the lock: listens on the socket, readable by its owner only (the
    /// folder around it is closed already while the mode is set).
    ///
    /// # Errors
    /// As binding.
    pub fn listen(&self) -> io::Result<UnixListener> {
        let listener = UnixListener::bind(&self.socket)?;
        std::fs::set_permissions(&self.socket, std::fs::Permissions::from_mode(0o600))?;
        Ok(listener)
    }

    /// For the helper holding the lock: writes its process id (a new file put in place, so
    /// that a reader never sees half of it).
    ///
    /// # Errors
    /// As writing.
    pub fn write_pid(&self, pid: u32) -> io::Result<()> {
        let fresh = self.run.join(format!(".{PID_FILE}.{pid}"));
        std::fs::write(&fresh, format!("{pid}\n"))?;
        std::fs::set_permissions(&fresh, std::fs::Permissions::from_mode(0o600))?;
        std::fs::rename(&fresh, &self.pid)
    }

    /// The process id in the pid file, if there is one that reads.
    #[must_use]
    pub fn read_pid(&self) -> Option<u32> {
        std::fs::read_to_string(&self.pid).ok()?.trim().parse().ok()
    }

    /// For the helper holding the lock, as it stops: the socket and the pid file go.
    pub fn remove_run_files(&self) {
        let _ = std::fs::remove_file(&self.socket);
        let _ = std::fs::remove_file(&self.pid);
    }
}

/// Whether a connection comes from this user: on Linux the kernel says who is at the other end
/// (`SO_PEERCRED`); elsewhere the folder and socket that only the user may enter keep others
/// out, and this says yes.
///
/// # Errors
/// The words to log: another user's, or who it is cannot be read.
pub fn same_user(stream: &UnixStream) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let peer = rustix::net::sockopt::socket_peercred(stream)
            .map_err(|error| format!("cannot read who connected: {error}"))?;
        let own = rustix::process::getuid();
        if peer.uid != own {
            return Err(format!(
                "a connection from another user (uid {}) was closed",
                peer.uid.as_raw()
            ));
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = stream;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::scratch;

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn the_paths_are_in_the_data_folder_and_a_long_one_is_refused() {
        let place = Place::new(Path::new("/d"));
        assert_eq!(place.socket, PathBuf::from("/d/run/helper.sock"));
        assert_eq!(place.pid, PathBuf::from("/d/run/helper.pid"));
        assert_eq!(place.lock, PathBuf::from("/d/helper.lock"));
        assert_eq!(place.log, PathBuf::from("/d/helper.log"));
        assert!(place.socket_fits().is_ok());
        let room = SOCKET_PATH_MAX - "/run/helper.sock".len();
        let longest = Place::new(&PathBuf::from(format!("/{}", "a".repeat(room - 1))));
        assert_eq!(longest.socket.as_os_str().len(), SOCKET_PATH_MAX);
        assert!(longest.socket_fits().is_ok());
        let longer = Place::new(&PathBuf::from(format!("/{}", "a".repeat(room))));
        let refused = longer.socket_fits().unwrap_err();
        assert!(
            refused.contains(&format!("{} bytes", SOCKET_PATH_MAX + 1)),
            "{refused}"
        );
    }

    #[test]
    fn only_a_socket_is_cleared_from_its_place_and_the_run_folder_is_the_users() {
        let scratch = scratch();
        let data = scratch.path.join("d");
        std::fs::create_dir(&data).unwrap();
        let place = Place::new(&data);
        assert!(
            place.check_run().is_ok(),
            "missing is fine before the helper makes it"
        );
        place.prepare_run().unwrap();
        assert_eq!(mode(&place.run), 0o700);
        place.check_run().unwrap();

        // A socket left behind is removed; the next one is the owner's only.
        drop(UnixListener::bind(&place.socket).unwrap());
        place.clear_stale_socket().unwrap();
        assert!(!place.socket.exists());
        let listener = place.listen().unwrap();
        assert_eq!(mode(&place.socket), 0o600);
        drop(listener);
        place.clear_stale_socket().unwrap();
        place.clear_stale_socket().unwrap();

        // Anything else is left where it is.
        std::fs::write(&place.socket, "mine").unwrap();
        assert!(
            place
                .clear_stale_socket()
                .unwrap_err()
                .contains("not a socket")
        );
        assert_eq!(std::fs::read_to_string(&place.socket).unwrap(), "mine");
        std::fs::remove_file(&place.socket).unwrap();
        std::os::unix::fs::symlink(&data, &place.socket).unwrap();
        assert!(place.clear_stale_socket().is_err());
        assert!(std::fs::symlink_metadata(&place.socket).is_ok());
        std::fs::remove_file(&place.socket).unwrap();

        // A run folder others may enter is refused, not changed.
        std::fs::set_permissions(&place.run, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(place.check_run().is_err());
        assert!(place.prepare_run().is_err());
        assert_eq!(mode(&place.run), 0o755);
    }

    #[test]
    fn the_pid_file_holds_one_number() {
        let scratch = scratch();
        let place = Place::new(&scratch.path);
        place.prepare_run().unwrap();
        assert_eq!(place.read_pid(), None);
        place.write_pid(4321).unwrap();
        assert_eq!(place.read_pid(), Some(4321));
        assert_eq!(mode(&place.pid), 0o600);
        place.write_pid(99).unwrap();
        assert_eq!(place.read_pid(), Some(99));
        std::fs::write(&place.pid, "not a number").unwrap();
        assert_eq!(place.read_pid(), None);
        place.remove_run_files();
        assert!(!place.pid.exists());
        let leftovers: Vec<_> = std::fs::read_dir(&place.run).unwrap().collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
    }

    #[test]
    fn a_connection_from_this_user_is_taken() {
        let (one, _other) = UnixStream::pair().unwrap();
        assert_eq!(same_user(&one), Ok(()));
    }
}

//! Programs Oya Factory downloads and keeps for itself: Git, Node and the GitHub CLI.
//!
//! The usual ways to get these need a password, Homebrew or Apple's installer window, and each of
//! those ended somebody's first run. These are the publishers' own archives, unpacked into a
//! private folder of this user's. The person's copy is never changed, and one that works is always
//! the one used: see [`bin_dirs`]. Every address and hash is compiled in, so nothing in a
//! repository can choose what is downloaded.

use super::{Run, starts};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;

/// Where every download lands, beside the permission store.
const FOLDER: &str = "tools";
/// Ahead of the person's PATH: used when what is there does not run.
const FIRST: &str = "first";
/// After the person's PATH: used when they have none.
const LAST: &str = "last";
/// The runners npm carries, after the person's PATH too.
const NPM: &str = "npm";
/// Said for a download that is not the file that was pinned. Never retried.
pub(super) const MISMATCH: &str = "the download did not match its checksum";

/// One program, as its publisher ships it for each system Oya Factory runs on.
#[derive(Debug, PartialEq, Eq)]
pub struct Owned {
    tool: &'static str,
    /// The folder its program is in, on macOS and Linux, and on Windows.
    bin: (&'static str, &'static str),
    files: &'static [Archive],
}

/// One archive: the system it is for, where it is, its SHA-256, and the folders to drop from the
/// front of each path inside it.
type Archive = ((&'static str, &'static str), &'static str, &'static str, u8);

const MAC_ARM: (&str, &str) = ("macos", "aarch64");
const MAC_INTEL: (&str, &str) = ("macos", "x86_64");
const WINDOWS: (&str, &str) = ("windows", "x86_64");
const LINUX: (&str, &str) = ("linux", "x86_64");

/// Git: GitHub Desktop's build on macOS, and Git for Windows' portable one, which brings the bash
/// Claude Code needs there. Linux has its distribution's.
pub static GIT: Owned = Owned {
    tool: "git",
    bin: ("cmd", "cmd"),
    files: &[
        (
            MAC_ARM,
            "https://github.com/desktop/dugite-native/releases/download/v2.56.1-1/dugite-native-v2.56.1-43cd244-macOS-arm64.tar.gz",
            "50d3cc0c2370304a137f52083912607b458fd05b2e1fed323379a8d264b5582a",
            0,
        ),
        (
            MAC_INTEL,
            "https://github.com/desktop/dugite-native/releases/download/v2.56.1-1/dugite-native-v2.56.1-43cd244-macOS-x64.tar.gz",
            "4522e2bdcc52c8f205f5fe561d337a24fa0a16d190ac47eb85fcc09a5fdb9da4",
            0,
        ),
        (
            WINDOWS,
            "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/PortableGit-2.56.1.2-64-bit.7z.exe",
            "61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391",
            0,
        ),
    ],
};

/// Node, with the npm it ships.
pub static NODE: Owned = Owned {
    tool: "node",
    bin: ("bin", ""),
    files: &[
        (
            MAC_ARM,
            "https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-arm64.tar.gz",
            "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
            1,
        ),
        (
            MAC_INTEL,
            "https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-x64.tar.gz",
            "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
            1,
        ),
        (
            WINDOWS,
            "https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip",
            "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
            1,
        ),
        (
            LINUX,
            "https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.gz",
            "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
            1,
        ),
    ],
};

/// The GitHub CLI.
pub static GH: Owned = Owned {
    tool: "gh",
    bin: ("bin", "bin"),
    files: &[
        (
            MAC_ARM,
            "https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_macOS_arm64.zip",
            "1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509",
            1,
        ),
        (
            MAC_INTEL,
            "https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_macOS_amd64.zip",
            "6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4",
            1,
        ),
        (
            WINDOWS,
            "https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_windows_amd64.zip",
            "fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7",
            0,
        ),
        (
            LINUX,
            "https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_linux_amd64.tar.gz",
            "09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e",
            1,
        ),
    ],
};

/// Everything kept here, for PATH and for the tests that hold every pin to one shape.
pub(super) static ALL: [&Owned; 3] = [&GIT, &NODE, &GH];

impl Owned {
    /// This system's archive. Windows on ARM runs the Intel build.
    fn archive(&self) -> Option<&'static Archive> {
        self.archive_for(std::env::consts::OS, std::env::consts::ARCH)
    }

    fn archive_for(&self, os: &str, arch: &str) -> Option<&'static Archive> {
        let arch = if os == "windows" { "x86_64" } else { arch };
        self.files.iter().find(|(target, ..)| *target == (os, arch))
    }

    /// Whether this system has a build of it.
    pub(super) fn offered(&self) -> bool {
        self.archive().is_some()
    }

    fn bin(&self) -> &'static str {
        if cfg!(windows) {
            self.bin.1
        } else {
            self.bin.0
        }
    }

    fn program(&self, root: &Path) -> PathBuf {
        let name = format!("{}{}", self.tool, std::env::consts::EXE_SUFFIX);
        root.join(self.bin()).join(name)
    }
}

/// The folders to put before and after the person's own PATH, whether or not they exist yet, so
/// an install made while the app runs is found without a restart. Empty when this user's private
/// folder cannot be made or is not private: what comes first on PATH is what runs.
pub fn bin_dirs() -> (Vec<PathBuf>, Vec<PathBuf>) {
    let Ok(root) = crate::permissions::private_dir(FOLDER) else {
        return Default::default();
    };
    let side = |name: &str| -> Vec<PathBuf> {
        let dir = root.join(name).into_std_path_buf();
        ALL.iter()
            .map(|owned| dir.join(owned.tool).join(owned.bin()))
            .collect()
    };
    let (first, mut last) = (side(FIRST), side(LAST));
    let packages = root.join(NPM);
    last.push(if cfg!(windows) {
        packages.into()
    } else {
        packages.join("bin").into()
    });
    (first, last)
}

/// The npm command that installs `package` into our folder. Always our folder: the person's own
/// global packages are theirs.
pub(super) fn npm(package: &str) -> Result<Command, String> {
    let into = crate::permissions::private_dir(FOLDER)?.join(NPM);
    std::fs::create_dir_all(&into).map_err(|e| e.to_string())?;
    let mut npm = Command::new(crate::permissions::program("npm"));
    npm.args(["install", "--global", "--no-fund", "--no-audit", "--prefix"])
        .arg(&into)
        .arg(package)
        // Not a project's folder, whose `.npmrc` could name another registry.
        .current_dir(&into);
    Ok(npm)
}

/// Download, check, unpack and try one program, then put it in place. The caller holds the
/// program's install lock, so nothing else is writing these names.
pub(super) fn install(owned: &Owned, run: &mut Run) -> Result<(), String> {
    let (_, address, sha256, strip) = owned
        .archive()
        .ok_or("there is no build of it for this system")?;
    let root = crate::permissions::private_dir(FOLDER)?.into_std_path_buf();
    let prefix = format!(".staging-{}-", owned.tool);
    clear(&root, &prefix);
    let staging = tempfile::Builder::new()
        .prefix(&prefix)
        .tempdir_in(&root)
        .map_err(|e| e.to_string())?;
    let archive = staging.path().join("download.exe");
    let unpacked = staging.path().join("unpacked");
    std::fs::create_dir(&unpacked).map_err(|e| e.to_string())?;
    (run.line)(&format!("Downloading {address}"));
    run.command(download(address, &archive))?;
    if digest(&archive).map_err(|e| e.to_string())? != *sha256 {
        return Err(MISMATCH.into());
    }
    run.command(unpack(address, &archive, &unpacked, *strip))?;
    #[cfg(target_os = "macos")]
    if owned.tool == "git" {
        wrap_git(&unpacked).map_err(|e| e.to_string())?;
    }
    if !starts(&owned.program(&unpacked)) {
        return Err("the downloaded copy does not start on this computer".into());
    }
    // Something on PATH that does not run has to be stepped in front of.
    let side = if crate::permissions::find_on_path(owned.tool).is_some() {
        FIRST
    } else {
        LAST
    };
    let side = root.join(side);
    std::fs::create_dir_all(&side).map_err(|e| e.to_string())?;
    place(&unpacked, &side.join(owned.tool)).map_err(|e| format!("couldn't be put in place: {e}"))
}

/// What a crashed install left behind.
fn clear(root: &Path, prefix: &str) {
    for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(prefix) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// curl, which macOS and Windows both ship. Ends by itself when the connection stops moving.
fn download(address: &str, to: &Path) -> Command {
    let mut curl = Command::new(system("curl"));
    curl.args(["--proto", "=https", "--proto-redir", "=https", "--tlsv1.2"])
        .args(["-fsSL", "--retry", "2", "--connect-timeout", "20"])
        .args(["--speed-limit", "1000", "--speed-time", "60", "-o"])
        .arg(to)
        .arg(address);
    curl
}

/// The command that unpacks `archive` into `to`. tar reads zip files on macOS and Windows; the
/// portable Git is an archive that unpacks itself.
fn unpack(address: &str, archive: &Path, to: &Path, strip: u8) -> Command {
    if address.ends_with(".7z.exe") {
        let mut own = Command::new(archive);
        own.arg("-y").arg(format!("-o{}", to.display()));
        return own;
    }
    let mut tar = Command::new(system("tar"));
    tar.arg("-xf").arg(archive).arg("-C").arg(to);
    tar.arg(format!("--strip-components={strip}"));
    tar
}

/// The system's own copy on Windows: Git Bash's tar, which can come first on PATH, reads no zip.
fn system(name: &str) -> PathBuf {
    match std::env::var_os("SystemRoot").filter(|_| cfg!(windows)) {
        Some(root) => Path::new(&root).join("System32").join(name),
        None => name.into(),
    }
}

fn digest(file: &Path) -> std::io::Result<String> {
    let mut hash = Sha256::new();
    std::io::copy(&mut std::fs::File::open(file)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

/// The macOS build is made to be moved, so it has to be told where its own parts are. Said for
/// this copy alone: the same variables set for every program would break the person's own Git.
#[cfg(target_os = "macos")]
fn wrap_git(root: &Path) -> std::io::Result<()> {
    const WRAPPER: &str = r#"#!/bin/sh
here=$(cd "$(dirname "$0")/.." && pwd -P) || exit 1
GIT_EXEC_PATH="$here/libexec/git-core" GIT_TEMPLATE_DIR="$here/share/git-core/templates" exec "$here/bin/git" "$@"
"#;
    std::fs::create_dir_all(root.join("cmd"))?;
    script(&root.join("cmd/git"), WRAPPER)
}

/// Write a small program this user can run.
#[cfg(target_os = "macos")]
fn script(path: &Path, body: &str) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, body)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))
}

/// Put `new` at `to`. A copy already there is moved aside first and comes back if the move fails,
/// so there is always one that runs.
const RENAMES: u32 = 5;
const RENAME_WAIT: std::time::Duration = std::time::Duration::from_millis(200);

fn place(new: &Path, to: &Path) -> std::io::Result<()> {
    let old = to.with_extension("old");
    // Stopped halfway the last time.
    if old.exists() && !to.exists() {
        std::fs::rename(&old, to)?;
    }
    if to.exists() {
        let _ = std::fs::remove_dir_all(&old);
        std::fs::rename(to, &old)?;
    }
    // A virus scanner on Windows holds a new program for a moment after it first runs.
    let moved = (0..RENAMES).find_map(|n| {
        std::thread::sleep(RENAME_WAIT * n);
        let moved = std::fs::rename(new, to);
        (moved.is_ok() || n + 1 == RENAMES).then_some(moved)
    });
    if let Some(Err(e)) = moved {
        let _ = std::fs::rename(&old, to);
        return Err(e);
    }
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

/// On a Mac with no developer tools, what `/usr/bin/git` and the rest of Apple's stubs run.
///
/// A login shell puts `/usr/bin` ahead of everything, so an agent's `git` is Apple's stub again
/// and opens Apple's install window in the middle of a turn. The stubs run the `xcrun` found under
/// `DEVELOPER_DIR`; this one runs the real tools if they have been installed since, our Git for
/// `git`, and says plainly what is missing for the rest. `None` where the tools are installed.
/// Apple does not document this: if it stops working, the window is back.
#[cfg(target_os = "macos")]
pub fn developer_dir() -> Option<PathBuf> {
    if crate::permissions::developer_tools(Path::new("git")) {
        return None;
    }
    let root = crate::permissions::private_dir(FOLDER).ok()?.join("apple");
    // Somebody chose their own. Ours is what a process we started passes on.
    if std::env::var_os("DEVELOPER_DIR").is_some_and(|set| set != root.as_os_str()) {
        return None;
    }
    let bin = root.join("usr/bin");
    std::fs::create_dir_all(&bin).ok()?;
    script(bin.join("xcrun").as_std_path(), XCRUN).ok()?;
    Some(root.into_std_path_buf())
}

#[cfg(target_os = "macos")]
const XCRUN: &str = r#"#!/bin/sh
for real in /Library/Developer/CommandLineTools /Applications/Xcode.app/Contents/Developer "$(readlink /var/db/xcode_select_link)"; do
  if [ -n "$real" ] && [ -x "$real/usr/bin/git" ]; then DEVELOPER_DIR="$real" exec /usr/bin/xcrun "$@"; fi
done
tools=$(cd "$(dirname "$0")/../../.." && pwd -P)
name=$1
if [ "$name" = git ]; then
  shift
  for ours in "$tools/first/git/cmd/git" "$tools/last/git/cmd/git"; do
    [ -x "$ours" ] && exec "$ours" "$@"
  done
fi
echo "$name needs Apple's developer tools, which are not installed." >&2
exit 127
"#;

#[cfg(test)]
mod tests {
    use super::*;

    /// A release cannot ship a tool that one of its systems has no checked download for.
    #[test]
    fn every_pin_has_a_hash_for_every_shipped_target() {
        for owned in ALL {
            for (os, arch) in [MAC_ARM, MAC_INTEL, WINDOWS, ("windows", "aarch64")] {
                assert!(owned.archive_for(os, arch).is_some(), "{} {os}", owned.tool);
            }
            for (_, address, sha256, _) in owned.files {
                assert!(address.starts_with("https://"), "{address}");
                assert!(sha256.len() == 64 && sha256.bytes().all(|b| b.is_ascii_hexdigit()));
            }
        }
        assert!(GIT.archive_for("linux", "x86_64").is_none());
    }

    /// The real downloads, on the system this runs on: fetched, checked, unpacked and started.
    /// CI runs it on macOS and Windows; it is the only proof either column works.
    #[test]
    #[ignore = "downloads about 150 MB"]
    fn the_pinned_downloads_install_and_run() {
        for owned in ALL.into_iter().filter(|owned| owned.offered()) {
            let mut run = Run {
                who: owned.tool,
                line: &mut |line: &str| println!("{line}"),
                stopped: &|| false,
                ceiling: super::super::CEILING,
            };
            install(owned, &mut run).unwrap_or_else(|why| panic!("{}: {why}", owned.tool));
        }
        let (first, last) = bin_dirs();
        let find = |tool: &str| {
            let name = format!("{tool}{}", std::env::consts::EXE_SUFFIX);
            let all = first.iter().chain(&last).map(|dir| dir.join(&name));
            all.into_iter().find(|path| path.is_file()).unwrap()
        };
        let dir = tempfile::tempdir().unwrap();
        let clone = Command::new(find("git"))
            .args(["clone", "-q", "--depth", "1"])
            .arg("https://github.com/octocat/Hello-World.git")
            .current_dir(dir.path())
            .output()
            .unwrap();
        assert!(clone.status.success(), "{clone:?}");
        assert!(starts(&find("node")) && starts(&find("gh")));
        // Claude Code on Windows runs its commands in the bash beside this git.
        if cfg!(windows) {
            let root = find("git").ancestors().nth(2).unwrap().to_path_buf();
            assert!(starts(&root.join("bin").join("bash.exe")));
        }
    }

    #[test]
    fn a_new_copy_replaces_the_old_one_and_a_failed_one_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        let (new, to) = (dir.path().join("new"), dir.path().join("git"));
        let copy = |at: &Path, says: &str| {
            std::fs::create_dir(at).unwrap();
            std::fs::write(at.join("v"), says).unwrap();
        };
        let version = || std::fs::read_to_string(to.join("v")).unwrap();
        copy(&to, "one");
        assert!(place(&new, &to).is_err(), "there is nothing to put there");
        assert_eq!(version(), "one");
        copy(&new, "two");
        place(&new, &to).unwrap();
        assert_eq!(version(), "two");
        // Stopped between the two moves: the copy moved aside is the one that runs.
        std::fs::rename(&to, dir.path().join("git.old")).unwrap();
        assert!(place(&new, &to).is_err());
        assert_eq!(version(), "two");
    }

    /// Apple's own stub, under our folder: it runs our Git, and names what else is missing.
    #[cfg(target_os = "macos")]
    #[test]
    fn apples_stub_runs_our_git_and_names_what_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("apple/usr/bin");
        let git = dir.path().join("first/git/cmd");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&git).unwrap();
        // The real tools are installed where this runs, so the look for them is left out.
        script(
            &bin.join("xcrun"),
            &XCRUN.replace("-x \"$real", "-x \"/none$real"),
        )
        .unwrap();
        script(&git.join("git"), "#!/bin/sh\necho \"ours $*\"\n").unwrap();
        let stub = |name: &str| {
            let mut run = Command::new(format!("/usr/bin/{name}"));
            run.env("DEVELOPER_DIR", dir.path().join("apple")).arg("x");
            run.output().unwrap()
        };
        assert_eq!(String::from_utf8_lossy(&stub("git").stdout), "ours x\n");
        let make = stub("make");
        assert!(String::from_utf8_lossy(&make.stderr).starts_with("make needs Apple's"));
        assert_eq!(make.status.code(), Some(127));
    }
}

//! Exercise the GitHub checkout boundary without touching GitHub, the keychain or a real checkout.
use super::*;
#[cfg(unix)]
use std::os::unix::process::ExitStatusExt;
#[cfg(windows)]
use std::os::windows::process::ExitStatusExt;
use std::process::ExitStatus;

const URL: &str = "https://github.com/oya-browser/keel";
const NAME: &str = "keel";

fn output(error: &str) -> io::Result<Output> {
    Ok(Output {
        status: ExitStatus::from_raw(if error.is_empty() { 0 } else { 1 }),
        stderr: error.as_bytes().to_vec(),
        stdout: Vec::new(),
    })
}

fn folder(temp: &tempfile::TempDir) -> &Utf8Path {
    Utf8Path::from_path(temp.path()).unwrap()
}

#[test]
fn only_a_github_https_repository_can_name_a_checkout() {
    let expected = Repository::parse(URL, NAME).unwrap();
    for url in [
        "https://www.github.com/oya-browser/keel.git",
        "https://github.com/oya-browser/keel/",
    ] {
        assert_eq!(Repository::parse(url, NAME).unwrap(), expected);
    }
    for url in [
        "https://github.com.evil.example/x/keel.git",
        "https://evil.example/x/keel.git",
        "https://github.com@other.invalid/org/keel",
        "https://user@github.com/project/keel",
        "http://github.com/x/keel.git",
        "git@github.com:x/keel.git",
        "--upload-pack=touch /tmp/pwn",
        "file:///etc/passwd",
        "https://github.com/org/../keel",
        "https://github.com/org/keel?key=anything",
        "https://github.com/org/keel#readme",
        "https://github.com/org%2Fname/keel",
    ] {
        assert_eq!(
            Repository::parse(url, NAME),
            Err(CloneError::Invalid),
            "{url}"
        );
    }
}

#[test]
fn neither_a_picker_nor_a_pasted_link_can_redirect_the_destination() {
    for name in [
        "", ".", "..", ".git", "CON.txt", "lpt1", "demo.", "a/b", "../out", "C:\\dest", "a:b",
        "a%2fb",
    ] {
        let url = format!("https://github.com/org/{name}.git");
        assert_eq!(
            Repository::parse(&url, name),
            Err(CloneError::Invalid),
            "{name}"
        );
    }
    assert_eq!(
        Repository::parse(URL, "different"),
        Err(CloneError::Invalid)
    );
}

#[test]
fn a_relative_or_missing_parent_never_uses_the_daemons_working_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let missing = folder(&tmp).join("absent");
    let repo = Repository::parse(URL, NAME).unwrap();
    for parent in [Utf8Path::new("."), &missing] {
        assert_eq!(
            repo.clone_with(parent, None, |_| panic!("unexpected checkout")),
            Err(CloneError::Location)
        );
    }
}

#[test]
fn public_clone_uses_git_alone_and_reserves_its_destination_before_running() {
    let tmp = tempfile::tempdir().unwrap();
    let root = folder(&tmp).canonicalize_utf8().unwrap();
    let repo = Repository::parse(URL, NAME).unwrap();
    let target = repo
        .clone_with(&root, None, |cmd| {
            assert_eq!(cmd.get_program(), "git");
            assert_eq!(cmd.get_current_dir(), Some(root.join(NAME).as_std_path()));
            assert!(root.join(NAME).is_dir());
            let args: Vec<_> = cmd.get_args().collect();
            assert_eq!(
                args,
                [
                    "clone",
                    "--depth",
                    "1",
                    "--",
                    "https://github.com/oya-browser/keel.git",
                    "."
                ]
            );
            assert_eq!(
                repo.clone_with(&root, None, |_| panic!("second clone started")),
                Err(CloneError::Exists)
            );
            output("")
        })
        .unwrap();
    assert_eq!(target, root.join(NAME));
}

#[test]
fn private_credentials_are_scoped_to_github_and_never_part_of_arguments_or_returned_errors() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = Repository::parse(URL, NAME).unwrap();
    let result = repo.clone_with(folder(&tmp), Some("fixture-only"), |cmd| {
        assert!(
            !cmd.get_args()
                .any(|arg| arg.to_string_lossy().contains("fixture-only"))
        );
        assert!(cmd.get_args().any(|arg| {
            arg.to_string_lossy()
                .starts_with("credential.https://github.com.helper=")
        }));
        assert!(
            cmd.get_envs()
                .any(|(k, v)| k == "KEEL_GITHUB_TOKEN" && v == Some("fixture-only".as_ref()))
        );
        output("fatal: Authentication failed: fixture-only")
    });
    assert_eq!(result, Err(CloneError::Denied));
    assert!(!folder(&tmp).join(NAME).exists());
}

#[test]
fn missing_git_offline_and_unknown_failures_leave_an_empty_destination_retryable() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = Repository::parse(URL, NAME).unwrap();
    for (result, error) in [
        (Err(ErrorKind::NotFound.into()), CloneError::MissingGit),
        (Err(ErrorKind::TimedOut.into()), CloneError::Offline),
        (
            output("could not resolve host: github.com"),
            CloneError::Offline,
        ),
        (output("could not read Username"), CloneError::Denied),
        (output("remote: Repository not found."), CloneError::Denied),
        (output("internal git error"), CloneError::Failed),
    ] {
        assert_eq!(repo.clone_with(folder(&tmp), None, |_| result), Err(error));
        assert!(!folder(&tmp).join(NAME).exists());
    }
}

#[test]
fn a_partial_checkout_is_preserved_and_never_overwritten() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = Repository::parse(URL, NAME).unwrap();
    let file = folder(&tmp).join(NAME).join("keep");
    let result = repo.clone_with(folder(&tmp), None, |_| {
        std::fs::write(&file, "partial").unwrap();
        output("failure")
    });
    assert_eq!(result, Err(CloneError::Partial));
    assert_eq!(
        repo.clone_with(folder(&tmp), None, |_| panic!("unexpected retry")),
        Err(CloneError::Exists)
    );
    assert_eq!(std::fs::read_to_string(file).unwrap(), "partial");
}

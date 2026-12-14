//! The page the app shows: its own copy, or a newer one the relay published, signed.
//!
//! Waiting on the App Store for every fix to the page was the reason for this. At launch the app
//! asks the relay for `/app/manifest.json` (`relay/phone/publish-app.mjs`), and keeps it only if
//! it is signed by `KEY`, newer than the page it has, and needs no more of the native side than
//! this build has (`NATIVE`). The files it names are fetched by their SHA-256 and checked, and
//! the page changes at the next launch, never under a running one. The relay delivers the page
//! but cannot write it: a manifest it made up, or an older signed one replayed, is refused, and
//! the app keeps the page it has. A broken page is fixed the same way, since this runs whatever
//! the page does.

use std::{
    borrow::Cow,
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};

use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{
    App, Assets, Manager, Runtime,
    utils::assets::{AssetKey, AssetsIter, CspHash},
};

/// The native interface the page may use: the commands and plugins this build has. Raise it when
/// the page starts to need one this build lacks, so older apps keep the page they were built with.
pub const NATIVE: u32 = 1;
/// The public half of the key `publish-app.mjs` signs with. Changing it strands every installed app
/// on the page it shipped with. The private half is the `PHONE_PAGE_KEY` GitHub secret and
/// `~/.oya/phone-page.pem`; the first key lived only on one laptop and was lost with it.
const KEY: [u8; 32] = [
    183, 89, 220, 25, 148, 94, 22, 229, 140, 154, 22, 126, 41, 225, 198, 76, 127, 236, 34, 3, 44,
    195, 103, 134, 26, 140, 62, 65, 199, 119, 255, 222,
];
/// Where published pages are.
const FEED: &str = "https://oya-factory-relay.mk-c73.workers.dev/app/";
/// The longest one request for the page may take.
const TIMEOUT: Duration = Duration::from_secs(60);

/// What a page is: how new it is, what it needs, and its files by path to their SHA-256.
#[derive(Deserialize, Serialize, Debug)]
pub struct Manifest {
    seq: u64,
    #[serde(default)]
    native: u32,
    #[serde(default)]
    files: HashMap<String, String>,
}

/// The app's assets: the published page when there is a usable one, the bundled page otherwise.
pub struct Page<R: Runtime> {
    bundled: Box<dyn Assets<R>>,
    published: OnceLock<Option<(PathBuf, Manifest)>>,
}

/// Puts `Page` in front of the assets the build embedded.
pub fn install<R: Runtime>(context: &mut tauri::Context<R>) {
    let bundled = context.set_assets(Box::new(Nothing));
    context.set_assets(Box::new(Page {
        bundled,
        published: OnceLock::new(),
    }));
}

/// Stands in for the embedded assets for the moment they are moved into `Page`.
struct Nothing;

impl<R: Runtime> Assets<R> for Nothing {
    fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
        None
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

impl<R: Runtime> Assets<R> for Page<R> {
    fn setup(&self, app: &App<R>) {
        let bundled = self
            .bundled
            .get(&"manifest.json".into())
            .and_then(|b| serde_json::from_slice::<Manifest>(&b).ok())
            .map_or(0, |m| m.seq);
        let Ok(dir) = app.path().app_data_dir().map(|d| d.join("page")) else {
            let _ = self.published.set(None);
            return;
        };
        let stored = fs::read(dir.join("manifest.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<Manifest>(&b).ok());
        prune(&dir, stored.as_ref());
        let usable = stored.filter(|m| {
            m.seq > bundled
                && m.native <= NATIVE
                && m.files
                    .values()
                    .all(|s| dir.join("files").join(s).is_file())
        });
        let floor = usable.as_ref().map_or(bundled, |m| m.seq);
        let _ = self.published.set(usable.map(|m| (dir.clone(), m)));
        tauri::async_runtime::spawn(async move {
            if let Err(e) = update(&dir, floor).await {
                eprintln!("oya: the page was not updated: {e}");
            }
        });
    }

    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        if let Some(Some((dir, m))) = self.published.get()
            && let Some(sha) = m.files.get(key.as_ref().trim_start_matches('/'))
            && let Ok(bytes) = fs::read(dir.join("files").join(sha))
        {
            return Some(Cow::Owned(bytes));
        }
        self.bundled.get(key)
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.bundled.iter()
    }

    // The page has no inline script or style, so there is nothing a hash would allow.
    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.bundled.csp_hashes(html_path)
    }
}

/// Removes downloaded files the stored manifest does not name: pages replaced earlier.
fn prune(dir: &Path, stored: Option<&Manifest>) {
    let Ok(entries) = fs::read_dir(dir.join("files")) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !stored.is_some_and(|m| m.files.values().any(|s| *s == name)) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// A published manifest, if it is signed by `key`, newer than `floor` and usable by this build.
pub fn accept(
    key: &[u8; 32],
    body: &[u8],
    signature: &str,
    floor: u64,
) -> Result<Manifest, String> {
    let signature = base64::engine::general_purpose::STANDARD
        .decode(signature.trim())
        .map_err(|_| "the signature is not base64")?;
    let signature = Signature::from_slice(&signature).map_err(|_| "the signature is malformed")?;
    let key = VerifyingKey::from_bytes(key).map_err(|_| "the key is malformed")?;
    key.verify_strict(body, &signature)
        .map_err(|_| "the signature does not match")?;
    let m: Manifest =
        serde_json::from_slice(body).map_err(|e| format!("the manifest does not parse: {e}"))?;
    if m.seq <= floor {
        return Err("it is not newer than the page the app has".into());
    }
    if m.native > NATIVE {
        return Err("it needs a newer app".into());
    }
    // A file is stored under its hash, so a hash is a file name and must be nothing else.
    if !m.files.values().all(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    }) {
        return Err("a file's hash is malformed".into());
    }
    Ok(m)
}

/// The SHA-256 of `bytes`, as lowercase hex.
pub fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Fetches the published page if it is newer than `floor`, for the next launch.
async fn update(dir: &Path, floor: u64) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let fetch = |path: String| {
        let client = client.clone();
        async move {
            let r = client
                .get(format!("{FEED}{path}"))
                .send()
                .await
                .and_then(|r| r.error_for_status())
                .map_err(|e| e.to_string())?;
            r.bytes().await.map_err(|e| e.to_string())
        }
    };
    let body = fetch("manifest.json".into()).await?;
    let signature = fetch("manifest.sig".into()).await?;
    let m = accept(&KEY, &body, &String::from_utf8_lossy(&signature), floor)?;
    let files = dir.join("files");
    fs::create_dir_all(&files).map_err(|e| e.to_string())?;
    for sha in m.files.values() {
        let path = files.join(sha);
        if path.is_file() {
            continue;
        }
        let bytes = fetch(format!("files/{sha}")).await?;
        if digest(&bytes) != *sha {
            return Err(format!("files/{sha} does not match its hash"));
        }
        write(&path, &bytes)?;
    }
    write(&dir.join("manifest.json"), &body)
}

/// Writes a whole file or none of it, so a launch never reads half of one.
fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let partial = path.with_extension("partial");
    fs::write(&partial, bytes)
        .and_then(|()| fs::rename(&partial, path))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn signed(body: &str) -> ([u8; 32], String) {
        let key = SigningKey::from_bytes(&[7; 32]);
        let sig =
            base64::engine::general_purpose::STANDARD.encode(key.sign(body.as_bytes()).to_bytes());
        (key.verifying_key().to_bytes(), sig)
    }

    const SHA: &str = "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae";

    #[test]
    fn a_signed_newer_page_is_accepted() {
        let body = format!(r#"{{"seq":5,"native":{NATIVE},"files":{{"index.html":"{SHA}"}}}}"#);
        let (key, sig) = signed(&body);
        assert_eq!(
            accept(&key, body.as_bytes(), &sig, 4).unwrap().files["index.html"],
            SHA
        );
    }

    #[test]
    fn a_page_the_relay_changed_is_refused() {
        let body = r#"{"seq":5,"files":{}}"#;
        let (key, sig) = signed(body);
        assert!(accept(&key, br#"{"seq":6,"files":{}}"#, &sig, 4).is_err());
        assert!(accept(&[1; 32], body.as_bytes(), &sig, 4).is_err());
    }

    #[test]
    fn an_older_page_replayed_is_refused() {
        let body = r#"{"seq":5,"files":{}}"#;
        let (key, sig) = signed(body);
        assert!(accept(&key, body.as_bytes(), &sig, 5).is_err());
    }

    #[test]
    fn a_page_that_needs_a_newer_app_is_refused() {
        let body = format!(r#"{{"seq":5,"native":{},"files":{{}}}}"#, NATIVE + 1);
        let (key, sig) = signed(&body);
        assert!(accept(&key, body.as_bytes(), &sig, 4).is_err());
    }

    #[test]
    fn a_hash_that_is_a_path_is_refused() {
        let body = r#"{"seq":5,"files":{"index.html":"../../../etc"}}"#;
        let (key, sig) = signed(body);
        assert!(accept(&key, body.as_bytes(), &sig, 4).is_err());
    }

    #[test]
    fn a_file_is_named_by_its_sha256() {
        assert_eq!(digest(b"foo"), SHA);
    }
}

//! GitHub account discovery and local checkout are independent. A public URL needs only Git.
use super::{ApiResult, AppState, OpenedRepo, bad};
use crate::{clitools, git, permissions, serve::in_blocking};
use axum::{Json, extract::State, http::HeaderMap};
use keel_providers::{
    credentials,
    github::{self, CloneError, ListingError, Repository},
};
use serde::{Deserialize, Serialize};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

// Stop the process tree before the window's 90-second request limit, including credential lookup.
const CLONE_LIMIT: Duration = Duration::from_secs(80);
const DIAGNOSTIC_LIMIT: usize = 256 * 1024;
mod operation;

/// Capabilities of this machine, without asking unrelated tools or reading credentials.
#[derive(Serialize)]
pub struct Readiness {
    git: bool,
    gh: bool,
    platform: &'static str,
}

async fn git_ready() -> bool {
    // On macOS even --version can open Apple's installer. Linux /usr/bin/git is a real binary.
    if cfg!(target_os = "macos") && !in_blocking(|| permissions::usable_on_path("git")).await {
        return false;
    }
    clitools::works("git").await
}

/// GET /api/github/readiness allows a retry after installation without a GitHub API request.
pub async fn readiness() -> Json<Readiness> {
    // no-blocking: git_ready and clitools::works perform path lookups and probes on blocking workers.
    let (git, gh) = tokio::join!(git_ready(), clitools::works("gh"));
    Json(Readiness {
        git,
        gh,
        platform: std::env::consts::OS,
    })
}

fn listing_failure(error: ListingError, stored: bool) -> &'static str {
    match error {
        ListingError::SignIn if !stored => "sign-in",
        ListingError::SignIn | ListingError::Denied => "denied",
        ListingError::Unavailable => "offline",
    }
}

// Use the same precedence for both operations and keep the fallback tied to scratch shutdown.
fn credential() -> (Option<String>, bool) {
    match credentials::load(credentials::Kind::GitHub) {
        Some(token) => (Some(token), true),
        None => (
            credentials::github_from_gh_cli_tracked(crate::runtime::Tracked::new),
            false,
        ),
    }
}

/// GET /api/github/repos never makes an unavailable picker a prerequisite for public cloning.
pub async fn repos() -> ApiResult<Vec<github::Repo>> {
    let (token, stored) = in_blocking(credential).await;
    let token = token.ok_or_else(|| bad("sign-in"))?;
    github::repos(&token)
        .await
        .map(Json)
        .map_err(|e| bad(listing_failure(e, stored)))
}

/// Both a URL and a picker selection must agree with the destination leaf supplied by the page.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CloneBody {
    clone_url: String,
    name: String,
    parent: Option<String>,
}

fn reason(error: CloneError) -> &'static str {
    match error {
        CloneError::Invalid => "invalid",
        CloneError::Location => "location",
        CloneError::Exists => "exists",
        CloneError::MissingGit => "missing-git",
        CloneError::Denied => "denied",
        CloneError::Offline => "offline",
        CloneError::Failed => "failed",
        CloneError::Partial => "partial",
    }
}

/// POST /api/github/clone validates before creating any directories or retrieving a credential.
/// Explicit setup is left to the person, including on a Mac with only the developer tools shim.
pub async fn clone(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CloneBody>,
) -> ApiResult<OpenedRepo> {
    let deadline = Instant::now() + CLONE_LIMIT;
    let repo = Repository::parse(&body.clone_url, &body.name).map_err(|e| bad(reason(e)))?;
    let key = operation::identity(&headers).map_err(|e| bad(reason(e)))?;
    if !git_ready().await {
        return Err(bad(reason(CloneError::MissingGit)));
    }
    let path = in_blocking(move || {
        let parent = crate::project::project_parent(body.parent.as_deref())
            .map_err(|_| CloneError::Location)?;
        operation::run(&parent, key.as_deref(), &body, |root| {
            let (token, _) = credential();
            repo.clone_with(root, token.as_deref(), |command| {
                git::bounded_before(command, deadline, DIAGNOSTIC_LIMIT)
            })
        })
    })
    .await
    .map_err(|e| bad(reason(e)))?;
    state.set_repo(path.clone());
    Ok(Json(OpenedRepo {
        path: path.to_string(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkout_accepts_only_the_url_folder_name_and_location() {
        let input = serde_json::json!({
            "clone_url": "https://github.com/org/demo", "name": "demo", "parent": "/projects"
        });
        assert!(serde_json::from_value::<CloneBody>(input.clone()).is_ok());
        let mut extra = input;
        extra["args"] = serde_json::json!(["--local"]);
        assert!(serde_json::from_value::<CloneBody>(extra).is_err());
    }

    #[test]
    fn a_rejected_stored_credential_cannot_be_repaired_by_cli_login() {
        assert_eq!(listing_failure(ListingError::SignIn, false), "sign-in");
        assert_eq!(listing_failure(ListingError::SignIn, true), "denied");
        assert_eq!(listing_failure(ListingError::Denied, false), "denied");
        assert_eq!(listing_failure(ListingError::Unavailable, true), "offline");
    }
}

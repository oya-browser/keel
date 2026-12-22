//! GitHub: identity, repository listing, and cloning.

use crate::credentials;
mod checkout;
pub use checkout::{CloneError, Repository, clone};
use serde::{Deserialize, Serialize};

const API: &str = "https://api.github.com";
const UA: &str = "keel";
// Leave time for the bounded credential probe and all three pages inside a desktop request.
const REQUEST_LIMIT: std::time::Duration = std::time::Duration::from_secs(20);

/// The authenticated account.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

/// A repository the user can open.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Repo {
    pub full_name: String,
    pub name: String,
    pub private: bool,
    pub description: Option<String>,
    pub clone_url: String,
    pub default_branch: Option<String>,
    pub updated_at: Option<String>,
    pub language: Option<String>,
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(UA)
        .timeout(REQUEST_LIMIT)
        .build()
        .expect("building an HTTP client with no custom TLS config cannot fail")
}

/// Verify a token and return who it belongs to.
pub async fn verify(token: &str) -> Result<Account, String> {
    let response = client()
        .get(format!("{API}/user"))
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("could not reach GitHub: {e}"))?;

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("that token was rejected — check it has not expired".into());
    }
    if !response.status().is_success() {
        return Err(format!("GitHub returned {}", response.status()));
    }

    response
        .json::<Account>()
        .await
        .map_err(|e| format!("unexpected response from GitHub: {e}"))
}

/// Only the recovery category crosses the picker boundary. Response bodies and authentication
/// details never become error text on the desktop.
#[derive(Debug, PartialEq, Eq)]
pub enum ListingError {
    SignIn,
    Denied,
    Unavailable,
}

fn list_failure(status: reqwest::StatusCode) -> ListingError {
    match status {
        reqwest::StatusCode::UNAUTHORIZED => ListingError::SignIn,
        reqwest::StatusCode::FORBIDDEN => ListingError::Denied,
        _ => ListingError::Unavailable,
    }
}

/// Repositories the user can push to, most recently updated first.
///
/// Sorted by update time rather than name because the repository someone wants to open is
/// overwhelmingly one they touched recently.
pub async fn repos(token: &str) -> Result<Vec<Repo>, ListingError> {
    // `organization_member` was missing, so an account whose work is in organisations — which is
    // every work account — searched a list its own repositories were not in. It is part of the
    // endpoint's default and was lost by naming the other two.
    //
    // Three pages, not one: 100 was a single page of a list sorted by update time, so the older
    // half of a person's organisations simply did not exist here. Three is a ceiling rather than a
    // guess at a maximum — the list is a picker, and 300 entries sorted by recency is already more
    // than anyone scrolls; searching is what finds the rest.
    let mut all: Vec<Repo> = Vec::new();
    for page in 1..=3 {
        let response = client()
            .get(format!("{API}/user/repos"))
            .bearer_auth(token)
            .header("Accept", "application/vnd.github+json")
            .query(&[
                ("sort", "updated"),
                ("per_page", "100"),
                ("page", &page.to_string()),
                ("affiliation", "owner,collaborator,organization_member"),
            ])
            .send()
            .await
            .map_err(|_| ListingError::Unavailable)?;

        if !response.status().is_success() {
            // A page that fails after one that worked is a partial answer, not a failure: the
            // picker is more useful with the first hundred in it than with an error over it.
            if all.is_empty() {
                return Err(list_failure(response.status()));
            }
            break;
        }

        let batch = response
            .json::<Vec<Repo>>()
            .await
            .map_err(|_| ListingError::Unavailable)?;
        let short = batch.len() < 100;
        all.extend(batch);
        if short {
            break;
        }
    }
    Ok(all)
}

/// The currently connected account, if any.
pub async fn current() -> Option<Account> {
    let token = credentials::github_token()?;
    verify(&token).await.ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;

    #[test]
    fn account_picker_separates_rejected_credentials_from_missing_access_or_outages() {
        assert_eq!(list_failure(StatusCode::UNAUTHORIZED), ListingError::SignIn);
        assert_eq!(list_failure(StatusCode::FORBIDDEN), ListingError::Denied);
        assert_eq!(
            list_failure(StatusCode::BAD_GATEWAY),
            ListingError::Unavailable
        );
    }
}

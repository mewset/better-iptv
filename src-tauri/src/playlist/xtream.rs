use crate::db::models::Channel;
use crate::http::{download_error, get_http_client, BULK_DOWNLOAD_TIMEOUT};
use crate::utils::{mask_credentials, CREDENTIAL, PATH_CREDENTIAL};
use anyhow::{Context, Result};
use backoff::{backoff::Backoff, future::retry, ExponentialBackoff};
use log::warn;
use percent_encoding::utf8_percent_encode;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;
use std::time::{Duration, Instant};

// ---------------------------------------------------------------------------
// Lenient scalar parsing
//
// Xtream panels are inconsistent about JSON scalar types: the same field comes
// back as `3` from one provider and `"3"` from another, IDs flip between quoted
// and bare, and optional numbers arrive as `""` rather than `null`. serde is
// strict by default, so one mistyped field rejects the entire response — a
// single odd `episode_num` loses the whole series listing, not just that field.
//
// These helpers only widen what is accepted; anything that parsed before still
// parses identically.
// ---------------------------------------------------------------------------

/// A JSON scalar accepted in either quoted or bare form.
#[derive(Deserialize)]
#[serde(untagged)]
enum LooseScalar {
    Str(String),
    Int(i64),
    Float(f64),
}

impl LooseScalar {
    fn into_string(self) -> String {
        match self {
            LooseScalar::Str(s) => s,
            LooseScalar::Int(n) => n.to_string(),
            LooseScalar::Float(f) => f.to_string(),
        }
    }

    fn to_i64<E: serde::de::Error>(&self) -> Result<i64, E> {
        match self {
            LooseScalar::Int(n) => Ok(*n),
            // Providers occasionally send whole numbers as `3.0`.
            LooseScalar::Float(f) if f.fract() == 0.0 => Ok(*f as i64),
            LooseScalar::Float(f) => Err(E::custom(format!("expected an integer, got {f}"))),
            LooseScalar::Str(s) => s.trim().parse::<i64>().map_err(E::custom),
        }
    }
}

/// Accepts a bare number where a `String` field is declared.
fn de_lenient_string<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(LooseScalar::deserialize(d)?.into_string())
}

/// Accepts `"5"` as well as `5` for an `i32` field.
fn de_lenient_i32<'de, D: Deserializer<'de>>(d: D) -> Result<i32, D::Error> {
    let v: i64 = LooseScalar::deserialize(d)?.to_i64()?;
    i32::try_from(v).map_err(|_| serde::de::Error::custom(format!("{v} does not fit in an i32")))
}

/// Accepts `"5"` as well as `5` for an `i64` field.
fn de_lenient_i64<'de, D: Deserializer<'de>>(d: D) -> Result<i64, D::Error> {
    LooseScalar::deserialize(d)?.to_i64()
}

/// Accepts a bare number for an optional `String` field; `""` becomes `None`.
fn de_lenient_opt_string<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    match Option::<LooseScalar>::deserialize(d)? {
        None => Ok(None),
        Some(v) => {
            let s = v.into_string();
            Ok(if s.trim().is_empty() { None } else { Some(s) })
        }
    }
}

/// Reads a field a series can be played without: names, artwork, plots,
/// counts. A value that is null, empty or of a shape the field cannot hold
/// counts as absent and the field gets its default, so decoration never
/// costs the episodes next to it. PHP panels send `[]` for an empty object
/// and `""` for an empty list or number. A scalar is also read in its other
/// form (`5` for `"5"` and the reverse), as the helpers above do for the
/// fields that are required. Goes with `#[serde(default)]`, which covers the
/// field that is missing altogether.
fn de_decoration<'de, D, T>(d: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned + Default,
{
    use serde_json::Value;
    let value = Value::deserialize(d)?;
    let other_form = match &value {
        Value::String(s) if s.trim().is_empty() => return Ok(T::default()),
        Value::String(s) => s.trim().parse().ok().map(Value::Number),
        Value::Number(n) => Some(Value::String(n.to_string())),
        _ => None,
    };
    Ok(T::deserialize(value)
        .ok()
        .or_else(|| T::deserialize(other_form?).ok())
        .unwrap_or_default())
}

/// The account envelope `player_api.php` returns when called with no action
#[derive(Debug, Deserialize)]
pub struct XtreamUserInfoResponse {
    pub user_info: XtreamUserInfo,
}

/// The subset of `user_info` this app reads
#[derive(Debug, Deserialize)]
pub struct XtreamUserInfo {
    #[serde(default, deserialize_with = "de_lenient_opt_string")]
    pub exp_date: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct XtreamCredentials {
    pub server_url: String,
    pub username: String,
    pub password: String,
}

/// What `get_series_info` answers with.
///
/// Only what it takes to play an episode is required: its id, season and
/// number. Every other field is decoration and read with `de_decoration`, so
/// one odd value costs that value and not the series.
#[derive(Debug, Serialize, Deserialize)]
pub struct SeriesInfo {
    #[serde(default, deserialize_with = "de_decoration")]
    pub seasons: Vec<Season>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub info: SeriesMetadata,
    #[serde(default, deserialize_with = "de_episode_groups")]
    pub episodes: HashMap<String, Vec<Episode>>,
}

/// Reads the episode groups, one per season number.
///
/// A panel keeps them in a PHP array keyed by season number. PHP sends such
/// an array as a JSON object, except when its keys are 0, 1, 2, ... in order:
/// then it sends a plain list, and the position in the list is the season
/// number. A series with a season 0 (specials) arrives that way, and so does
/// one with no episodes at all, as `[]`. Both forms carry the same groups.
fn de_episode_groups<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<HashMap<String, Vec<Episode>>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Groups {
        BySeason(HashMap<String, Vec<Episode>>),
        InOrder(Vec<Vec<Episode>>),
    }
    Ok(match Groups::deserialize(d)? {
        Groups::BySeason(groups) => groups,
        Groups::InOrder(groups) => groups
            .into_iter()
            .enumerate()
            .map(|(season, episodes)| (season.to_string(), episodes))
            .collect(),
    })
}

impl SeriesInfo {
    /// Make the season list usable by the frontend, which keys it on `id` and
    /// only shows episodes for a season it lists:
    /// - a season without an id gets its season number and one without a name
    ///   is "Season N", the same rules `series_domain::build_series_info` uses
    ///   for M3U series;
    /// - an episode group no season covers gets a season of its own. Some panels
    ///   send `"seasons": []` next to a full `episodes` map, which left the
    ///   series with nothing to pick and no episode to play.
    fn normalize_seasons(&mut self) {
        for season in &mut self.seasons {
            if season.id.trim().is_empty() {
                season.id = season.season_number.clone();
            }
            if season.name.trim().is_empty() {
                season.name = format!("Season {}", season.season_number);
            }
        }

        let mut missing: Vec<&String> = self
            .episodes
            .iter()
            .filter(|(number, eps)| {
                !eps.is_empty() && !self.seasons.iter().any(|s| &s.season_number == *number)
            })
            .map(|(number, _)| number)
            .collect();
        if missing.is_empty() {
            return;
        }
        missing.sort_by_key(|number| season_sort_key(number));
        let added: Vec<Season> = missing
            .into_iter()
            .map(|number| Season {
                id: number.clone(),
                name: format!("Season {number}"),
                season_number: number.clone(),
                episode_count: self.episodes[number].len() as i32,
                air_date: None,
                overview: None,
                cover: None,
            })
            .collect();
        self.seasons.extend(added);
        self.seasons
            .sort_by_key(|s| season_sort_key(&s.season_number));
    }

    /// Give every episode an extension its stream URL can be built with: the
    /// one the panel sent when it is usable, `mp4` otherwise, the same rule
    /// as for a movie (`safe_container_extension`).
    fn normalize_extensions(&mut self) {
        for episode in self.episodes.values_mut().flatten() {
            let usable = safe_container_extension(Some(&episode.container_extension));
            if usable != episode.container_extension {
                episode.container_extension = usable.to_string();
            }
        }
    }
}

/// Numeric order for season numbers ("2" before "10"); anything that is not a
/// number goes last, in its original order (the sort is stable).
fn season_sort_key(number: &str) -> (bool, i64) {
    match number.trim().parse::<i64>() {
        Ok(n) => (false, n),
        Err(_) => (true, 0),
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Season {
    // Some panels send seasons with no `id` at all. Requiring it failed the
    // whole get_series_info response, so no episode of that series could open.
    #[serde(default, deserialize_with = "de_decoration")]
    pub id: String,
    #[serde(default, deserialize_with = "de_decoration")]
    pub name: String,
    // Ties the season to its episode group. A season without one is no
    // season; the list is then rebuilt from the episodes.
    #[serde(deserialize_with = "de_lenient_string")]
    pub season_number: String,
    #[serde(default, deserialize_with = "de_decoration")]
    pub episode_count: i32,
    #[serde(default, deserialize_with = "de_decoration")]
    pub air_date: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub overview: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub cover: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Episode {
    #[serde(deserialize_with = "de_lenient_string")]
    pub id: String,
    #[serde(deserialize_with = "de_lenient_i32")]
    pub episode_num: i32,
    #[serde(default, deserialize_with = "de_decoration")]
    pub title: String,
    // `normalize_extensions` turns a missing or unusable one into `mp4`.
    #[serde(default, deserialize_with = "de_decoration")]
    pub container_extension: String,
    #[serde(deserialize_with = "de_lenient_i32")]
    pub season: i32,
    #[serde(default, deserialize_with = "de_decoration")]
    pub info: EpisodeInfo,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct EpisodeInfo {
    #[serde(default, deserialize_with = "de_decoration")]
    pub plot: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub movie_image: Option<String>,
    #[serde(default, rename = "releaseDate", deserialize_with = "de_decoration")]
    pub release_date: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub duration: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub rating: Option<f32>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct SeriesMetadata {
    #[serde(default, deserialize_with = "de_decoration")]
    pub name: String,
    #[serde(default, deserialize_with = "de_decoration")]
    pub cover: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub plot: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub cast: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub director: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub genre: Option<String>,
    #[serde(default, rename = "releaseDate", deserialize_with = "de_decoration")]
    pub release_date: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub rating: Option<String>,
    #[serde(default, deserialize_with = "de_decoration")]
    pub backdrop_path: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
struct XtreamStream {
    #[serde(deserialize_with = "de_lenient_string")]
    name: String,
    #[serde(alias = "series_id", deserialize_with = "de_lenient_i64")]
    stream_id: i64,
    // get_series returns the artwork as `cover`; live/VOD use `stream_icon`.
    // Without the alias, series parsed cleanly but silently lost all artwork.
    #[serde(alias = "cover")]
    stream_icon: Option<String>,
    // Panels running PHP's JSON_NUMERIC_CHECK emit every digit-only string as a
    // number, so this arrives as `7` from some providers and `"7"` from others.
    #[serde(default, deserialize_with = "de_lenient_opt_string")]
    category_id: Option<String>,
    // Only get_vod_streams reports this; live and series listings omit it.
    #[serde(default, deserialize_with = "de_lenient_opt_string")]
    container_extension: Option<String>,
    // Provider-side EPG channel id, matching the ids in the provider's
    // xmltv.php feed. Stored as sent; a channel without one has none.
    #[serde(default, deserialize_with = "de_lenient_opt_string")]
    epg_channel_id: Option<String>,
    #[serde(rename = "type")]
    stream_type: Option<String>,
    // When the provider added the title, as Unix seconds: get_vod_streams and
    // get_live_streams send `added`; get_series sends `last_modified` (and
    // often `"added": null` next to it, so the two are separate fields, not an
    // alias). Becomes the channel's `created_at`; see `provider_added_at`.
    #[serde(default, deserialize_with = "de_lenient_opt_string")]
    added: Option<String>,
    #[serde(default, deserialize_with = "de_lenient_opt_string")]
    last_modified: Option<String>,
    // 0-10 (TMDB scale), sent as a number or a string; see `provider_rating`.
    #[serde(default, deserialize_with = "de_lenient_opt_string")]
    rating: Option<String>,
}

/// The provider's rating when it is a usable 0-10 number. Panels send `0` or
/// `""` for "no rating", so zero counts as none.
fn provider_rating(stream: &XtreamStream) -> Option<f64> {
    stream
        .rating
        .as_deref()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|r| r.is_finite() && *r > 0.0 && *r <= 10.0)
}

/// The provider's "added" time (Unix seconds) in SQLite's `CURRENT_TIMESTAMP`
/// form, `YYYY-MM-DD HH:MM:SS` UTC, so it sorts and parses like the column's
/// default. Anything that is not a positive number of seconds is `None` and
/// the row keeps the default.
fn provider_added_at(stream: &XtreamStream) -> Option<String> {
    stream
        .added
        .as_deref()
        .or(stream.last_modified.as_deref())
        .and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|secs| *secs > 0)
        .and_then(|secs| chrono::DateTime::from_timestamp(secs, 0))
        .map(|t| t.format("%Y-%m-%d %H:%M:%S").to_string())
}

#[derive(Debug, Deserialize)]
struct XtreamCategory {
    #[serde(deserialize_with = "de_lenient_string")]
    category_id: String,
    // A category literally named "2024" arrives as a number.
    #[serde(deserialize_with = "de_lenient_string")]
    category_name: String,
}

/// Progress information during channel fetching
#[derive(Debug, Clone, Serialize)]
pub struct FetchProgress {
    pub live_count: usize,
    pub vod_count: usize,
    pub series_count: usize,
}

/// Fetch channels from Xtream Codes API with progress callback
pub async fn fetch_xtream_channels_with_progress<F>(
    creds: &XtreamCredentials,
    user_agent: Option<&str>,
    expected: ExpectedSections,
    mut progress_callback: F,
) -> Result<Vec<Channel>>
where
    F: FnMut(FetchProgress),
{
    use std::collections::HashMap;

    let mut all_channels = Vec::new();
    let mut progress = FetchProgress {
        live_count: 0,
        vod_count: 0,
        series_count: 0,
    };

    // Fetch all categories first to build category_id -> (category_name, order) map
    // Each content type has its own ordering starting from 0.
    //
    // A category list that cannot be fetched ends the whole fetch, like a
    // stream list: carrying on without it gave every channel no group, so a
    // refresh emptied the category bar (pins and blocked categories with it)
    // and reported success, and an address that answers nothing was retried
    // four times over before the import said so.
    let live_categories =
        fetch_categories(creds, "get_live_categories", "live categories", user_agent).await?;
    let vod_categories =
        fetch_categories(creds, "get_vod_categories", "VOD categories", user_agent).await?;
    let series_categories = fetch_categories(
        creds,
        "get_series_categories",
        "series categories",
        user_agent,
    )
    .await?;

    // Build map with (name, order) - order is the index in the provider's list
    let mut category_map: HashMap<String, (String, i32)> = HashMap::new();
    for (idx, cat) in live_categories.into_iter().enumerate() {
        category_map.insert(cat.category_id, (cat.category_name, idx as i32));
    }
    for (idx, cat) in vod_categories.into_iter().enumerate() {
        category_map.insert(cat.category_id, (cat.category_name, idx as i32));
    }
    for (idx, cat) in series_categories.into_iter().enumerate() {
        category_map.insert(cat.category_id, (cat.category_name, idx as i32));
    }

    // Fetch live streams
    let live_streams = fetch_section(expected.live, "live channels", || {
        fetch_live_streams(creds, &category_map, user_agent)
    })
    .await?;
    progress.live_count = live_streams.len();
    all_channels.extend(live_streams);
    progress_callback(progress.clone());

    // Fetch VOD streams
    let vod_streams = fetch_section(expected.vod, "movies", || {
        fetch_vod_streams(creds, &category_map, user_agent)
    })
    .await?;
    progress.vod_count = vod_streams.len();
    all_channels.extend(vod_streams);
    progress_callback(progress.clone());

    // Fetch series
    let series_streams = fetch_section(expected.series, "series", || {
        fetch_series(creds, &category_map, user_agent)
    })
    .await?;
    progress.series_count = series_streams.len();
    all_channels.extend(series_streams);
    progress_callback(progress.clone());

    Ok(all_channels)
}

/// Fetch one stream list. A list the profile has channels of that comes back
/// empty is asked for once more, and empty again it fails the fetch: a
/// provider having a bad moment can answer `[]` as well as an error, and a
/// refresh that took it at its word would delete every one of those
/// channels, favourites included.
async fn fetch_section<Fut>(
    expected: bool,
    what: &str,
    fetch: impl Fn() -> Fut,
) -> Result<Vec<Channel>>
where
    Fut: std::future::Future<Output = Result<Vec<Channel>>>,
{
    let channels = fetch().await?;
    if !expected || !channels.is_empty() {
        return Ok(channels);
    }
    warn!("The provider sent no {what}, asking once more");
    let channels = fetch().await?;
    if channels.is_empty() {
        return Err(anyhow::anyhow!(
            "The provider sent no {what}, though this profile has some. \
             Nothing was changed. Try refreshing again later."
        ));
    }
    Ok(channels)
}

/// The stream lists a refresh expects channels in: the kinds the profile
/// already has. An import expects none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ExpectedSections {
    pub live: bool,
    pub vod: bool,
    pub series: bool,
}

impl ExpectedSections {
    /// The sections of the stored `content_type`s
    pub fn from_content_types(types: &[String]) -> Self {
        let has = |t: &str| types.iter().any(|x| x == t);
        Self {
            live: has("live"),
            vod: has("vod"),
            series: has("series"),
        }
    }
}

/// How many times one API call is retried after its first attempt fails.
const MAX_RETRIES: u32 = 2;

/// The retry policy for API calls. `backoff` can only limit the elapsed time,
/// which let a provider that fails at once be asked about ten times in a
/// minute; this adds a limit on the number of retries.
struct ApiBackoff {
    waits: ExponentialBackoff,
    retries_left: u32,
}

impl Backoff for ApiBackoff {
    fn reset(&mut self) {
        self.waits.reset();
        self.retries_left = MAX_RETRIES;
    }

    fn next_backoff(&mut self) -> Option<Duration> {
        self.retries_left = self.retries_left.checked_sub(1)?;
        self.waits.next_backoff()
    }
}

/// Three attempts in all, about 0.5 s and 1 s apart. The elapsed limit is for
/// attempts that are slow to fail: a silent connection takes 30 s to give up.
fn create_backoff() -> ApiBackoff {
    ApiBackoff {
        waits: ExponentialBackoff {
            initial_interval: Duration::from_millis(500),
            max_elapsed_time: Some(Duration::from_secs(60)),
            multiplier: 2.0,
            ..ExponentialBackoff::default()
        },
        retries_left: MAX_RETRIES,
    }
}

/// Only statuses a later attempt could plausibly fix are worth retrying.
/// Authentication failures, missing endpoints and malformed requests will
/// fail the same way every time, so they are reported straight away.
fn is_retryable_status(status: reqwest::StatusCode) -> bool {
    status.is_server_error()
        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || status == reqwest::StatusCode::REQUEST_TIMEOUT
}

/// Fetch JSON from URL with retry logic
async fn fetch_json_with_retry<T: DeserializeOwned + Send + 'static>(
    url: &str,
    action: &str,
    user_agent: Option<&str>,
) -> Result<T> {
    let url = url.to_string();
    let action = action.to_string();
    let user_agent = user_agent.map(|ua| ua.to_string());

    retry(create_backoff(), || {
        let url = url.clone();
        let action = action.clone();
        let user_agent = user_agent.clone();
        async move {
            fetch_json_once(
                get_http_client(),
                &url,
                &action,
                user_agent.as_deref(),
                BULK_DOWNLOAD_TIMEOUT,
            )
            .await
        }
    })
    .await
    .map_err(|e| {
        let message = format!("Could not load the {action} from the provider: {e}");
        e.context(message)
    })
}

/// One attempt at an Xtream API call, classified for `backoff`.
///
/// The body is read and decoded in two separate steps on purpose. reqwest
/// reports a body read that timed out as a decode error, so with `json()` a
/// stalled stream list looked like malformed JSON and was never retried.
/// Here every failure on the network is transient; a request that could not
/// be built and a body that does not decode are permanent. The stream lists
/// run to tens of megabytes, so decoding happens on the blocking pool.
async fn fetch_json_once<T: DeserializeOwned + Send + 'static>(
    client: &reqwest::Client,
    url: &str,
    action: &str,
    user_agent: Option<&str>,
    deadline: Duration,
) -> std::result::Result<T, backoff::Error<anyhow::Error>> {
    const SERVER: &str = "provider";
    let started = Instant::now();
    let request = client.get(url).timeout(deadline);
    let request = if let Some(ua) = user_agent {
        request.header(reqwest::header::USER_AGENT, ua)
    } else {
        request
    };

    // Connection failures and timeouts: transient. An address no request can
    // be built from never reached the network and fails the same way again.
    let response = request.send().await.map_err(|e| {
        let never_sent = e.is_builder();
        let err = download_error(e, SERVER, started, deadline);
        if never_sent {
            warn!("Xtream API {} not sent, giving up: {:#}", action, err);
            backoff::Error::permanent(err)
        } else {
            warn!("Xtream API {} failed, retrying: {:#}", action, err);
            backoff::Error::transient(err)
        }
    })?;

    let status = response.status();
    if !status.is_success() {
        let err = anyhow::anyhow!("The {SERVER} answered {status}");
        return Err(if is_retryable_status(status) {
            warn!("Xtream API {} returned status {}, retrying", action, status);
            backoff::Error::transient(err)
        } else {
            warn!(
                "Xtream API {} returned status {}, giving up",
                action, status
            );
            backoff::Error::permanent(err)
        });
    }

    let body = response.bytes().await.map_err(|e| {
        let err = download_error(e, SERVER, started, deadline);
        warn!("Failed to read {} response, retrying: {:#}", action, err);
        backoff::Error::transient(err)
    })?;

    // A body that does not decode as the expected JSON will not decode next
    // time either. That includes a refusal: a provider that turns a busy or
    // blocked line away answers the same way again, and every extra request
    // counts against its rate limit.
    let action_for_decode = action.to_string();
    tokio::task::spawn_blocking(move || {
        let body = gunzip_if_gzipped(&body).map_err(|e| {
            warn!(
                "Failed to decompress {} response ({}), giving up: {}",
                action_for_decode,
                describe_body(&body),
                e
            );
            anyhow::Error::new(e).context(format!(
                "The {SERVER} sent a damaged compressed answer instead of the {action_for_decode}"
            ))
        })?;
        serde_json::from_slice::<T>(&body).map_err(|e| {
            warn!(
                "Failed to parse {} response ({}), giving up: {}",
                action_for_decode,
                describe_body(&body),
                e
            );
            anyhow::Error::new(e)
                .context(UnreadableBody::of(&body).message(SERVER, &action_for_decode))
        })
    })
    .await
    .map_err(|e| backoff::Error::permanent(anyhow::Error::new(e)))?
    .map_err(backoff::Error::permanent)
}

/// The body itself, or its decompressed form when it starts with the gzip
/// magic bytes. reqwest decompresses an answer marked `Content-Encoding:
/// gzip`; some providers send gzip without saying so, and the stream lists
/// then reached the JSON decoder still compressed.
fn gunzip_if_gzipped(body: &[u8]) -> std::io::Result<std::borrow::Cow<'_, [u8]>> {
    if body.len() < 2 || body[0] != 0x1f || body[1] != 0x8b {
        return Ok(std::borrow::Cow::Borrowed(body));
    }
    let mut out = Vec::with_capacity(body.len() * 8);
    std::io::Read::read_to_end(&mut flate2::read::GzDecoder::new(body), &mut out)?;
    Ok(std::borrow::Cow::Owned(out))
}

/// What a 200 answer that is not the expected JSON looks like, so the
/// message can say something more useful than "could not be read".
#[derive(Debug, PartialEq)]
enum UnreadableBody {
    /// Nothing, or only whitespace.
    Empty,
    /// Not JSON at all: an HTML page, or a line of text such as a
    /// connection-limit notice.
    NotJson,
    /// The account envelope with `auth: 0`, which panels send instead of a
    /// list when they do not accept the credentials.
    Rejected,
    /// JSON, just not the shape asked for.
    WrongShape,
}

impl UnreadableBody {
    fn of(body: &[u8]) -> Self {
        let text = body
            .strip_prefix(b"\xEF\xBB\xBF")
            .unwrap_or(body)
            .trim_ascii();
        if text.is_empty() {
            return Self::Empty;
        }
        match serde_json::from_slice::<serde_json::Value>(text) {
            Err(_) => Self::NotJson,
            Ok(value) => {
                let auth = value.pointer("/user_info/auth");
                if auth.is_some_and(|a| a == 0 || a == "0") {
                    Self::Rejected
                } else {
                    Self::WrongShape
                }
            }
        }
    }

    fn message(&self, server: &str, action: &str) -> String {
        const BUSY_HINT: &str = "The account may be in use on another device or briefly \
            blocked; try again in a few minutes";
        match self {
            Self::Empty => {
                format!("The {server} sent an empty answer instead of the {action}. {BUSY_HINT}")
            }
            Self::NotJson => {
                format!("The {server} sent a web page instead of the {action}. {BUSY_HINT}")
            }
            Self::Rejected => format!("The {server} did not accept the username and password"),
            Self::WrongShape => format!("The {server} sent {action} that could not be read"),
        }
    }
}

/// A body for the log: its size and the start of it, on one line, with
/// credentials masked (a refusal page can echo the request URL).
fn describe_body(body: &[u8]) -> String {
    const SHOWN: usize = 120;
    if body.is_empty() {
        return "empty".to_string();
    }
    let text = String::from_utf8_lossy(&body[..body.len().min(SHOWN * 4)]);
    // Masked before it is cut, so a URL split at the cut cannot slip past.
    let one_line = mask_credentials(&text.split_whitespace().collect::<Vec<_>>().join(" "));
    let start: String = one_line.chars().take(SHOWN).collect();
    format!("{} bytes, starts with \"{}\"", body.len(), start)
}

/// The `player_api.php` URL for these credentials, with `extra` appended to
/// the query (`&action=...`). Username and password are percent-encoded the
/// same way as in the guide URL, so a password with `&` or `#` reaches the
/// panel as typed.
fn player_api_url(creds: &XtreamCredentials, extra: &str) -> String {
    format!(
        "{}/player_api.php?username={}&password={}{}",
        creds.server_url.trim_end_matches('/'),
        utf8_percent_encode(&creds.username, CREDENTIAL),
        utf8_percent_encode(&creds.password, CREDENTIAL),
        extra
    )
}

/// Fetch categories from Xtream API
/// Fetch one category list. `what` names it in the error the viewer reads
/// ("Could not load the live categories from the provider: ...").
async fn fetch_categories(
    creds: &XtreamCredentials,
    action: &str,
    what: &str,
    user_agent: Option<&str>,
) -> Result<Vec<XtreamCategory>> {
    let url = player_api_url(creds, &format!("&action={action}"));

    fetch_json_with_retry(&url, what, user_agent).await
}

/// Fetch the account information the panel holds for these credentials
///
/// Called with no `action`, `player_api.php` answers with the account envelope
/// rather than a stream list. This is a single attempt with no retry, unlike
/// the import calls: the only thing read from it is the expiry date shown in
/// settings, and a caller that cannot reach the panel falls back to the last
/// value it stored. Waiting through retries for a line of text is not a trade
/// worth making.
pub async fn fetch_user_info(
    creds: &XtreamCredentials,
    user_agent: Option<&str>,
) -> Result<XtreamUserInfo> {
    let url = player_api_url(creds, "");

    let request = get_http_client().get(&url);
    let request = if let Some(ua) = user_agent {
        request.header(reqwest::header::USER_AGENT, ua)
    } else {
        request
    };

    let response = request.send().await.context("Request failed")?;
    if !response.status().is_success() {
        return Err(anyhow::anyhow!("HTTP error: {}", response.status()));
    }

    let body = response.bytes().await.context("Request failed")?;
    let body = gunzip_if_gzipped(&body).context("Malformed account info")?;
    let parsed: XtreamUserInfoResponse =
        serde_json::from_slice(&body).context("Malformed account info")?;
    Ok(parsed.user_info)
}

/// Fetch live TV streams
async fn fetch_live_streams(
    creds: &XtreamCredentials,
    category_map: &std::collections::HashMap<String, (String, i32)>,
    user_agent: Option<&str>,
) -> Result<Vec<Channel>> {
    let url = player_api_url(creds, "&action=get_live_streams");

    let response: Vec<XtreamStream> =
        fetch_json_with_retry(&url, "live streams", user_agent).await?;
    Ok(convert_streams_to_channels(
        creds,
        response,
        "live",
        category_map,
    ))
}

/// Fetch VOD streams
async fn fetch_vod_streams(
    creds: &XtreamCredentials,
    category_map: &std::collections::HashMap<String, (String, i32)>,
    user_agent: Option<&str>,
) -> Result<Vec<Channel>> {
    let url = player_api_url(creds, "&action=get_vod_streams");

    let response: Vec<XtreamStream> =
        fetch_json_with_retry(&url, "VOD streams", user_agent).await?;
    Ok(convert_streams_to_channels(
        creds,
        response,
        "vod",
        category_map,
    ))
}

/// Fetch series
async fn fetch_series(
    creds: &XtreamCredentials,
    category_map: &std::collections::HashMap<String, (String, i32)>,
    user_agent: Option<&str>,
) -> Result<Vec<Channel>> {
    let url = player_api_url(creds, "&action=get_series");

    let response: Vec<XtreamStream> = fetch_json_with_retry(&url, "series", user_agent).await?;
    Ok(convert_streams_to_channels(
        creds,
        response,
        "series",
        category_map,
    ))
}

use crate::channel_domain::provider_epg_id;

/// Convert Xtream streams to our Channel format
fn convert_streams_to_channels(
    creds: &XtreamCredentials,
    streams: Vec<XtreamStream>,
    default_content_type: &str,
    category_map: &std::collections::HashMap<String, (String, i32)>,
) -> Vec<Channel> {
    streams
        .into_iter()
        .enumerate()
        .map(|(idx, stream)| {
            // Use stream_type from API if available, otherwise use default
            let content_type = match stream.stream_type.as_deref() {
                Some("live") => "live",
                Some("movie") => "vod",
                Some("series") => "series",
                _ => default_content_type,
            };

            let url = build_stream_url(
                creds,
                stream.stream_id,
                content_type,
                safe_container_extension(stream.container_extension.as_deref()),
            );

            // A live channel keeps the provider's own EPG id, the one its
            // xmltv.php uses, as sent.
            let epg_id = if content_type == "live" {
                provider_epg_id(stream.epg_channel_id.as_deref())
            } else {
                None
            };

            // Look up category name and order from category_id
            let (group_name, category_order) = stream
                .category_id
                .as_ref()
                .and_then(|id| category_map.get(id))
                .map(|(name, order)| (Some(name.clone()), *order))
                .unwrap_or((None, i32::MAX)); // Uncategorized items go last

            let created_at = provider_added_at(&stream);
            let rating = provider_rating(&stream);

            Channel {
                id: None,
                playlist_id: 0, // Will be set when inserting to database
                name: stream.name,
                url,
                logo: stream.stream_icon,
                group_name,
                epg_id,
                tvg_name: None,
                content_type: content_type.to_string(),
                is_favorite: false,
                sort_order: idx as i32,
                category_order,
                created_at,
                rating,
            }
        })
        .collect()
}

/// Constrain a provider-supplied container extension to something that cannot
/// rewrite the request path or query, falling back to the historical `mp4`.
fn safe_container_extension(ext: Option<&str>) -> &str {
    match ext {
        Some(e) if (1..=8).contains(&e.len()) && e.chars().all(|c| c.is_ascii_alphanumeric()) => e,
        _ => "mp4",
    }
}

/// Build stream URL for Xtream Codes.
///
/// The `series` arm is deliberately not given the extension: that URL is an id
/// carrier which `parseXtreamSeriesId` in MainScreen.tsx and
/// `extract_stream_key_from_url` in db/mutations.rs read the id back out of. It
/// is never handed to MPV; episodes get their own URLs from `Episode.container_extension`.
fn build_stream_url(
    creds: &XtreamCredentials,
    stream_id: i64,
    content_type: &str,
    container_extension: &str,
) -> String {
    let base_url = creds.server_url.trim_end_matches('/');
    let username = utf8_percent_encode(&creds.username, PATH_CREDENTIAL);
    let password = utf8_percent_encode(&creds.password, PATH_CREDENTIAL);

    match content_type {
        "live" => format!("{base_url}/live/{username}/{password}/{stream_id}.m3u8"),
        "vod" => {
            format!("{base_url}/movie/{username}/{password}/{stream_id}.{container_extension}")
        }
        "series" => format!("{base_url}/series/{username}/{password}/{stream_id}.mp4"),
        _ => format!("{base_url}/live/{username}/{password}/{stream_id}.m3u8"),
    }
}

/// Fetch series information (seasons and episodes)
pub async fn fetch_series_info(
    creds: &XtreamCredentials,
    series_id: i64,
    user_agent: Option<&str>,
) -> Result<SeriesInfo> {
    let url = player_api_url(
        creds,
        &format!("&action=get_series_info&series_id={series_id}"),
    );

    let mut info: SeriesInfo = fetch_json_with_retry(&url, "series info", user_agent).await?;
    info.normalize_seasons();
    info.normalize_extensions();
    Ok(info)
}

#[cfg(test)]
mod series_info_fetch_tests {
    use super::{fetch_series_info, XtreamCredentials};
    use crate::http::test_server::{respond, serve};

    #[tokio::test]
    async fn the_series_request_carries_the_chosen_user_agent() {
        let body = br#"{"seasons":[],"info":{"name":"Dark"},"episodes":{}}"#;
        let server = serve(vec![respond("200 OK", body)]).await;
        let creds = XtreamCredentials {
            server_url: server.base.clone(),
            username: "u".into(),
            password: "p".into(),
        };

        let info = fetch_series_info(&creds, 7, Some("TiviMate/4.7.0"))
            .await
            .unwrap();

        assert_eq!(info.info.name, "Dark");
        let request = server.first_request().to_ascii_lowercase();
        assert!(
            request.contains("user-agent: tivimate/4.7.0\r\n"),
            "{request}"
        );
    }
}

#[cfg(test)]
mod category_fetch_tests {
    use super::{fetch_xtream_channels_with_progress, ExpectedSections, XtreamCredentials};
    use crate::http::test_server::{respond, serve, Server};

    fn creds(server: &Server) -> XtreamCredentials {
        XtreamCredentials {
            server_url: server.base.clone(),
            username: "u".into(),
            password: "p".into(),
        }
    }

    #[tokio::test]
    async fn a_category_list_that_cannot_be_fetched_ends_the_fetch_at_once() {
        // Every request is refused. The first one is a category list, and
        // nothing is asked after it.
        let server = serve(vec![respond("403 Forbidden", b"")]).await;

        let err = fetch_xtream_channels_with_progress(
            &creds(&server),
            None,
            ExpectedSections::default(),
            |_| {},
        )
        .await
        .unwrap_err();

        assert!(
            err.to_string()
                .starts_with("Could not load the live categories from the provider: "),
            "{err}"
        );
        assert_eq!(server.connections(), 1);
    }

    #[tokio::test]
    async fn empty_category_lists_are_no_error() {
        // A panel without movies or series answers `[]`, which is a list.
        let server = serve(vec![respond("200 OK", b"[]")]).await;

        let channels = fetch_xtream_channels_with_progress(
            &creds(&server),
            None,
            ExpectedSections::default(),
            |_| {},
        )
        .await
        .unwrap();

        assert!(channels.is_empty());
        assert_eq!(
            server.connections(),
            6,
            "three category and three stream lists"
        );
    }
}

#[cfg(test)]
mod empty_section_tests {
    use super::{fetch_xtream_channels_with_progress, ExpectedSections, XtreamCredentials};
    use crate::http::test_server::{respond, serve, Server};

    fn creds(server: &Server) -> XtreamCredentials {
        XtreamCredentials {
            server_url: server.base.clone(),
            username: "u".into(),
            password: "p".into(),
        }
    }

    const LIVE: ExpectedSections = ExpectedSections {
        live: true,
        vod: false,
        series: false,
    };

    #[tokio::test]
    async fn an_expected_section_that_stays_empty_fails_the_fetch() {
        // Three category lists, then the live list answers `[]` twice.
        let server = serve(vec![respond("200 OK", b"[]")]).await;

        let err = fetch_xtream_channels_with_progress(&creds(&server), None, LIVE, |_| {})
            .await
            .unwrap_err();

        assert_eq!(
            err.to_string(),
            "The provider sent no live channels, though this profile has some. \
             Nothing was changed. Try refreshing again later."
        );
        assert_eq!(
            server.connections(),
            5,
            "three category lists and the live list twice, nothing after it"
        );
    }

    #[tokio::test]
    async fn an_expected_section_that_comes_back_on_the_second_ask_is_used() {
        let empty = respond("200 OK", b"[]");
        let server = serve(vec![
            empty.clone(),
            empty.clone(),
            empty.clone(),
            empty,
            respond("200 OK", br#"[{"name":"One","stream_id":1}]"#),
            respond("200 OK", b"[]"),
        ])
        .await;

        let channels = fetch_xtream_channels_with_progress(&creds(&server), None, LIVE, |_| {})
            .await
            .unwrap();

        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].name, "One");
        assert_eq!(server.connections(), 7, "the live list asked twice");
    }

    #[tokio::test]
    async fn a_section_the_profile_does_not_have_may_be_empty() {
        // Movies and series are not expected: their `[]` is asked for once.
        let empty = respond("200 OK", b"[]");
        let server = serve(vec![
            empty.clone(),
            empty.clone(),
            empty,
            respond("200 OK", br#"[{"name":"One","stream_id":1}]"#),
            respond("200 OK", b"[]"),
        ])
        .await;

        let channels = fetch_xtream_channels_with_progress(&creds(&server), None, LIVE, |_| {})
            .await
            .unwrap();

        assert_eq!(channels.len(), 1);
        assert_eq!(server.connections(), 6);
    }
}

#[cfg(test)]
mod series_decoration_tests {
    use super::SeriesInfo;

    fn decode(json: &str) -> SeriesInfo {
        let mut info: SeriesInfo = serde_json::from_str(json).unwrap();
        info.normalize_seasons();
        info.normalize_extensions();
        info
    }

    #[test]
    fn an_episode_needs_only_its_id_season_and_number() {
        let info = decode(r#"{"episodes":{"1":[{"id":"501","episode_num":1,"season":1}]}}"#);

        let episode = &info.episodes["1"][0];
        assert_eq!(
            (episode.id.as_str(), episode.episode_num, episode.season),
            ("501", 1, 1)
        );
        assert_eq!(episode.title, "");
        assert_eq!(episode.container_extension, "mp4");
        assert_eq!(episode.info.plot, None);
        assert_eq!(info.info.name, "");
        let seasons: Vec<&str> = info.seasons.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(seasons, ["Season 1"], "rebuilt from the episodes");
    }

    #[test]
    fn decoration_of_the_wrong_shape_counts_as_absent() {
        // PHP panels send `[]` for an empty object and `""` for an empty list
        // or number.
        let info = decode(
            r#"{
            "seasons":[{"name":null,"season_number":1,"episode_count":"","air_date":20221230,"cover":[]}],
            "info":{"name":"Show","backdrop_path":"","plot":["a"],"rating":{},"cover":"http://x/c.png"},
            "episodes":{"1":[{"id":501,"episode_num":"1","season":1,"title":null,"container_extension":null,"info":[]}]}
        }"#,
        );

        let season = &info.seasons[0];
        assert_eq!(season.name, "Season 1");
        assert_eq!(season.episode_count, 0);
        assert_eq!(season.air_date.as_deref(), Some("20221230"));
        assert_eq!(season.cover, None);
        assert_eq!(info.info.name, "Show");
        assert_eq!(info.info.cover.as_deref(), Some("http://x/c.png"));
        assert_eq!(info.info.backdrop_path, None);
        assert_eq!(info.info.plot, None);
        assert_eq!(info.info.rating, None);
        let episode = &info.episodes["1"][0];
        assert_eq!(episode.id, "501");
        assert_eq!(episode.title, "");
        assert_eq!(episode.container_extension, "mp4");
        assert_eq!(episode.info.movie_image, None);
    }

    #[test]
    fn decoration_that_is_there_is_read_as_before() {
        let info = decode(
            r#"{
            "seasons":[{"id":7,"name":"Specials","season_number":"0","episode_count":"3","cover":"http://x/s.png"}],
            "info":{"name":2024,"backdrop_path":["http://x/b.png"],"rating":8.5},
            "episodes":{"0":[{"id":"9","episode_num":1,"season":0,"title":7,"container_extension":"mkv",
                "info":{"plot":"p","duration":"00:42:00","rating":"8.5","releaseDate":"2022-12-30"}}]}
        }"#,
        );

        let season = &info.seasons[0];
        assert_eq!(
            (season.id.as_str(), season.name.as_str()),
            ("7", "Specials")
        );
        assert_eq!(season.episode_count, 3);
        assert_eq!(season.cover.as_deref(), Some("http://x/s.png"));
        assert_eq!(info.info.name, "2024");
        assert_eq!(info.info.rating.as_deref(), Some("8.5"));
        assert_eq!(
            info.info.backdrop_path.as_deref(),
            Some(&["http://x/b.png".to_string()][..])
        );
        let episode = &info.episodes["0"][0];
        assert_eq!(episode.title, "7");
        assert_eq!(episode.container_extension, "mkv");
        assert_eq!(episode.info.plot.as_deref(), Some("p"));
        assert_eq!(episode.info.duration.as_deref(), Some("00:42:00"));
        assert_eq!(episode.info.rating, Some(8.5));
        assert_eq!(episode.info.release_date.as_deref(), Some("2022-12-30"));
    }

    #[test]
    fn series_metadata_and_seasons_of_the_wrong_shape_keep_the_episodes() {
        let info = decode(
            r#"{"seasons":"","info":[],
            "episodes":{"2":[{"id":"1","episode_num":1,"season":2},{"id":"2","episode_num":2,"season":2}]}}"#,
        );

        assert_eq!(info.info.name, "");
        assert_eq!(info.episodes["2"].len(), 2);
        let seasons: Vec<(&str, i32)> = info
            .seasons
            .iter()
            .map(|s| (s.season_number.as_str(), s.episode_count))
            .collect();
        assert_eq!(seasons, [("2", 2)]);
    }

    #[test]
    fn episode_groups_sent_as_a_list_are_keyed_by_their_position() {
        // What PHP sends when the season numbers are 0, 1, ... in order.
        let info = decode(
            r#"{"episodes":[
                [{"id":"90","episode_num":1,"season":0}],
                [{"id":"11","episode_num":1,"season":1},{"id":"12","episode_num":2,"season":1}]
            ]}"#,
        );

        assert_eq!(info.episodes["0"].len(), 1);
        assert_eq!(info.episodes["1"].len(), 2);
        assert_eq!(info.episodes["1"][1].id, "12");
        let seasons: Vec<&str> = info
            .seasons
            .iter()
            .map(|s| s.season_number.as_str())
            .collect();
        assert_eq!(seasons, ["0", "1"]);
    }

    #[test]
    fn a_series_without_episodes_is_a_series_with_none() {
        for json in [
            r#"{"info":{"name":"Show"},"episodes":[]}"#,
            r#"{"info":{"name":"Show"},"episodes":{}}"#,
            r#"{"info":{"name":"Show"}}"#,
        ] {
            let info = decode(json);
            assert_eq!(info.info.name, "Show", "{json}");
            assert!(info.episodes.is_empty(), "{json}");
            assert!(info.seasons.is_empty(), "{json}");
        }
    }

    #[test]
    fn an_extension_that_could_rewrite_the_request_path_becomes_mp4() {
        let info = decode(
            r#"{"episodes":{"1":[{"id":"1","episode_num":1,"season":1,"container_extension":"mp4/../x"}]}}"#,
        );
        assert_eq!(info.episodes["1"][0].container_extension, "mp4");
    }

    #[test]
    fn an_episode_without_what_it_takes_to_play_it_is_still_refused() {
        for episode in [
            r#"{"episode_num":1,"season":1}"#,
            r#"{"id":"1","season":1}"#,
            r#"{"id":"1","episode_num":1}"#,
            r#"{"id":"1","episode_num":"","season":1}"#,
        ] {
            let json = format!(r#"{{"episodes":{{"1":[{episode}]}}}}"#);
            assert!(
                serde_json::from_str::<SeriesInfo>(&json).is_err(),
                "{episode}"
            );
        }
    }
}

#[cfg(test)]
mod lenient_scalar_tests {
    use super::{
        provider_added_at, provider_rating, Episode, Season, SeriesInfo, SeriesMetadata,
        XtreamCategory, XtreamStream,
    };

    // Each case below fails to parse against strict serde typing. They are the
    // shapes real Xtream panels have been observed to return.

    #[test]
    fn episode_accepts_ids_and_numbers_in_either_form() {
        let bare = r#"{"id":309556,"episode_num":3,"title":"Pilot","container_extension":"mp4","season":2,"info":{"rating":8.5}}"#;
        let ep: Episode = serde_json::from_str(bare).unwrap();
        assert_eq!(ep.id, "309556");
        assert_eq!(ep.episode_num, 3);
        assert_eq!(ep.season, 2);
        assert_eq!(ep.info.rating, Some(8.5));

        let quoted = r#"{"id":"309556","episode_num":"3","title":"Pilot","container_extension":"mp4","season":"2","info":{"rating":"8.5"}}"#;
        let ep: Episode = serde_json::from_str(quoted).unwrap();
        assert_eq!(ep.id, "309556");
        assert_eq!(ep.episode_num, 3);
        assert_eq!(ep.season, 2);
        assert_eq!(ep.info.rating, Some(8.5));
    }

    #[test]
    fn episode_accepts_numeric_title_and_whole_number_float() {
        let json = r#"{"id":"1","episode_num":3.0,"title":7,"container_extension":"mp4","season":1,"info":{}}"#;
        let ep: Episode = serde_json::from_str(json).unwrap();
        assert_eq!(ep.episode_num, 3);
        assert_eq!(ep.title, "7");
    }

    #[test]
    fn episode_rating_treats_missing_null_and_empty_string_as_absent() {
        for info in [r#"{}"#, r#"{"rating":null}"#, r#"{"rating":""}"#] {
            let json = format!(
                r#"{{"id":"1","episode_num":1,"title":"t","container_extension":"mp4","season":1,"info":{info}}}"#
            );
            let ep: Episode = serde_json::from_str(&json).unwrap();
            assert_eq!(ep.info.rating, None, "info was {info}");
        }
    }

    #[test]
    fn season_accepts_ids_and_episode_count_in_either_form() {
        let bare = r#"{"id":309556,"name":"Season 1","season_number":1,"episode_count":10}"#;
        let season: Season = serde_json::from_str(bare).unwrap();
        assert_eq!(season.id, "309556");
        assert_eq!(season.season_number, "1");
        assert_eq!(season.episode_count, 10);

        let quoted =
            r#"{"id":"309556","name":"Season 1","season_number":"1","episode_count":"10"}"#;
        let season: Season = serde_json::from_str(quoted).unwrap();
        assert_eq!(season.id, "309556");
        assert_eq!(season.season_number, "1");
        assert_eq!(season.episode_count, 10);
    }

    #[test]
    fn series_info_survives_seasons_without_an_id() {
        // Shape seen from a real panel: every season lacks `id`, episodes have one.
        // This used to fail the whole response, so the series showed no episodes.
        let json = r#"{
            "episodes": {"1": [{"id":"501","episode_num":1,"title":"E1","container_extension":"mkv","season":1,"info":{}}]},
            "info": {"name":"Show"},
            "seasons": [
                {"name":"Specials","season_number":0,"episode_count":"3","air_date":"2022-12-30"},
                {"name":"Season 1","season_number":"1","episode_count":"10"}
            ]
        }"#;
        let mut info: SeriesInfo = serde_json::from_str(json).unwrap();
        info.normalize_seasons();
        let ids: Vec<&str> = info.seasons.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["0", "1"]);
        assert_eq!(info.episodes["1"][0].id, "501");
    }

    #[test]
    fn normalize_seasons_keeps_ids_the_panel_sent() {
        let json = r#"{"episodes":{},"info":{"name":"Show"},"seasons":[
            {"id":77,"name":"Season 1","season_number":1,"episode_count":1},
            {"id":"","name":"Season 2","season_number":2,"episode_count":1}
        ]}"#;
        let mut info: SeriesInfo = serde_json::from_str(json).unwrap();
        info.normalize_seasons();
        assert_eq!(info.seasons[0].id, "77");
        assert_eq!(info.seasons[1].id, "2");
    }

    #[test]
    fn normalize_seasons_adds_a_season_for_each_uncovered_episode_group() {
        // Also seen from a real panel: an empty season list next to the episodes.
        let ep = |n: i32, s: i32| {
            format!(
                r#"{{"id":"{s}{n}","episode_num":{n},"title":"E{n}","container_extension":"mkv","season":{s},"info":{{}}}}"#
            )
        };
        let json = format!(
            r#"{{"episodes":{{"10":[{}],"2":[{},{}],"1":[{}]}},"info":{{"name":"Show"}},"seasons":[]}}"#,
            ep(1, 10),
            ep(1, 2),
            ep(2, 2),
            ep(1, 1)
        );
        let mut info: SeriesInfo = serde_json::from_str(&json).unwrap();
        info.normalize_seasons();
        let seasons: Vec<(&str, &str, i32)> = info
            .seasons
            .iter()
            .map(|s| (s.id.as_str(), s.season_number.as_str(), s.episode_count))
            .collect();
        assert_eq!(seasons, [("1", "1", 1), ("2", "2", 2), ("10", "10", 1)]);
        assert_eq!(info.seasons[1].name, "Season 2");
    }

    #[test]
    fn normalize_seasons_leaves_a_complete_list_in_the_panel_order() {
        let json = r#"{"episodes":{"1":[{"id":"9","episode_num":1,"title":"E1","container_extension":"mkv","season":1,"info":{}}]},
            "info":{"name":"Show"},
            "seasons":[
                {"id":"b","name":"Season 1","season_number":1,"episode_count":1},
                {"id":"a","name":"Specials","season_number":0,"episode_count":0}
            ]}"#;
        let mut info: SeriesInfo = serde_json::from_str(json).unwrap();
        info.normalize_seasons();
        let ids: Vec<&str> = info.seasons.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["b", "a"]);
    }

    #[test]
    fn series_metadata_accepts_numeric_rating_for_its_string_field() {
        let json = r#"{"name":"Show","rating":8.5}"#;
        let meta: SeriesMetadata = serde_json::from_str(json).unwrap();
        assert_eq!(meta.rating.as_deref(), Some("8.5"));

        let empty = r#"{"name":"Show","rating":""}"#;
        let meta: SeriesMetadata = serde_json::from_str(empty).unwrap();
        assert_eq!(meta.rating, None);
    }

    #[test]
    fn provider_rating_reads_numbers_and_strings_and_drops_no_rating() {
        let at = |json: &str| provider_rating(&serde_json::from_str::<XtreamStream>(json).unwrap());
        assert_eq!(
            at(r#"{"name":"M","stream_id":1,"rating":5.294}"#),
            Some(5.294)
        );
        assert_eq!(at(r#"{"name":"S","series_id":2,"rating":"7"}"#), Some(7.0));
        for json in [
            r#"{"name":"M","stream_id":1}"#,
            r#"{"name":"M","stream_id":1,"rating":""}"#,
            r#"{"name":"M","stream_id":1,"rating":0}"#,
            r#"{"name":"M","stream_id":1,"rating":"n/a"}"#,
            r#"{"name":"M","stream_id":1,"rating":42}"#,
        ] {
            assert_eq!(at(json), None, "{json}");
        }
    }

    #[test]
    fn provider_added_at_reads_added_or_last_modified() {
        let at =
            |json: &str| provider_added_at(&serde_json::from_str::<XtreamStream>(json).unwrap());

        // get_vod_streams: `added` as a string or a number
        assert_eq!(
            at(r#"{"name":"M","stream_id":1,"added":"1761072542"}"#).as_deref(),
            Some("2025-10-21 18:49:02")
        );
        assert_eq!(
            at(r#"{"name":"M","stream_id":1,"added":1761072542}"#).as_deref(),
            Some("2025-10-21 18:49:02")
        );
        // get_series: `last_modified`, with `"added": null` beside it
        assert_eq!(
            at(r#"{"name":"S","series_id":2,"added":null,"last_modified":"1761055910"}"#)
                .as_deref(),
            Some("2025-10-21 14:11:50")
        );
        // Missing, empty, zero or not a number: no date, the column default applies
        for json in [
            r#"{"name":"M","stream_id":1}"#,
            r#"{"name":"M","stream_id":1,"added":""}"#,
            r#"{"name":"M","stream_id":1,"added":"0"}"#,
            r#"{"name":"M","stream_id":1,"added":"soon"}"#,
        ] {
            assert_eq!(at(json), None, "{json}");
        }
    }

    #[test]
    fn stream_reads_artwork_from_cover_or_stream_icon() {
        // get_series returns `cover`; this silently yielded None before the alias,
        // so every series lost its artwork without any parse error.
        let series = r#"{"name":"Show","series_id":1,"cover":"http://x/cover.png"}"#;
        let s: XtreamStream = serde_json::from_str(series).unwrap();
        assert_eq!(s.stream_icon.as_deref(), Some("http://x/cover.png"));

        let live = r#"{"name":"Ch","stream_id":1,"stream_icon":"http://x/icon.png"}"#;
        let s: XtreamStream = serde_json::from_str(live).unwrap();
        assert_eq!(s.stream_icon.as_deref(), Some("http://x/icon.png"));
    }

    #[test]
    fn stream_accepts_quoted_ids_and_numeric_name() {
        let json = r#"{"num":"12","name":2024,"stream_id":"4567","stream_icon":null}"#;
        let s: XtreamStream = serde_json::from_str(json).unwrap();
        assert_eq!(s.name, "2024");
        assert_eq!(s.stream_id, 4567);
    }

    #[test]
    fn stream_list_survives_a_numeric_category_id() {
        // Panels with PHP's JSON_NUMERIC_CHECK emit every digit-only string as a
        // number. Decoding is done on the whole Vec, so one such row used to fail
        // the entire playlist import.
        let json = r#"[{"name":"A","stream_id":1,"category_id":"7"},
                       {"name":"B","stream_id":2,"category_id":7}]"#;
        let streams: Vec<XtreamStream> = serde_json::from_str(json).unwrap();
        assert_eq!(streams[0].category_id.as_deref(), Some("7"));
        assert_eq!(streams[1].category_id.as_deref(), Some("7"));
    }

    #[test]
    fn stream_category_id_is_none_when_absent_empty_or_null() {
        for json in [
            r#"{"name":"A","stream_id":1}"#,
            r#"{"name":"A","stream_id":1,"category_id":""}"#,
            r#"{"name":"A","stream_id":1,"category_id":null}"#,
        ] {
            let s: XtreamStream = serde_json::from_str(json).unwrap();
            assert_eq!(s.category_id, None, "unexpected category for {json}");
        }
    }

    #[test]
    fn category_accepts_a_numeric_id_and_name() {
        // A category literally named "2024" arrives as a number and used to
        // empty the whole category map.
        let json = r#"{"category_id":7,"category_name":2024}"#;
        let c: XtreamCategory = serde_json::from_str(json).unwrap();
        assert_eq!(c.category_id, "7");
        assert_eq!(c.category_name, "2024");
    }

    #[test]
    fn series_metadata_accepts_a_numeric_name() {
        // Shows called "1883", "24" or "1899" are real.
        let json = r#"{"name":1883}"#;
        let meta: SeriesMetadata = serde_json::from_str(json).unwrap();
        assert_eq!(meta.name, "1883");
    }

    #[test]
    fn out_of_range_integer_is_rejected_rather_than_silently_truncated() {
        let json = r#"{"id":"1","episode_num":3000000000,"title":"t","container_extension":"mp4","season":1,"info":{}}"#;
        let err = serde_json::from_str::<Episode>(json)
            .unwrap_err()
            .to_string();
        assert!(err.contains("i32"), "unexpected error: {err}");
    }
}

#[cfg(test)]
mod stream_url_tests {
    use super::{
        convert_streams_to_channels, safe_container_extension, XtreamCredentials, XtreamStream,
    };
    use std::collections::HashMap;

    fn creds() -> XtreamCredentials {
        XtreamCredentials {
            server_url: "http://provider.test".to_string(),
            username: "u".to_string(),
            password: "p".to_string(),
        }
    }

    fn url_for(json: &str, content_type: &str) -> String {
        let stream: XtreamStream = serde_json::from_str(json).unwrap();
        let channels =
            convert_streams_to_channels(&creds(), vec![stream], content_type, &HashMap::new());
        channels.into_iter().next().unwrap().url
    }

    #[test]
    fn vod_url_uses_the_container_extension_the_provider_reports() {
        let json = r#"{"name":"Film","stream_id":42,"container_extension":"mkv"}"#;
        assert_eq!(
            url_for(json, "vod"),
            "http://provider.test/movie/u/p/42.mkv"
        );
    }

    #[test]
    fn vod_url_falls_back_to_mp4_when_the_extension_is_unusable() {
        // Absent, empty and null must all reproduce the pre-fix behaviour
        // rather than emit a trailing dot.
        for json in [
            r#"{"name":"Film","stream_id":42}"#,
            r#"{"name":"Film","stream_id":42,"container_extension":""}"#,
            r#"{"name":"Film","stream_id":42,"container_extension":null}"#,
        ] {
            assert_eq!(
                url_for(json, "vod"),
                "http://provider.test/movie/u/p/42.mp4",
                "unexpected url for {json}"
            );
        }
    }

    #[test]
    fn live_url_ignores_the_container_extension() {
        let json = r#"{"name":"Ch","stream_id":42,"container_extension":"mkv"}"#;
        assert_eq!(
            url_for(json, "live"),
            "http://provider.test/live/u/p/42.m3u8"
        );
    }

    #[test]
    fn series_url_stays_mp4_because_it_is_an_id_carrier_not_a_stream() {
        // The frontend parses the series id out of this URL and never hands it
        // to MPV; episode URLs are built separately from Episode.container_extension.
        let json = r#"{"name":"Show","series_id":77,"container_extension":"mkv"}"#;
        assert_eq!(
            url_for(json, "series"),
            "http://provider.test/series/u/p/77.mp4"
        );
    }

    #[test]
    fn credentials_that_would_split_the_path_are_percent_encoded() {
        let creds = XtreamCredentials {
            server_url: "http://provider.test".to_string(),
            username: "me@mail.se".to_string(),
            password: "a/b?c#d e%f&g".to_string(),
        };
        let json = r#"{"name":"Ch","stream_id":42}"#;
        let stream: XtreamStream = serde_json::from_str(json).unwrap();
        let channels = convert_streams_to_channels(&creds, vec![stream], "live", &HashMap::new());
        assert_eq!(
            channels[0].url,
            "http://provider.test/live/me@mail.se/a%2Fb%3Fc%23d%20e%25f&g/42.m3u8"
        );
    }

    #[test]
    fn extension_that_could_rewrite_the_request_path_is_rejected() {
        for bad in [
            "mkv?token=x",
            "mp4/../../admin",
            "mp 4",
            "m$4",
            "",
            "toolongextension",
        ] {
            assert_eq!(
                safe_container_extension(Some(bad)),
                "mp4",
                "should have rejected {bad:?}"
            );
        }
        assert_eq!(safe_container_extension(None), "mp4");
    }

    #[test]
    fn ordinary_extensions_pass_through_in_any_case() {
        for good in ["mkv", "MKV", "m4v", "ts", "mp4"] {
            assert_eq!(safe_container_extension(Some(good)), good);
        }
    }
}

#[cfg(test)]
mod category_lookup_tests {
    use super::{convert_streams_to_channels, XtreamCredentials, XtreamStream};
    use std::collections::HashMap;

    #[test]
    fn a_numeric_category_id_still_resolves_its_group() {
        let creds = XtreamCredentials {
            server_url: "http://provider.test".to_string(),
            username: "u".to_string(),
            password: "p".to_string(),
        };
        let mut map = HashMap::new();
        map.insert("7".to_string(), ("Sport".to_string(), 3));

        let stream: XtreamStream =
            serde_json::from_str(r#"{"name":"Ch","stream_id":1,"category_id":7}"#).unwrap();
        let channel = convert_streams_to_channels(&creds, vec![stream], "live", &map)
            .into_iter()
            .next()
            .unwrap();

        assert_eq!(channel.group_name.as_deref(), Some("Sport"));
        assert_eq!(channel.category_order, 3);
    }
}

#[cfg(test)]
mod epg_id_tests {
    use super::{convert_streams_to_channels, XtreamCredentials, XtreamStream};
    use std::collections::HashMap;

    fn creds() -> XtreamCredentials {
        XtreamCredentials {
            server_url: "http://provider.test".to_string(),
            username: "u".to_string(),
            password: "p".to_string(),
        }
    }

    fn convert(json: &str, content_type: &str) -> Option<String> {
        let stream: XtreamStream = serde_json::from_str(json).unwrap();
        let channels =
            convert_streams_to_channels(&creds(), vec![stream], content_type, &HashMap::new());
        channels.into_iter().next().unwrap().epg_id
    }

    #[test]
    fn xtream_live_prefers_provider_epg_id() {
        let json = r#"{"name":"Kanal 5 HD SE","stream_id":1,"epg_channel_id":"kanal5.se"}"#;
        assert_eq!(convert(json, "live").as_deref(), Some("kanal5.se"));
    }

    #[test]
    fn xtream_live_without_a_provider_epg_id_has_none() {
        for json in [
            r#"{"name":"nickelodeon FHD SE","stream_id":6}"#,
            r#"{"name":"nickelodeon FHD SE","stream_id":6,"epg_channel_id":null}"#,
            r#"{"name":"nickelodeon FHD SE","stream_id":6,"epg_channel_id":""}"#,
            r#"{"name":"nickelodeon FHD SE","stream_id":6,"epg_channel_id":"  "}"#,
        ] {
            assert_eq!(convert(json, "live"), None, "{json}");
        }
    }

    #[test]
    fn a_provider_id_without_a_country_suffix_is_kept() {
        let json = r#"{"name":"BBC One","stream_id":2,"epg_channel_id":"bbc1.uk"}"#;
        assert_eq!(convert(json, "live").as_deref(), Some("bbc1.uk"));
    }

    #[test]
    fn an_empty_or_missing_provider_id_leaves_epg_id_unset() {
        assert_eq!(
            convert(
                r#"{"name":"BBC One","stream_id":3,"epg_channel_id":""}"#,
                "live"
            ),
            None
        );
        assert_eq!(convert(r#"{"name":"BBC One","stream_id":4}"#, "live"), None);
    }

    #[test]
    fn xtream_vod_has_no_epg_id() {
        let json = r#"{"name":"Some Movie","stream_id":5,"epg_channel_id":"movie.id"}"#;
        assert_eq!(convert(json, "vod"), None);
        assert_eq!(convert(json, "series"), None);
    }
}

#[cfg(test)]
mod retry_tests {
    use super::{create_backoff, fetch_json_with_retry, is_retryable_status};
    use crate::http::test_server::{respond, serve};
    use backoff::backoff::Backoff;
    use reqwest::StatusCode;
    use std::time::Duration;

    #[test]
    fn server_errors_and_throttling_are_retried() {
        assert!(is_retryable_status(StatusCode::INTERNAL_SERVER_ERROR));
        assert!(is_retryable_status(StatusCode::BAD_GATEWAY));
        assert!(is_retryable_status(StatusCode::SERVICE_UNAVAILABLE));
        assert!(is_retryable_status(StatusCode::GATEWAY_TIMEOUT));
        assert!(is_retryable_status(StatusCode::TOO_MANY_REQUESTS));
        assert!(is_retryable_status(StatusCode::REQUEST_TIMEOUT));
    }

    #[test]
    fn client_errors_fail_immediately() {
        // A wrong password used to take 60 seconds of retries to surface.
        assert!(!is_retryable_status(StatusCode::UNAUTHORIZED));
        assert!(!is_retryable_status(StatusCode::FORBIDDEN));
        assert!(!is_retryable_status(StatusCode::NOT_FOUND));
        assert!(!is_retryable_status(StatusCode::BAD_REQUEST));
    }

    #[test]
    fn a_call_waits_twice_and_then_gives_up() {
        let mut backoff = create_backoff();

        // About 0.5 s and 1 s; the crate spreads each wait by half of it
        let first = backoff.next_backoff().unwrap();
        let second = backoff.next_backoff().unwrap();
        assert!((250..=750).contains(&first.as_millis()), "{first:?}");
        assert!((500..=1500).contains(&second.as_millis()), "{second:?}");
        assert_eq!(backoff.next_backoff(), None);

        // `retry` resets the policy before it starts
        backoff.reset();
        assert!(backoff.next_backoff().is_some());
        assert!(backoff.next_backoff().is_some());
        assert_eq!(backoff.next_backoff(), None);
    }

    #[test]
    fn no_attempt_starts_after_a_minute() {
        // Two silent stalls of 30 s each
        let mut backoff = create_backoff();
        assert!(backoff.next_backoff().is_some());
        backoff.waits.start_time -= Duration::from_secs(60);
        assert_eq!(backoff.next_backoff(), None);
    }

    #[tokio::test]
    async fn a_failing_call_sends_three_requests_at_most() {
        // The two real waits of the policy, for both calls at the same time
        let error = || respond("500 Internal Server Error", b"");
        let down = serve(vec![error()]).await;
        let hiccup = serve(vec![error(), error(), respond("200 OK", b"[1,2]")]).await;

        let (failed, recovered) = tokio::join!(
            fetch_json_with_retry::<Vec<u32>>(&down.base, "live streams", None),
            fetch_json_with_retry::<Vec<u32>>(&hiccup.base, "live streams", None),
        );

        assert_eq!(
            failed.unwrap_err().to_string(),
            "Could not load the live streams from the provider: \
             The provider answered 500 Internal Server Error"
        );
        assert_eq!(down.connections(), 3);
        assert_eq!(recovered.unwrap(), vec![1, 2]);
        assert_eq!(hiccup.connections(), 3);
    }
}

#[cfg(test)]
mod user_info_tests {
    use super::XtreamUserInfoResponse;

    #[tokio::test]
    async fn account_info_sent_as_unmarked_gzip_is_read() {
        use crate::http::test_server::{respond, serve};
        use std::io::Write;
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder
            .write_all(br#"{"user_info":{"exp_date":"1773532800"}}"#)
            .unwrap();
        let server = serve(vec![respond("200 OK", &encoder.finish().unwrap())]).await;
        let creds = super::XtreamCredentials {
            server_url: server.base.clone(),
            username: "u".into(),
            password: "p".into(),
        };
        let info = super::fetch_user_info(&creds, None).await.unwrap();
        assert_eq!(info.exp_date.as_deref(), Some("1773532800"));
    }

    #[test]
    fn an_expiry_sent_as_a_string_is_read() {
        let json = r#"{"user_info":{"username":"u","status":"Active","exp_date":"1773532800"}}"#;
        let parsed: XtreamUserInfoResponse = serde_json::from_str(json).expect("should decode");
        assert_eq!(parsed.user_info.exp_date.as_deref(), Some("1773532800"));
    }

    #[test]
    fn an_expiry_sent_as_a_number_is_read_the_same_way() {
        // Panels running JSON_NUMERIC_CHECK send every digit-only string as a
        // JSON number, so both shapes arrive in the wild.
        let json = r#"{"user_info":{"username":"u","status":"Active","exp_date":1773532800}}"#;
        let parsed: XtreamUserInfoResponse = serde_json::from_str(json).expect("should decode");
        assert_eq!(parsed.user_info.exp_date.as_deref(), Some("1773532800"));
    }

    #[test]
    fn a_null_expiry_decodes_as_absent() {
        let json = r#"{"user_info":{"username":"u","exp_date":null}}"#;
        let parsed: XtreamUserInfoResponse = serde_json::from_str(json).expect("should decode");
        assert!(parsed.user_info.exp_date.is_none());
    }

    #[test]
    fn a_missing_expiry_field_decodes_as_absent() {
        let json = r#"{"user_info":{"username":"u"}}"#;
        let parsed: XtreamUserInfoResponse = serde_json::from_str(json).expect("should decode");
        assert!(parsed.user_info.exp_date.is_none());
    }

    #[test]
    fn a_response_without_user_info_is_refused() {
        // A wrong username or password answers {"user_info":{"auth":0}} or a
        // bare error object; nothing to show either way.
        let json = r#"{"error":"unauthorized"}"#;
        assert!(serde_json::from_str::<XtreamUserInfoResponse>(json).is_err());
    }
}

#[cfg(test)]
mod body_description_tests {
    use super::describe_body;

    #[test]
    fn names_the_size_and_quotes_the_start() {
        assert_eq!(
            describe_body(b"<html>\n  <title>Login</title>"),
            r#"29 bytes, starts with "<html> <title>Login</title>""#
        );
    }

    #[test]
    fn masks_a_url_that_the_cut_would_split() {
        let mut body = vec![b'x'; 100];
        body.extend(b" http://p.example/live/alice/s3cret/1.ts");
        let described = describe_body(&body);
        assert!(!described.contains("s3cret"), "{described}");
        assert!(!described.contains("alice"), "{described}");
    }

    #[test]
    fn says_empty_for_an_empty_body() {
        assert_eq!(describe_body(b""), "empty");
    }

    #[test]
    fn cuts_long_bodies_and_masks_credentials() {
        let mut body =
            b"Redirect to http://p.example/live/alice/s3cret/1.ts?username=alice&password=s3cret "
                .to_vec();
        body.extend(std::iter::repeat_n(b'x', 500));
        let described = describe_body(&body);
        assert!(
            described.starts_with("583 bytes, starts with \""),
            "{described}"
        );
        assert!(!described.contains("s3cret"), "{described}");
        assert!(!described.contains("alice"), "{described}");
        // 120 characters of body at most, plus the quotes and the prefix
        assert!(described.len() < 160, "{described}");
    }
}

#[cfg(test)]
mod json_fetch_tests {
    use super::fetch_json_once;
    use crate::http::build_client;
    use crate::http::test_server::{head, respond, serve, Step};
    use std::time::Duration;

    async fn attempt(scripts: Vec<Vec<Step>>) -> Result<Vec<u32>, backoff::Error<anyhow::Error>> {
        let server = serve(scripts).await;
        // One second stands for a minute, as in the http tests
        let client = build_client(Duration::from_millis(500), Duration::from_millis(500));
        fetch_json_once::<Vec<u32>>(
            &client,
            &format!("{}/player_api.php?action=get_live_streams", server.base),
            "live streams",
            None,
            Duration::from_secs(10),
        )
        .await
    }

    fn gzip(bytes: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(bytes).unwrap();
        encoder.finish().unwrap()
    }

    #[tokio::test]
    async fn a_list_marked_content_encoding_gzip_is_decompressed() {
        let body = gzip(b"[1,2,3]");
        let mut steps = vec![Step::Write(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )
            .into_bytes(),
        )];
        steps.push(Step::Write(body));
        assert_eq!(attempt(vec![steps]).await.unwrap(), vec![1, 2, 3]);
    }

    #[tokio::test]
    async fn an_unmarked_gzip_list_is_decompressed_too() {
        // The provider of the 2026-10-08 refresh failure sent gzip (1f 8b ...)
        // that reached the JSON decoder as is.
        assert_eq!(
            attempt(vec![respond("200 OK", &gzip(b"[4,5]"))])
                .await
                .unwrap(),
            vec![4, 5]
        );
    }

    #[tokio::test]
    async fn a_damaged_gzip_body_says_so_and_is_not_retried() {
        match attempt(vec![respond("200 OK", b"\x1f\x8b\x08\x00garbage")]).await {
            Err(backoff::Error::Permanent(err)) => assert_eq!(
                err.to_string(),
                "The provider sent a damaged compressed answer instead of the live streams"
            ),
            other => panic!("expected a permanent error, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_stream_list_that_stalls_mid_body_is_retried() {
        // reqwest calls this a decode error; it used to end the import
        let result = attempt(vec![vec![
            head("200 OK", 1000),
            Step::Write(b"[1,2,".to_vec()),
            Step::Hang,
        ]])
        .await;
        match result {
            Err(backoff::Error::Transient { err, .. }) => {
                assert_eq!(err.to_string(), "The provider stopped sending data")
            }
            other => panic!("expected a transient error, got {other:?}"),
        }
    }

    /// The permanent error's message for a 200 answer carrying `body`.
    async fn unreadable(body: &[u8]) -> String {
        match attempt(vec![respond("200 OK", body)]).await {
            Err(backoff::Error::Permanent(err)) => err.to_string(),
            other => panic!("expected a permanent error, got {other:?}"),
        }
    }

    const BUSY_HINT: &str =
        "The account may be in use on another device or briefly blocked; try again in a few minutes";

    #[tokio::test]
    async fn a_web_page_instead_of_json_says_so_and_is_not_retried() {
        // Not retried: a provider that refuses a busy line answers the same
        // way again, and more requests only risk its rate limit.
        assert_eq!(
            unreadable(b"<html>Login</html>").await,
            format!("The provider sent a web page instead of the live streams. {BUSY_HINT}")
        );
    }

    #[tokio::test]
    async fn plain_text_instead_of_json_says_so() {
        assert_eq!(
            unreadable(b"Max connections reached").await,
            format!("The provider sent a web page instead of the live streams. {BUSY_HINT}")
        );
    }

    #[tokio::test]
    async fn an_empty_answer_says_so() {
        assert_eq!(
            unreadable(b"  \r\n").await,
            format!("The provider sent an empty answer instead of the live streams. {BUSY_HINT}")
        );
    }

    #[tokio::test]
    async fn a_rejected_login_envelope_says_the_credentials_were_refused() {
        assert_eq!(
            unreadable(br#"{"user_info":{"auth":0}}"#).await,
            "The provider did not accept the username and password"
        );
    }

    #[tokio::test]
    async fn json_of_the_wrong_shape_keeps_the_generic_message() {
        assert_eq!(
            unreadable(br#"{"unexpected":true}"#).await,
            "The provider sent live streams that could not be read"
        );
    }

    #[tokio::test]
    async fn statuses_keep_their_classification() {
        assert!(matches!(
            attempt(vec![respond("503 Service Unavailable", b"")]).await,
            Err(backoff::Error::Transient { .. })
        ));
        assert!(matches!(
            attempt(vec![respond("403 Forbidden", b"")]).await,
            Err(backoff::Error::Permanent(_))
        ));
    }

    #[tokio::test]
    async fn an_address_no_request_can_be_built_from_is_not_retried() {
        // No server: the request never reaches the network, so a second
        // attempt cannot go differently.
        let client = build_client(Duration::from_millis(500), Duration::from_millis(500));
        let err = fetch_json_once::<Vec<u32>>(
            &client,
            "host:8080/player_api.php?username=john&password=secret",
            "live streams",
            None,
            Duration::from_secs(10),
        )
        .await
        .unwrap_err();

        let backoff::Error::Permanent(err) = err else {
            panic!("expected a permanent error, got {err:?}");
        };
        assert_eq!(
            err.to_string(),
            "The address of the provider is not a web address"
        );
    }

    #[tokio::test]
    async fn a_complete_list_decodes() {
        assert_eq!(
            attempt(vec![respond("200 OK", b"[1,2,3]")]).await.unwrap(),
            vec![1, 2, 3]
        );
    }
}

#[cfg(test)]
mod player_api_url_tests {
    use super::{player_api_url, XtreamCredentials};

    fn creds(username: &str, password: &str) -> XtreamCredentials {
        XtreamCredentials {
            server_url: "http://provider.test:8080/".to_string(),
            username: username.to_string(),
            password: password.to_string(),
        }
    }

    #[test]
    fn credentials_with_query_characters_are_percent_encoded() {
        assert_eq!(
            player_api_url(&creds("me@mail.se", "a&b#c d"), "&action=get_live_streams"),
            "http://provider.test:8080/player_api.php?username=me%40mail.se&password=a%26b%23c%20d&action=get_live_streams"
        );
    }

    #[test]
    fn plain_credentials_are_sent_as_typed() {
        assert_eq!(
            player_api_url(&creds("user-1", "pass_2.x~"), ""),
            "http://provider.test:8080/player_api.php?username=user-1&password=pass_2.x~"
        );
    }
}

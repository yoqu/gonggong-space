//! Mutual-HMAC challenge-response authentication and per-direction authenticated framing for loopback control IPC.

use crate::control::{CONTROL_PROTOCOL_VERSION, DaemonOrigin, MAX_FRAME_LEN};
use aws_lc_rs::{hmac, rand};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerHelloMeta {
    pub protocol: u32,
    pub version: String,
    pub instance_id: String,
    pub origin: DaemonOrigin,
    pub install_id: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error("control protocol mismatch: client={client}, server={server}")]
    IncompatibleProtocol { client: u32, server: u32 },
    #[error("control instance mismatch: expected={expected}, actual={actual}")]
    InstanceMismatch { expected: String, actual: String },
    #[error("control authentication failed")]
    BadMac,
    #[error("control frame sequence mismatch: expected={expected}, got={got}")]
    BadSeq { expected: u64, got: u64 },
    #[error("control frame too large: {0} bytes")]
    FrameTooLarge(usize),
    #[error("invalid control secret")]
    InvalidSecret,
    #[error("control i/o error: {0}")]
    Io(#[from] std::io::Error),
    #[error("malformed control message: {0}")]
    Json(#[from] serde_json::Error),
    #[error("malformed control payload encoding")]
    Base64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientHello {
    protocol: u32,
    client_nonce: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerHello {
    ok: bool,
    protocol: u32,
    version: String,
    instance_id: String,
    origin: DaemonOrigin,
    install_id: Option<String>,
    server_nonce: String,
    server_mac: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientAuth {
    client_mac: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthFrame {
    seq: u64,
    payload: String,
    mac: String,
}

pub struct SessionKeys {
    send_key: hmac::Key,
    recv_key: hmac::Key,
    send_seq: u64,
    recv_seq: u64,
}

impl SessionKeys {
    #[cfg(test)]
    pub(crate) fn bump_send_seq_for_test(&mut self) {
        self.send_seq += 1;
    }

    #[cfg(test)]
    pub(crate) fn swap_send_key_for_test(&mut self) {
        std::mem::swap(&mut self.send_key, &mut self.recv_key);
    }
}

pub fn random_bytes_32() -> Result<[u8; 32], AuthError> {
    let mut buf = [0u8; 32];
    rand::fill(&mut buf).map_err(|_| AuthError::InvalidSecret)?;
    Ok(buf)
}

pub fn encode_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn decode_hex_fixed_32(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 || !hex.is_ascii() {
        return None;
    }
    let mut out = [0u8; 32];
    for (slot, pair) in out.iter_mut().zip(hex.as_bytes().chunks_exact(2)) {
        let hi = hex_nibble(pair[0])?;
        let lo = hex_nibble(pair[1])?;
        *slot = (hi << 4) | lo;
    }
    Some(out)
}

pub fn decode_hex_32(hex: &str) -> Result<[u8; 32], AuthError> {
    decode_hex_fixed_32(hex).ok_or(AuthError::InvalidSecret)
}

fn serialized_parts(parts: &[&[u8]]) -> Vec<u8> {
    let total: usize = parts.iter().map(|p| 4 + p.len()).sum();
    let mut buf = Vec::with_capacity(total);
    for p in parts {
        buf.extend_from_slice(&(p.len() as u32).to_be_bytes());
        buf.extend_from_slice(p);
    }
    buf
}

fn sign_parts_hex(key: &hmac::Key, parts: &[&[u8]]) -> String {
    let tag = hmac::sign(key, &serialized_parts(parts));
    encode_hex(tag.as_ref())
}

fn verify_parts_hex(key: &hmac::Key, parts: &[&[u8]], got_hex: &str) -> Result<(), AuthError> {
    let got = decode_hex_fixed_32(got_hex).ok_or(AuthError::BadMac)?;
    hmac::verify(key, &serialized_parts(parts), &got).map_err(|_| AuthError::BadMac)
}

fn origin_tag(origin: DaemonOrigin) -> u8 {
    match origin {
        DaemonOrigin::Unknown => 0,
        DaemonOrigin::DesktopManaged => 1,
        DaemonOrigin::CliRun => 2,
        DaemonOrigin::CliService => 3,
    }
}

fn handshake_transcript(label: &[u8], nonce_a: &str, nonce_b: &str, meta: &ServerHelloMeta) -> Vec<u8> {
    let proto_bytes = meta.protocol.to_be_bytes();
    let origin = [origin_tag(meta.origin)];
    let has_install = [meta.install_id.is_some() as u8];
    let install_bytes = meta.install_id.as_deref().unwrap_or("").as_bytes();
    serialized_parts(&[
        label,
        nonce_a.as_bytes(),
        nonce_b.as_bytes(),
        meta.instance_id.as_bytes(),
        &proto_bytes,
        meta.version.as_bytes(),
        &origin,
        &has_install,
        install_bytes,
    ])
}

fn sign_transcript_hex(key: &hmac::Key, label: &[u8], nonce_a: &str, nonce_b: &str, meta: &ServerHelloMeta) -> String {
    encode_hex(hmac::sign(key, &handshake_transcript(label, nonce_a, nonce_b, meta)).as_ref())
}

fn verify_transcript_hex(
    key: &hmac::Key,
    label: &[u8],
    nonce_a: &str,
    nonce_b: &str,
    meta: &ServerHelloMeta,
    got_hex: &str,
) -> Result<(), AuthError> {
    let got = decode_hex_fixed_32(got_hex).ok_or(AuthError::BadMac)?;
    hmac::verify(key, &handshake_transcript(label, nonce_a, nonce_b, meta), &got).map_err(|_| AuthError::BadMac)
}

fn derive_dir_key(
    secret: &[u8; 32],
    label: &[u8],
    client_nonce: &str,
    server_nonce: &str,
    meta: &ServerHelloMeta,
) -> hmac::Key {
    let master = hmac::Key::new(hmac::HMAC_SHA256, secret);
    let derived = hmac::sign(&master, &handshake_transcript(label, client_nonce, server_nonce, meta));
    hmac::Key::new(hmac::HMAC_SHA256, derived.as_ref())
}

async fn write_raw<W: AsyncWrite + Unpin>(io: &mut W, payload: &[u8]) -> Result<(), AuthError> {
    if payload.len() > MAX_FRAME_LEN {
        return Err(AuthError::FrameTooLarge(payload.len()));
    }
    io.write_all(&(payload.len() as u32).to_be_bytes()).await?;
    io.write_all(payload).await?;
    io.flush().await?;
    Ok(())
}

async fn read_raw<R: AsyncRead + Unpin>(io: &mut R) -> Result<Vec<u8>, AuthError> {
    let mut len_buf = [0u8; 4];
    io.read_exact(&mut len_buf).await?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len > MAX_FRAME_LEN {
        return Err(AuthError::FrameTooLarge(len));
    }
    let mut buf = vec![0u8; len];
    io.read_exact(&mut buf).await?;
    Ok(buf)
}

pub async fn server_handshake<S>(
    stream: &mut S,
    secret: &[u8; 32],
    meta: &ServerHelloMeta,
) -> Result<SessionKeys, AuthError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let raw_hello = read_raw(stream).await?;
    let client_hello: ClientHello = serde_json::from_slice(&raw_hello)?;
    if client_hello.protocol != meta.protocol {
        let reject = ServerHello {
            ok: false,
            protocol: meta.protocol,
            version: meta.version.clone(),
            instance_id: String::new(),
            origin: meta.origin,
            install_id: None,
            server_nonce: String::new(),
            server_mac: String::new(),
        };
        let _ = write_raw(stream, &serde_json::to_vec(&reject)?).await;
        return Err(AuthError::IncompatibleProtocol { client: client_hello.protocol, server: meta.protocol });
    }
    let server_nonce = encode_hex(&random_bytes_32()?);
    let master = hmac::Key::new(hmac::HMAC_SHA256, secret);
    let server_mac = sign_transcript_hex(&master, b"s-hello", &client_hello.client_nonce, &server_nonce, meta);
    let hello = ServerHello {
        ok: true,
        protocol: meta.protocol,
        version: meta.version.clone(),
        instance_id: meta.instance_id.clone(),
        origin: meta.origin,
        install_id: meta.install_id.clone(),
        server_nonce: server_nonce.clone(),
        server_mac,
    };
    write_raw(stream, &serde_json::to_vec(&hello)?).await?;

    let raw_auth = read_raw(stream).await?;
    let client_auth: ClientAuth = serde_json::from_slice(&raw_auth)?;
    verify_transcript_hex(&master, b"c-auth", &server_nonce, &client_hello.client_nonce, meta, &client_auth.client_mac)?;

    let recv_key = derive_dir_key(secret, b"c2s", &client_hello.client_nonce, &server_nonce, meta);
    let send_key = derive_dir_key(secret, b"s2c", &client_hello.client_nonce, &server_nonce, meta);
    Ok(SessionKeys { send_key, recv_key, send_seq: 1, recv_seq: 1 })
}

pub async fn client_handshake<S>(
    stream: &mut S,
    secret: &[u8; 32],
    expected_instance_id: Option<&str>,
    client_protocol: u32,
) -> Result<(SessionKeys, ServerHelloMeta), AuthError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let client_nonce = encode_hex(&random_bytes_32()?);
    let hello_req = ClientHello { protocol: client_protocol, client_nonce: client_nonce.clone() };
    write_raw(stream, &serde_json::to_vec(&hello_req)?).await?;

    let raw_hello = read_raw(stream).await?;
    let server_hello: ServerHello = serde_json::from_slice(&raw_hello)?;
    if !server_hello.ok || server_hello.protocol != client_protocol {
        return Err(AuthError::IncompatibleProtocol { client: client_protocol, server: server_hello.protocol });
    }
    if let Some(expected) = expected_instance_id
        && server_hello.instance_id != expected
    {
        return Err(AuthError::InstanceMismatch {
            expected: expected.to_string(),
            actual: server_hello.instance_id,
        });
    }

    let meta = ServerHelloMeta {
        protocol: server_hello.protocol,
        version: server_hello.version,
        instance_id: server_hello.instance_id,
        origin: server_hello.origin,
        install_id: server_hello.install_id,
    };
    let master = hmac::Key::new(hmac::HMAC_SHA256, secret);
    verify_transcript_hex(&master, b"s-hello", &client_nonce, &server_hello.server_nonce, &meta, &server_hello.server_mac)?;

    let client_mac = sign_transcript_hex(&master, b"c-auth", &server_hello.server_nonce, &client_nonce, &meta);
    write_raw(stream, &serde_json::to_vec(&ClientAuth { client_mac })?).await?;
    let send_key = derive_dir_key(secret, b"c2s", &client_nonce, &server_hello.server_nonce, &meta);
    let recv_key = derive_dir_key(secret, b"s2c", &client_nonce, &server_hello.server_nonce, &meta);
    Ok((SessionKeys { send_key, recv_key, send_seq: 1, recv_seq: 1 }, meta))
}

pub async fn write_frame<W: AsyncWrite + Unpin>(
    stream: &mut W,
    keys: &mut SessionKeys,
    payload: &[u8],
) -> Result<(), AuthError> {
    let seq = keys.send_seq;
    keys.send_seq = keys.send_seq.checked_add(1).ok_or(AuthError::BadSeq { expected: seq, got: 0 })?;
    let mac = sign_parts_hex(&keys.send_key, &[&seq.to_be_bytes(), payload]);
    let frame = AuthFrame { seq, payload: B64.encode(payload), mac };
    write_raw(stream, &serde_json::to_vec(&frame)?).await
}

pub async fn read_frame<R: AsyncRead + Unpin>(stream: &mut R, keys: &mut SessionKeys) -> Result<Vec<u8>, AuthError> {
    let raw = read_raw(stream).await?;
    let frame: AuthFrame = serde_json::from_slice(&raw)?;
    if frame.seq != keys.recv_seq {
        return Err(AuthError::BadSeq { expected: keys.recv_seq, got: frame.seq });
    }
    let payload = B64.decode(&frame.payload).map_err(|_| AuthError::Base64)?;
    verify_parts_hex(&keys.recv_key, &[&frame.seq.to_be_bytes(), &payload], &frame.mac)?;
    keys.recv_seq += 1;
    Ok(payload)
}

pub async fn write_json<W: AsyncWrite + Unpin, T: Serialize>(
    stream: &mut W,
    keys: &mut SessionKeys,
    value: &T,
) -> Result<(), AuthError> {
    let bytes = serde_json::to_vec(value)?;
    write_frame(stream, keys, &bytes).await
}

pub async fn read_json<R: AsyncRead + Unpin, T: for<'de> Deserialize<'de>>(
    stream: &mut R,
    keys: &mut SessionKeys,
) -> Result<T, AuthError> {
    let bytes = read_frame(stream, keys).await?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn default_client_protocol() -> u32 {
    CONTROL_PROTOCOL_VERSION
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::{CONTROL_PROTOCOL_VERSION, DaemonOrigin};
    use tokio::io::duplex;

    fn meta() -> ServerHelloMeta {
        ServerHelloMeta {
            protocol: CONTROL_PROTOCOL_VERSION,
            version: "0.4.39".into(),
            instance_id: "inst-1".into(),
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("install-1".into()),
        }
    }

    #[tokio::test]
    async fn mutual_hmac_challenge_response_and_session_macs_succeed() {
        let (mut c_stream, mut s_stream) = duplex(8192);
        let secret = [7u8; 32];
        let server_meta = meta();
        let expected_inst = "inst-1".to_string();

        let (c_res, s_res) = tokio::join!(
            client_handshake(&mut c_stream, &secret, Some(&expected_inst), CONTROL_PROTOCOL_VERSION),
            server_handshake(&mut s_stream, &secret, &server_meta),
        );
        let (mut client, _) = c_res.expect("client auth succeeds");
        let mut server = s_res.expect("server auth succeeds");

        write_frame(&mut c_stream, &mut client, b"ping-1").await.unwrap();
        let got = read_frame(&mut s_stream, &mut server).await.unwrap();
        assert_eq!(got, b"ping-1");

        write_frame(&mut s_stream, &mut server, b"pong-1").await.unwrap();
        let got = read_frame(&mut c_stream, &mut client).await.unwrap();
        assert_eq!(got, b"pong-1");
    }

    #[tokio::test]
    async fn wrong_secret_is_rejected() {
        let (mut c_stream, mut s_stream) = duplex(8192);
        let server_meta = meta();
        let (c_res, s_res) = tokio::join!(
            async move {
                let res = client_handshake(&mut c_stream, &[1u8; 32], Some("inst-1"), CONTROL_PROTOCOL_VERSION).await;
                drop(c_stream);
                res
            },
            async move {
                let res = server_handshake(&mut s_stream, &[2u8; 32], &server_meta).await;
                drop(s_stream);
                res
            },
        );
        assert!(c_res.is_err());
        assert!(s_res.is_err());
    }

    #[tokio::test]
    async fn mismatched_instance_id_is_rejected() {
        let (mut c_stream, mut s_stream) = duplex(8192);
        let secret = [3u8; 32];
        let server_meta = meta();
        let (c_res, s_res) = tokio::join!(
            async move {
                let res = client_handshake(&mut c_stream, &secret, Some("wrong-inst"), CONTROL_PROTOCOL_VERSION).await;
                drop(c_stream);
                res
            },
            async move {
                let res = server_handshake(&mut s_stream, &secret, &server_meta).await;
                drop(s_stream);
                res
            },
        );
        assert!(matches!(c_res, Err(AuthError::InstanceMismatch { .. })));
        assert!(s_res.is_err());
    }

    #[tokio::test]
    async fn incompatible_protocol_version_is_rejected() {
        let (mut c_stream, mut s_stream) = duplex(8192);
        let secret = [3u8; 32];
        let server_meta = meta();
        let (c_res, s_res) = tokio::join!(
            client_handshake(&mut c_stream, &secret, Some("inst-1"), CONTROL_PROTOCOL_VERSION + 1),
            server_handshake(&mut s_stream, &secret, &server_meta),
        );
        assert!(matches!(c_res, Err(AuthError::IncompatibleProtocol { .. })));
        assert!(matches!(s_res, Err(AuthError::IncompatibleProtocol { .. })));
    }

    #[tokio::test]
    async fn replayed_or_out_of_order_seq_is_rejected() {
        let (mut c_stream, mut s_stream) = duplex(8192);
        let secret = [9u8; 32];
        let server_meta = meta();
        let (c_res, s_res) = tokio::join!(
            client_handshake(&mut c_stream, &secret, Some("inst-1"), CONTROL_PROTOCOL_VERSION),
            server_handshake(&mut s_stream, &secret, &server_meta),
        );
        let (mut client, _) = c_res.unwrap();
        let mut server = s_res.unwrap();

        client.bump_send_seq_for_test();
        write_frame(&mut c_stream, &mut client, b"bad-seq").await.unwrap();
        assert!(matches!(read_frame(&mut s_stream, &mut server).await, Err(AuthError::BadSeq { .. })));
    }

    #[tokio::test]
    async fn swapped_directional_mac_c2s_vs_s2c_is_rejected() {
        let (mut c_stream, mut s_stream) = duplex(8192);
        let secret = [5u8; 32];
        let server_meta = meta();
        let (c_res, s_res) = tokio::join!(
            client_handshake(&mut c_stream, &secret, Some("inst-1"), CONTROL_PROTOCOL_VERSION),
            server_handshake(&mut s_stream, &secret, &server_meta),
        );
        let (mut client, _) = c_res.unwrap();
        let mut server = s_res.unwrap();

        client.swap_send_key_for_test();
        write_frame(&mut c_stream, &mut client, b"swapped").await.unwrap();
        assert!(matches!(read_frame(&mut s_stream, &mut server).await, Err(AuthError::BadMac)));
    }

    #[test]
    fn verify_mac_and_decode_hex_reject_multibyte_utf8_and_plus_without_panicking() {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[7u8; 32]);
        let three_byte_64 = format!("{}a", "€".repeat(21));
        assert_eq!(three_byte_64.len(), 64);
        assert!(matches!(verify_parts_hex(&key, &[b"p"], &three_byte_64), Err(AuthError::BadMac)));
        assert!(matches!(decode_hex_32(&three_byte_64), Err(AuthError::InvalidSecret)));

        let two_byte_64 = "é".repeat(32);
        assert_eq!(two_byte_64.len(), 64);
        assert!(matches!(verify_parts_hex(&key, &[b"p"], &two_byte_64), Err(AuthError::BadMac)));
        assert!(matches!(decode_hex_32(&two_byte_64), Err(AuthError::InvalidSecret)));

        let plus_hex_64 = "+a".repeat(32);
        assert!(matches!(verify_parts_hex(&key, &[b"p"], &plus_hex_64), Err(AuthError::BadMac)));
        assert!(matches!(decode_hex_32(&plus_hex_64), Err(AuthError::InvalidSecret)));
    }

    async fn run_tampered_server_hello(mutate: impl FnOnce(&mut ServerHello) + Send) -> Result<(), AuthError> {
        let (mut c_stream, mut c_proxy) = duplex(8192);
        let (mut s_proxy, mut s_stream) = duplex(8192);
        let secret = [8u8; 32];
        let server_meta = meta();

        let proxy = async {
            let client_hello = read_raw(&mut c_proxy).await.unwrap();
            write_raw(&mut s_proxy, &client_hello).await.unwrap();
            let raw_server_hello = read_raw(&mut s_proxy).await.unwrap();
            let mut sh: ServerHello = serde_json::from_slice(&raw_server_hello).unwrap();
            mutate(&mut sh);
            write_raw(&mut c_proxy, &serde_json::to_vec(&sh).unwrap()).await.unwrap();
            drop(c_proxy);
            drop(s_proxy);
        };

        let (c_res, s_res, _) = tokio::join!(
            client_handshake(&mut c_stream, &secret, Some("inst-1"), CONTROL_PROTOCOL_VERSION),
            server_handshake(&mut s_stream, &secret, &server_meta),
            proxy,
        );
        drop(s_res);
        c_res.map(|_| ())
    }

    #[tokio::test]
    async fn handshake_binds_version_origin_and_install_id() {
        assert!(matches!(
            run_tampered_server_hello(|sh| sh.version = "9.9.9".into()).await,
            Err(AuthError::BadMac)
        ));
        assert!(matches!(
            run_tampered_server_hello(|sh| sh.origin = DaemonOrigin::CliRun).await,
            Err(AuthError::BadMac)
        ));
        assert!(matches!(
            run_tampered_server_hello(|sh| sh.install_id = Some("evil-install".into())).await,
            Err(AuthError::BadMac)
        ));
        assert!(matches!(
            run_tampered_server_hello(|sh| sh.install_id = None).await,
            Err(AuthError::BadMac)
        ));
    }
}

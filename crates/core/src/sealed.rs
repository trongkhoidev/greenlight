//! Sealed delivery: X25519 to the client's key, then ChaCha20-Poly1305.
//! Layout: ephemeral public key (32) || AEAD(salt (32) || solution).
use crate::{sha256, Hash};
use alloc::vec::Vec;
use chacha20poly1305::{aead::Aead, ChaCha20Poly1305, KeyInit, Nonce};
use x25519_dalek::{PublicKey, StaticSecret};

/// Largest solution the contract accepts once sealed fits one ledger entry.
pub const MAX_SOLUTION: usize = 16 * 1024;

pub fn public_key(secret: &Hash) -> Hash {
    PublicKey::from(&StaticSecret::from(*secret)).to_bytes()
}

fn cipher(shared: &[u8; 32], ephemeral: &Hash, client: &Hash) -> ChaCha20Poly1305 {
    let key = sha256(&[b"greenlight/v1/delivery", shared, ephemeral, client]);
    ChaCha20Poly1305::new(&key.into())
}

pub fn seal(
    client: &Hash,
    ephemeral_secret: &Hash,
    salt: &Hash,
    solution: &[u8],
) -> Option<Vec<u8>> {
    if solution.len() > MAX_SOLUTION {
        return None;
    }
    let secret = StaticSecret::from(*ephemeral_secret);
    let ephemeral = PublicKey::from(&secret).to_bytes();
    let shared = secret.diffie_hellman(&PublicKey::from(*client));

    let mut plain = Vec::with_capacity(32 + solution.len());
    plain.extend_from_slice(salt);
    plain.extend_from_slice(solution);
    // The key is used once because the ephemeral secret is, so a fixed nonce is safe.
    let sealed = cipher(shared.as_bytes(), &ephemeral, client)
        .encrypt(&Nonce::default(), plain.as_slice())
        .ok()?;

    let mut out = Vec::with_capacity(32 + sealed.len());
    out.extend_from_slice(&ephemeral);
    out.extend_from_slice(&sealed);
    Some(out)
}

/// Returns the salt and the solution, or `None` if the key or the bytes are wrong.
pub fn open(client_secret: &Hash, delivery: &[u8]) -> Option<(Hash, Vec<u8>)> {
    let ephemeral: Hash = delivery.get(..32)?.try_into().ok()?;
    let secret = StaticSecret::from(*client_secret);
    let client = PublicKey::from(&secret).to_bytes();
    let shared = secret.diffie_hellman(&PublicKey::from(ephemeral));
    let plain = cipher(shared.as_bytes(), &ephemeral, &client)
        .decrypt(&Nonce::default(), &delivery[32..])
        .ok()?;
    let salt = plain.get(..32)?.try_into().ok()?;
    Some((salt, plain[32..].to_vec()))
}

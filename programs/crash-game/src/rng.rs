use sha2::{Digest, Sha256};

pub const RNG_DOMAIN: &[u8] = b"CRASH_RNG";

pub fn compute_random(platform_seed: &[u8; 32], user_seed: u64, step: u8) -> u64 {
    let mut hasher = Sha256::new();
    hasher.update(RNG_DOMAIN);
    hasher.update(platform_seed);
    hasher.update(user_seed.to_le_bytes());
    hasher.update([step]);
    let bytes = hasher.finalize();
    let mut first8 = [0u8; 8];
    first8.copy_from_slice(&bytes[0..8]);
    u64::from_le_bytes(first8)
}

pub fn compute_threshold(success_probability_bps: u64) -> u64 {
    if success_probability_bps >= 10_000 {
        return u64::MAX;
    }
    let numerator = (success_probability_bps as u128) << 64;
    (numerator / 10_000) as u64
}

pub fn rng_step(
    platform_seed: &[u8; 32],
    user_seed: u64,
    step: u8,
    success_probability_bps: u64,
) -> bool {
    if success_probability_bps == 0 {
        return false;
    }
    if success_probability_bps >= 10_000 {
        return true;
    }
    let r = compute_random(platform_seed, user_seed, step);
    let t = compute_threshold(success_probability_bps);
    r < t
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    #[derive(serde::Deserialize)]
    struct Vector {
        #[allow(dead_code)]
        description: String,
        platform_seed_hex: String,
        user_seed: String,
        step: u8,
        success_probability_bps: u64,
        expected_random: String,
        expected_success: bool,
    }

    fn vectors_path() -> PathBuf {
        let mut p = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        p.push("..");
        p.push("..");
        p.push("tests");
        p.push("rng-vectors.json");
        p
    }

    #[test]
    fn parity_with_typescript_vectors() {
        let path = vectors_path();
        let raw = fs::read_to_string(&path)
            .unwrap_or_else(|_| panic!("missing vectors at {:?}", path));
        let vectors: Vec<Vector> = serde_json::from_str(&raw).unwrap();
        assert!(!vectors.is_empty(), "no vectors loaded");

        for (i, v) in vectors.iter().enumerate() {
            let seed_bytes = hex::decode(&v.platform_seed_hex).unwrap();
            let mut seed = [0u8; 32];
            seed.copy_from_slice(&seed_bytes);
            let user_seed: u64 = v.user_seed.parse().unwrap();
            let expected_random: u64 = v.expected_random.parse().unwrap();

            let r = compute_random(&seed, user_seed, v.step);
            assert_eq!(
                r, expected_random,
                "vector #{} ({}): random mismatch (Rust {} vs TS {})",
                i, v.description, r, expected_random
            );

            let s = rng_step(&seed, user_seed, v.step, v.success_probability_bps);
            assert_eq!(
                s, v.expected_success,
                "vector #{} ({}): success mismatch (Rust {} vs TS {})",
                i, v.description, s, v.expected_success
            );
        }
        println!("Parity OK: {} vectors", vectors.len());
    }

    #[test]
    fn threshold_matches_spec() {
        assert_eq!(compute_threshold(0), 0);
        assert_eq!(compute_threshold(10_000), u64::MAX);
        let t_5000 = compute_threshold(5000);
        assert_eq!(t_5000, (1u128 << 63) as u64);
    }

    #[test]
    fn deterministic() {
        let seed = [7u8; 32];
        let a = compute_random(&seed, 12345, 3);
        let b = compute_random(&seed, 12345, 3);
        assert_eq!(a, b);
    }
}

#![forbid(unsafe_code)]

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdentifierError {
    InvalidFormat,
    Reserved,
}

/// Normalizes a workspace slug or terminal alias for case-insensitive lookup.
pub fn normalize_identifier(value: &str) -> Result<String, IdentifierError> {
    if value.len() > 64
        || !value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(IdentifierError::InvalidFormat);
    }

    let normalized = value.to_ascii_lowercase();
    if normalized == "all" {
        return Err(IdentifierError::Reserved);
    }

    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_case_for_lookup() {
        assert_eq!(
            normalize_identifier("Kurumsal_T01"),
            Ok("kurumsal_t01".into())
        );
    }

    #[test]
    fn rejects_reserved_target_regardless_of_case() {
        assert_eq!(normalize_identifier("ALL"), Err(IdentifierError::Reserved));
    }

    #[test]
    fn rejects_ambiguous_or_oversized_identifiers() {
        for value in [
            "",
            " t01",
            "kurumsal/t01",
            "@all",
            "*",
            "a,b",
            "t:01",
            "_alias",
            "şube",
        ] {
            assert_eq!(
                normalize_identifier(value),
                Err(IdentifierError::InvalidFormat)
            );
        }
        assert_eq!(
            normalize_identifier(&"a".repeat(65)),
            Err(IdentifierError::InvalidFormat)
        );
    }
}

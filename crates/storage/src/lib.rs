#![forbid(unsafe_code)]

use rusqlite::{Connection, TransactionBehavior, params};
use std::{path::Path, time::Duration};
use termhub_core::{IdentifierError, normalize_identifier};
use uuid::Uuid;

const INITIAL_SCHEMA: &str = include_str!("../../../migrations/0001_workspaces.sql");

#[derive(Debug)]
pub enum StorageError {
    Database(rusqlite::Error),
    InvalidSlug(IdentifierError),
    InvalidLabel,
    DuplicateSlug,
    UnsupportedSchema(i64),
}

impl From<rusqlite::Error> for StorageError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

#[derive(Debug, Eq, PartialEq)]
pub struct Workspace {
    pub id: String,
    pub slug: String,
    pub label: String,
    pub directory: String,
}

pub struct WorkspaceRepository {
    connection: Connection,
}

impl WorkspaceRepository {
    pub fn open(path: &Path) -> Result<Self, StorageError> {
        Self::initialize(Connection::open(path)?)
    }

    fn initialize(mut connection: Connection) -> Result<Self, StorageError> {
        connection.busy_timeout(Duration::from_secs(3))?;
        connection.pragma_update(None, "foreign_keys", true)?;
        connection.pragma_update(None, "journal_mode", "WAL")?;

        let migration = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: i64 = migration.pragma_query_value(None, "user_version", |row| row.get(0))?;
        match version {
            0 => {
                migration.execute_batch(INITIAL_SCHEMA)?;
            }
            1 | 2 => {}
            other => return Err(StorageError::UnsupportedSchema(other)),
        }
        if version < 2 {
            migration.execute_batch(include_str!(
                "../../../migrations/0002_workspace_directory.sql"
            ))?;
            migration.pragma_update(None, "user_version", 2)?;
        }
        migration.commit()?;
        Ok(Self { connection })
    }

    pub fn create(
        &self,
        slug: &str,
        label: &str,
        directory: &str,
    ) -> Result<Workspace, StorageError> {
        let slug = normalize_identifier(slug).map_err(StorageError::InvalidSlug)?;
        let label = label.trim();
        if label.is_empty() || label.chars().count() > 128 || label.chars().any(char::is_control) {
            return Err(StorageError::InvalidLabel);
        }

        let workspace = Workspace {
            id: Uuid::new_v4().to_string(),
            slug,
            label: label.to_owned(),
            directory: directory.to_owned(),
        };
        let inserted = self.connection.execute(
            "INSERT INTO workspaces (id, slug, label, directory) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(slug) DO NOTHING",
            params![workspace.id, workspace.slug, workspace.label, workspace.directory],
        )?;
        if inserted == 0 {
            return Err(StorageError::DuplicateSlug);
        }
        Ok(workspace)
    }

    pub fn update_directory(&self, id: &str, directory: &str) -> Result<bool, StorageError> {
        let updated = self.connection.execute(
            "UPDATE workspaces SET directory = ?1 WHERE id = ?2",
            params![directory, id],
        )?;
        Ok(updated != 0)
    }

    pub fn delete(&self, id: &str) -> Result<(), StorageError> {
        self.connection
            .execute("DELETE FROM workspaces WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<Workspace>, StorageError> {
        let mut query = self
            .connection
            .prepare_cached("SELECT id, slug, label, directory FROM workspaces ORDER BY slug")?;
        let rows = query.query_map([], |row| {
            Ok(Workspace {
                id: row.get(0)?,
                slug: row.get(1)?,
                label: row.get(2)?,
                directory: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_workspaces_and_rejects_case_insensitive_duplicates() {
        let repository =
            WorkspaceRepository::initialize(Connection::open_in_memory().unwrap()).unwrap();
        let workspace = repository.create("Corporate", " Kurumsal ", "").unwrap();
        assert_eq!(workspace.slug, "corporate");
        assert_eq!(workspace.label, "Kurumsal");
        assert!(Uuid::parse_str(&workspace.id).is_ok());
        assert!(matches!(
            repository.create("CORPORATE", "IR", ""),
            Err(StorageError::DuplicateSlug)
        ));
        assert_eq!(repository.list().unwrap(), [workspace]);
    }

    #[test]
    fn invalid_workspace_is_never_inserted() {
        let repository =
            WorkspaceRepository::initialize(Connection::open_in_memory().unwrap()).unwrap();
        assert!(matches!(
            repository.create("all", "Invalid", ""),
            Err(StorageError::InvalidSlug(IdentifierError::Reserved))
        ));
        assert!(matches!(
            repository.create("valid", "bad\nlabel", ""),
            Err(StorageError::InvalidLabel)
        ));
        assert!(repository.list().unwrap().is_empty());
    }

    #[test]
    fn reopening_preserves_workspace_and_schema_version() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("termhub.db");
        let repository = WorkspaceRepository::open(&path).unwrap();
        let workspace = repository
            .create("ir", "Yatırımcı İlişkileri", r"C:\Projects\IR")
            .unwrap();
        drop(repository);

        let reopened = WorkspaceRepository::open(&path).unwrap();
        assert_eq!(reopened.list().unwrap(), [workspace]);
    }

    #[test]
    fn deleting_a_workspace_persists_and_preserves_other_workspaces() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("termhub.db");
        let repository = WorkspaceRepository::open(&path).unwrap();
        let deleted = repository.create("deleted", "Deleted", "").unwrap();
        let retained = repository.create("retained", "Retained", "").unwrap();
        repository.delete(&deleted.id).unwrap();
        repository.delete(&deleted.id).unwrap();
        drop(repository);

        let reopened = WorkspaceRepository::open(&path).unwrap();
        assert_eq!(reopened.list().unwrap(), [retained]);
        assert!(reopened.create("deleted", "Recreated", "").is_ok());
    }

    #[test]
    fn migrates_existing_workspace_and_saves_its_directory() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(INITIAL_SCHEMA).unwrap();
        connection
            .execute(
                "INSERT INTO workspaces (id, slug, label) VALUES ('existing', 'ir', 'IR')",
                [],
            )
            .unwrap();
        connection.pragma_update(None, "user_version", 1).unwrap();

        let repository = WorkspaceRepository::initialize(connection).unwrap();
        let workspace = repository.list().unwrap().pop().unwrap();
        assert_eq!(workspace.id, "existing");
        assert!(workspace.directory.is_empty());
        assert!(
            repository
                .update_directory("existing", r"C:\Projects\IR")
                .unwrap()
        );
        assert!(!repository.update_directory("missing", "").unwrap());
        assert_eq!(repository.list().unwrap()[0].directory, r"C:\Projects\IR");
    }

    #[test]
    fn rejects_database_versions_newer_than_supported() {
        let connection = Connection::open_in_memory().unwrap();
        connection.pragma_update(None, "user_version", 3).unwrap();
        assert!(matches!(
            WorkspaceRepository::initialize(connection),
            Err(StorageError::UnsupportedSchema(3))
        ));
    }
}

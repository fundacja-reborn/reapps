/** One line of the preview: what happens and to how many items. */
export interface BackupImportPreviewRow {
  label: string;
  value: number;
  /** `warning` marks a line the user should not skim past (duplicates, damaged entries). */
  tone?: 'default' | 'warning';
}

/** What to do with items that changed in the app after the backup was made. */
export type BackupImportNewerPolicy = 'keep' | 'restore';

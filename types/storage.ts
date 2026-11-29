/** GET system/storage.sh: the update-headroom block (W4a). */
export interface StorageInstallResponse {
  /** Free flash in KB, or null when df could not be read. */
  free_kb: number | null;
  required_kb: number;
  /** false = an install or download would be refused (`ota_insufficient_space`). Unknown free space reports true. */
  ok: boolean;
}

export interface StorageInstall {
  freeKb: number | null;
  requiredKb: number;
  ok: boolean;
}

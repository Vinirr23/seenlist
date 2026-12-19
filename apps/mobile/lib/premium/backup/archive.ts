import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { sha256Hex } from "./sha256";
import { BACKUP_FORMAT, BACKUP_VERSION, TABLES } from "./tables";

export type Row = Record<string, unknown>;

export type Manifest = {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  files: Record<string, { rows: number; bytes: number; sha256: string }>;
};

export function toNdjson(rows: Row[]): string {
  return rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
}

export function fromNdjson(text: string): Row[] {
  const rows: Row[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    rows.push(JSON.parse(line) as Row);
  }
  return rows;
}

/** Monta o ZIP: um .ndjson por tabela + manifest.json com contagens e SHA-256. */
export function buildArchive(data: Record<string, Row[]>, now: Date = new Date()): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  const files: Manifest["files"] = {};
  for (const spec of TABLES) {
    const bytes = strToU8(toNdjson(data[spec.table] ?? []));
    entries[spec.file] = bytes;
    files[spec.file] = { rows: (data[spec.table] ?? []).length, bytes: bytes.length, sha256: sha256Hex(bytes) };
  }
  const manifest: Manifest = { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: now.toISOString(), files };
  entries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  return zipSync(entries, { level: 6 });
}

export class BackupFormatError extends Error {}

/** Abre o ZIP e VERIFICA formato, versão, tamanho, SHA-256 e contagem de cada arquivo. */
export function readArchive(zip: Uint8Array): { manifest: Manifest; data: Record<string, Row[]> } {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zip);
  } catch {
    throw new BackupFormatError("zip_invalid");
  }
  const rawManifest = entries["manifest.json"];
  if (!rawManifest) throw new BackupFormatError("manifest_missing");
  let manifest: Manifest;
  try {
    manifest = JSON.parse(strFromU8(rawManifest)) as Manifest;
  } catch {
    throw new BackupFormatError("manifest_invalid");
  }
  if (manifest.format !== BACKUP_FORMAT) throw new BackupFormatError("not_a_seenlist_backup");
  if (typeof manifest.version !== "number" || manifest.version > BACKUP_VERSION) {
    throw new BackupFormatError("version_unsupported");
  }
  const data: Record<string, Row[]> = {};
  for (const spec of TABLES) {
    const meta = manifest.files?.[spec.file];
    const bytes = entries[spec.file];
    if (!meta || !bytes) throw new BackupFormatError(`file_missing:${spec.file}`);
    if (bytes.length !== meta.bytes || sha256Hex(bytes) !== meta.sha256) {
      throw new BackupFormatError(`checksum_mismatch:${spec.file}`);
    }
    const rows = fromNdjson(strFromU8(bytes));
    if (rows.length !== meta.rows) throw new BackupFormatError(`row_count_mismatch:${spec.file}`);
    data[spec.table] = rows;
  }
  return { manifest, data };
}

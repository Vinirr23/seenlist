import { BackupFormatError, readArchive } from "./archive";
import { downloadBackup, findBackup } from "./drive";
import { TABLES } from "./tables";

/**
 * Proteção contra sobrescrita: antes de trocar o backup do Drive, compara o que
 * vai ser enviado com o que já está lá (contagens do manifest do ZIP atual).
 * Nunca decide sozinha trocar um backup bom por um incompleto: devolve um aviso
 * e quem chamou decide (automático = pausa; manual = pede confirmação).
 */
export type OverwriteWarning = {
  /** "smaller": o novo tem bem menos dados. "unreadable": o backup atual do Drive não pôde ser lido/validado. */
  kind: "smaller" | "unreadable";
  existingRows: number;
  newRows: number;
};

const sum = (counts: Record<string, number>) => Object.values(counts).reduce((n, v) => n + v, 0);

/** Queda suspeita: zerou, ou caiu para menos da metade (só vale a partir de um tamanho mínimo). */
function shrankSuspiciously(oldN: number, newN: number, minForZero: number, minForHalf: number): boolean {
  if (oldN >= minForZero && newN === 0) return true;
  return oldN >= minForHalf && newN < oldN / 2;
}

/** Pura (testável): compara contagens por tabela. `null` = pode substituir. */
export function compareCounts(existing: Record<string, number>, fresh: Record<string, number>): OverwriteWarning | null {
  const existingRows = sum(existing);
  const newRows = sum(fresh);
  // Total: biblioteca inteira sumiu, ou caiu pela metade.
  if (shrankSuspiciously(existingRows, newRows, 1, 20)) return { kind: "smaller", existingRows, newRows };
  // Por tabela: uma consulta que "voltou vazia" não pode passar despercebida só porque as outras vieram cheias.
  for (const spec of TABLES) {
    const o = existing[spec.table] ?? 0;
    const n = fresh[spec.table] ?? 0;
    // O perfil tem no máximo 1 linha: se o backup tinha e agora não vem nenhum, a leitura está incompleta.
    const minForZero = spec.table === "profiles" ? 1 : 10;
    if (shrankSuspiciously(o, n, minForZero, 20)) return { kind: "smaller", existingRows, newRows };
  }
  return null;
}

/**
 * Lê o backup atual do Drive (se houver) e compara com as contagens do novo.
 * Erros de rede/Drive PROPAGAM (o backup falha e nada é trocado); só um arquivo
 * ilegível/de formato desconhecido vira aviso "unreadable".
 */
export async function checkOverwrite(freshCounts: Record<string, number>): Promise<OverwriteWarning | null> {
  const file = await findBackup(false);
  if (!file) return null; // nada a proteger
  let existing: Record<string, number>;
  try {
    const { manifest } = readArchive(await downloadBackup(file.id));
    existing = {};
    for (const spec of TABLES) existing[spec.table] = manifest.files[spec.file]?.rows ?? 0;
  } catch (e) {
    if (e instanceof BackupFormatError) return { kind: "unreadable", existingRows: 0, newRows: sum(freshCounts) };
    throw e;
  }
  return compareCounts(existing, freshCounts);
}

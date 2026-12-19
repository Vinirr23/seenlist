import * as FileSystem from "expo-file-system/legacy";
import { decode, encode } from "base64-arraybuffer";

/**
 * Google Drive (escopo `drive.file`: o app só enxerga os arquivos que ELE
 * criou). Destino único do backup. Nada aqui apaga arquivo do Drive.
 */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Um único arquivo, atualizado no lugar (sem acúmulo e sem apagar nada). */
export const BACKUP_FILE_NAME = "SeenList-backup.zip";

const WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
const IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;

export class DriveError extends Error {
  constructor(public code: "not_configured" | "unavailable" | "cancelled" | "auth" | "network" | "http", message?: string) {
    super(message ?? code);
  }
}

type SigninModule = typeof import("@react-native-google-signin/google-signin");
let signin: SigninModule | null | undefined;
let configured = false;

function loadSignin(): SigninModule | null {
  if (signin !== undefined) return signin;
  try {
    // Carregado sob demanda: sem o módulo nativo (build antigo) o app segue normal.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    signin = require("@react-native-google-signin/google-signin") as SigninModule;
  } catch {
    signin = null;
  }
  return signin;
}

export function isDriveConfigured(): boolean {
  return Boolean(WEB_CLIENT_ID && IOS_CLIENT_ID && loadSignin());
}

function gs() {
  if (!isDriveConfigured()) throw new DriveError("not_configured");
  const mod = loadSignin()!;
  if (!configured) {
    mod.GoogleSignin.configure({ webClientId: WEB_CLIENT_ID, iosClientId: IOS_CLIENT_ID, scopes: [DRIVE_SCOPE] });
    configured = true;
  }
  return mod;
}

export function hasPreviousDriveSignIn(): boolean {
  try {
    return gs().GoogleSignin.hasPreviousSignIn();
  } catch {
    return false;
  }
}

/** Entra na conta Google (com tela só se `interactive`) e devolve o token de acesso, ou lança. */
async function accessToken(interactive: boolean): Promise<string> {
  const { GoogleSignin, isErrorWithCode, statusCodes } = gs();
  try {
    if (interactive) {
      await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      const res = await GoogleSignin.signIn();
      if (res.type !== "success") throw new DriveError("cancelled");
      if (!res.data.scopes?.includes(DRIVE_SCOPE)) {
        const added = await GoogleSignin.addScopes({ scopes: [DRIVE_SCOPE] });
        if (!added || added.type !== "success") throw new DriveError("cancelled");
      }
    } else {
      if (!GoogleSignin.hasPreviousSignIn()) throw new DriveError("auth");
      const res = await GoogleSignin.signInSilently();
      if (res.type !== "success") throw new DriveError("auth");
    }
    const tokens = await GoogleSignin.getTokens();
    return tokens.accessToken;
  } catch (e) {
    if (e instanceof DriveError) throw e;
    if (isErrorWithCode(e)) {
      if (e.code === statusCodes.SIGN_IN_CANCELLED) throw new DriveError("cancelled");
      if (e.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) throw new DriveError("unavailable");
    }
    throw new DriveError("auth");
  }
}

/** Login com tela (botão "Conectar"). */
export async function connectDrive(): Promise<void> {
  await accessToken(true);
}

/** Desconecta a conta Google DO APP. Não mexe em nenhum arquivo do Drive. */
export async function disconnectDrive(): Promise<void> {
  try {
    await gs().GoogleSignin.signOut();
  } catch {
    /* já desconectado */
  }
}

async function driveRequest(url: string, init: RequestInit, interactive: boolean): Promise<Response> {
  let token = await accessToken(interactive);
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } });
    } catch {
      throw new DriveError("network");
    }
    if (res.status === 401 && attempt === 0) {
      try {
        await gs().GoogleSignin.clearCachedAccessToken(token);
      } catch {
        /* ignora */
      }
      token = await accessToken(false);
      continue;
    }
    if (!res.ok) throw new DriveError("http", String(res.status));
    return res;
  }
  throw new DriveError("auth");
}

export type DriveBackupFile = { id: string; modifiedTime: string; size: number };

export async function findBackup(interactive = false): Promise<DriveBackupFile | null> {
  const q = encodeURIComponent(`name = '${BACKUP_FILE_NAME}' and trashed = false`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&spaces=drive&orderBy=modifiedTime%20desc&pageSize=1&fields=files(id,modifiedTime,size)`;
  const res = await driveRequest(url, { method: "GET" }, interactive);
  const json = (await res.json()) as { files?: { id: string; modifiedTime: string; size?: string }[] };
  const f = json.files?.[0];
  return f ? { id: f.id, modifiedTime: f.modifiedTime, size: Number(f.size ?? 0) } : null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** Cria o arquivo (primeira vez) ou atualiza o conteúdo do existente. Devolve o horário gravado pelo Drive. */
export async function uploadBackup(zip: Uint8Array): Promise<string> {
  const existing = await findBackup(false);
  if (existing) {
    const res = await driveRequest(
      `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=media&fields=modifiedTime`,
      { method: "PATCH", headers: { "Content-Type": "application/zip" }, body: zip as unknown as BodyInit },
      false,
    );
    return ((await res.json()) as { modifiedTime: string }).modifiedTime;
  }
  const enc = new TextEncoder();
  const boundary = `seenlist${Date.now().toString(36)}`;
  const meta = JSON.stringify({ name: BACKUP_FILE_NAME, mimeType: "application/zip" });
  const body = concat([
    enc.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/zip\r\n\r\n`),
    zip,
    enc.encode(`\r\n--${boundary}--`),
  ]);
  const res = await driveRequest(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=modifiedTime",
    { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body: body as unknown as BodyInit },
    false,
  );
  return ((await res.json()) as { modifiedTime: string }).modifiedTime;
}

/** Baixa o backup para o cache (arquivo temporário) e devolve os bytes. */
export async function downloadBackup(fileId: string): Promise<Uint8Array> {
  const token = await accessToken(false);
  const target = `${FileSystem.cacheDirectory}seenlist-restore-${Date.now()}.zip`;
  try {
    const res = await FileSystem.downloadAsync(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, target, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status !== 200) throw new DriveError("http", String(res.status));
    const b64 = await FileSystem.readAsStringAsync(target, { encoding: FileSystem.EncodingType.Base64 });
    return new Uint8Array(decode(b64));
  } finally {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});
  }
}

/** Grava o ZIP no cache para o app abrir a folha de compartilhamento/salvar. */
export async function writeLocalZip(zip: Uint8Array, name: string): Promise<string> {
  const uri = `${FileSystem.cacheDirectory}${name}`;
  await FileSystem.writeAsStringAsync(uri, encode(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer), {
    encoding: FileSystem.EncodingType.Base64,
  });
  return uri;
}

/**
 * Exclusão de conta: remove o(s) arquivo(s) de backup DO SEENLIST no Drive
 * (escopo drive.file só enxerga o que o próprio app criou) e desconecta o app.
 * Só devolve "removed" quando o Drive CONFIRMOU (busca final sem resultados).
 * Qualquer outra situação => "unconfirmed" (o texto ao usuário nunca diz que apagou).
 */
export async function deleteDriveBackup(): Promise<"removed" | "unconfirmed"> {
  if (!isDriveConfigured() || !hasPreviousDriveSignIn()) return "unconfirmed";
  try {
    for (let i = 0; i < 5; i++) {
      const f = await findBackup(false);
      if (!f) break;
      await driveRequest(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}`, { method: "DELETE" }, false);
    }
    const left = await findBackup(false);
    await disconnectDrive();
    return left ? "unconfirmed" : "removed";
  } catch {
    return "unconfirmed";
  }
}

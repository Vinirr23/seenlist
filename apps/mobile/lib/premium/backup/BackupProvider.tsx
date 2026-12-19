import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Sharing from "expo-sharing";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { usePremium } from "../PremiumProvider";
import { backupText, type BackupStringKey } from "./backupStrings";
import { BackupFormatError } from "./archive";
import {
  connectDrive,
  disconnectDrive,
  downloadBackup,
  DriveError,
  findBackup,
  hasPreviousDriveSignIn,
  isDriveConfigured,
  uploadBackup,
  writeLocalZip,
} from "./drive";
import { exportBackup } from "./export";
import { restoreBackup } from "./restore";

/** Backup automático: no máximo 1 por dia, e só para quem conectou o Drive neste aparelho. */
const AUTO_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Depois de uma falha automática, espera antes de tentar de novo. */
const RETRY_AFTER_FAIL_MS = 60 * 60 * 1000;

type Busy = "idle" | "connecting" | "backup" | "export" | "restore";

type BackupContextValue = {
  /** Data/hora do último backup bem-sucedido (Drive). */
  lastBackupAt: Date | null;
  driveConfigured: boolean;
  connected: boolean;
  busy: Busy;
  message: { kind: "success" | "error"; text: string } | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  backupNow: () => Promise<void>;
  exportFile: () => Promise<void>;
  restoreFromDrive: () => Promise<void>;
  clearMessage: () => void;
};

const Ctx = createContext<BackupContextValue | null>(null);

const lastKey = (uid: string) => `seenlist.backup.last.${uid}`;
const connKey = (uid: string) => `seenlist.backup.drive.${uid}`;

export function BackupProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const { locale } = useTranslation();
  const { isPremium } = usePremium();
  const userId = session?.user?.id ?? null;
  const tx = useCallback((k: BackupStringKey) => backupText(locale, k), [locale]);

  const [lastBackupAt, setLastBackupAt] = useState<Date | null>(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState<Busy>("idle");
  const [message, setMessage] = useState<BackupContextValue["message"]>(null);
  const running = useRef(false);
  const lastFailAt = useRef(0);
  const driveConfigured = isDriveConfigured();

  // Carrega o estado salvo deste usuário neste aparelho.
  useEffect(() => {
    setLastBackupAt(null);
    setConnected(false);
    if (!userId) return;
    let alive = true;
    (async () => {
      try {
        const [last, conn] = await Promise.all([AsyncStorage.getItem(lastKey(userId)), AsyncStorage.getItem(connKey(userId))]);
        if (!alive) return;
        if (last) setLastBackupAt(new Date(last));
        setConnected(conn === "1" && hasPreviousDriveSignIn());
      } catch {
        /* sem armazenamento: segue sem estado salvo */
      }
    })();
    return () => {
      alive = false;
    };
  }, [userId]);

  const saveLast = useCallback(
    async (iso: string) => {
      if (!userId) return;
      setLastBackupAt(new Date(iso));
      try {
        await AsyncStorage.setItem(lastKey(userId), iso);
      } catch {
        /* só o cache local da data; o backup em si já foi gravado */
      }
    },
    [userId],
  );

  const errorText = useCallback(
    (e: unknown): string => {
      if (e instanceof BackupFormatError) return tx("invalidBackup");
      if (e instanceof DriveError) {
        if (e.code === "cancelled") return tx("errCancelled");
        if (e.code === "auth" || e.code === "not_configured") return e.code === "auth" ? tx("errAuth") : tx("notConfigured");
        if (e.code === "unavailable") return tx("errUnavailable");
        if (e.code === "network") return tx("errNetwork");
      }
      return tx("errGeneric");
    },
    [tx],
  );

  /** Gera o ZIP e grava no Drive. `silent` = backup automático (sem mensagens). */
  const runBackup = useCallback(
    async (silent: boolean) => {
      if (!userId || !isPremium || running.current) return;
      running.current = true;
      if (!silent) {
        setBusy("backup");
        setMessage(null);
      }
      try {
        const { zip } = await exportBackup(userId);
        const savedAt = await uploadBackup(zip);
        await saveLast(savedAt);
        if (!silent) setMessage({ kind: "success", text: tx("backupOk") });
      } catch (e) {
        lastFailAt.current = Date.now();
        if (!silent) setMessage({ kind: "error", text: errorText(e) });
      } finally {
        running.current = false;
        if (!silent) setBusy("idle");
      }
    },
    [userId, isPremium, saveLast, tx, errorText],
  );

  // Automático: o próprio app dispara (ao abrir e ao voltar para o primeiro plano).
  useEffect(() => {
    if (!userId || !isPremium || !connected) return;
    const maybeRun = () => {
      const due = !lastBackupAt || Date.now() - lastBackupAt.getTime() >= AUTO_INTERVAL_MS;
      const cooled = Date.now() - lastFailAt.current >= RETRY_AFTER_FAIL_MS;
      if (due && cooled) void runBackup(true);
    };
    maybeRun();
    const sub = AppState.addEventListener("change", (s) => s === "active" && maybeRun());
    return () => sub.remove();
  }, [userId, isPremium, connected, lastBackupAt, runBackup]);

  const connect = useCallback(async () => {
    if (!userId || !isPremium) return;
    setBusy("connecting");
    setMessage(null);
    try {
      await connectDrive();
      await AsyncStorage.setItem(connKey(userId), "1").catch(() => {});
      setConnected(true);
      // Se já existe backup no Drive (outro aparelho/reinstalação), mostra a data dele.
      const existing = await findBackup(false).catch(() => null);
      if (existing) await saveLast(existing.modifiedTime);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy("idle");
    }
  }, [userId, isPremium, saveLast, errorText]);

  const disconnect = useCallback(async () => {
    if (!userId) return;
    await disconnectDrive();
    await AsyncStorage.removeItem(connKey(userId)).catch(() => {});
    setConnected(false);
  }, [userId]);

  const backupNow = useCallback(() => runBackup(false), [runBackup]);

  const exportFile = useCallback(async () => {
    if (!userId || !isPremium || running.current) return;
    running.current = true;
    setBusy("export");
    setMessage(null);
    try {
      const { zip } = await exportBackup(userId);
      const stamp = new Date().toISOString().slice(0, 10);
      const uri = await writeLocalZip(zip, `SeenList-backup-${stamp}.zip`);
      await Sharing.shareAsync(uri, { mimeType: "application/zip", UTI: "public.zip-archive" });
      setMessage({ kind: "success", text: tx("exportOk") });
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      running.current = false;
      setBusy("idle");
    }
  }, [userId, isPremium, tx, errorText]);

  const restoreFromDrive = useCallback(async () => {
    if (!userId || !isPremium || running.current) return;
    running.current = true;
    setBusy("restore");
    setMessage(null);
    try {
      const file = await findBackup(false);
      if (!file) {
        setMessage({ kind: "error", text: tx("noBackup") });
        return;
      }
      const zip = await downloadBackup(file.id);
      const report = await restoreBackup(zip, userId);
      setMessage(
        report.failed.length > 0 ? { kind: "error", text: tx("restorePartial") } : { kind: "success", text: tx("restoreOk") },
      );
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      running.current = false;
      setBusy("idle");
    }
  }, [userId, isPremium, tx, errorText]);

  const value = useMemo<BackupContextValue>(
    () => ({
      lastBackupAt,
      driveConfigured,
      connected,
      busy,
      message,
      connect,
      disconnect,
      backupNow,
      exportFile,
      restoreFromDrive,
      clearMessage: () => setMessage(null),
    }),
    [lastBackupAt, driveConfigured, connected, busy, message, connect, disconnect, backupNow, exportFile, restoreFromDrive],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBackup(): BackupContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBackup fora do BackupProvider");
  return v;
}

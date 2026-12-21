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
import { checkOverwrite, type OverwriteWarning } from "./overwriteGuard";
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
  /** Já existe backup no Drive e o usuário ainda não escolheu entre recuperar ou manter a biblioteca atual: o automático fica parado. */
  awaitingDecision: boolean;
  /** O automático foi pausado porque o novo backup teria bem menos dados que o do Drive (ou o do Drive não pôde ser lido). */
  autoBlocked: boolean;
  busy: Busy;
  message: { kind: "success" | "error"; text: string } | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  /** Devolve um aviso se a troca do backup do Drive precisa de confirmação; `backupNow(true)` confirma e substitui. */
  backupNow: (force?: boolean) => Promise<OverwriteWarning | null>;
  /** Escolha "manter a biblioteca atual": libera o backup automático. */
  keepCurrentLibrary: () => Promise<void>;
  exportFile: () => Promise<void>;
  restoreFromDrive: () => Promise<void>;
  clearMessage: () => void;
};

const Ctx = createContext<BackupContextValue | null>(null);

const lastKey = (uid: string) => `seenlist.backup.last.${uid}`;
const connKey = (uid: string) => `seenlist.backup.drive.${uid}`;
/** Marca "backup encontrado na 1ª conexão, aguardando a decisão do usuário" (persistida: sobrevive a fechar o app). */
const holdKey = (uid: string) => `seenlist.backup.hold.${uid}`;

export function BackupProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const { locale } = useTranslation();
  const { isPremium } = usePremium();
  const userId = session?.user?.id ?? null;
  const tx = useCallback((k: BackupStringKey) => backupText(locale, k), [locale]);

  const [lastBackupAt, setLastBackupAt] = useState<Date | null>(null);
  const [connected, setConnected] = useState(false);
  const [awaitingDecision, setAwaitingDecision] = useState(false);
  const [autoBlocked, setAutoBlocked] = useState(false);
  const [busy, setBusy] = useState<Busy>("idle");
  const [message, setMessage] = useState<BackupContextValue["message"]>(null);
  const running = useRef(false);
  const lastFailAt = useRef(0);
  const driveConfigured = isDriveConfigured();

  // Carrega o estado salvo deste usuário neste aparelho.
  useEffect(() => {
    setLastBackupAt(null);
    setConnected(false);
    setAwaitingDecision(false);
    setAutoBlocked(false);
    if (!userId) return;
    let alive = true;
    (async () => {
      try {
        const [last, conn, hold] = await Promise.all([
          AsyncStorage.getItem(lastKey(userId)),
          AsyncStorage.getItem(connKey(userId)),
          AsyncStorage.getItem(holdKey(userId)),
        ]);
        if (!alive) return;
        if (last) setLastBackupAt(new Date(last));
        // A decisão pendente entra ANTES de "conectado" para o automático nunca disparar sem ela.
        setAwaitingDecision(hold === "1");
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

  const releaseHold = useCallback(async () => {
    if (!userId) return;
    try {
      await AsyncStorage.removeItem(holdKey(userId));
    } catch {
      /* se não der para apagar, na próxima abertura o app só pergunta de novo (lado seguro) */
    }
    setAwaitingDecision(false);
  }, [userId]);

  /**
   * Gera o ZIP e grava no Drive. `silent` = backup automático (sem mensagens).
   * Sem `force`, só troca o backup do Drive se o novo não for suspeitamente menor;
   * caso contrário devolve o aviso e NÃO grava nada.
   */
  const runBackup = useCallback(
    async (silent: boolean, force = false): Promise<OverwriteWarning | null> => {
      if (!userId || !isPremium || running.current) return null;
      running.current = true;
      if (!silent) {
        setBusy("backup");
        setMessage(null);
      }
      try {
        const { zip, counts } = await exportBackup(userId);
        if (!force) {
          const warning = await checkOverwrite(counts);
          if (warning) {
            if (silent) {
              lastFailAt.current = Date.now();
              setAutoBlocked(true);
            }
            return warning;
          }
        }
        const savedAt = await uploadBackup(zip);
        await saveLast(savedAt);
        setAutoBlocked(false);
        if (!silent) setMessage({ kind: "success", text: tx("backupOk") });
      } catch (e) {
        lastFailAt.current = Date.now();
        if (!silent) setMessage({ kind: "error", text: errorText(e) });
      } finally {
        running.current = false;
        if (!silent) setBusy("idle");
      }
      return null;
    },
    [userId, isPremium, saveLast, tx, errorText],
  );

  // Automático: o próprio app dispara (ao abrir e ao voltar para o primeiro plano).
  useEffect(() => {
    if (!userId || !isPremium || !connected || awaitingDecision) return;
    const maybeRun = () => {
      const due = !lastBackupAt || Date.now() - lastBackupAt.getTime() >= AUTO_INTERVAL_MS;
      const cooled = Date.now() - lastFailAt.current >= RETRY_AFTER_FAIL_MS;
      if (due && cooled) void runBackup(true);
    };
    maybeRun();
    const sub = AppState.addEventListener("change", (s) => s === "active" && maybeRun());
    return () => sub.remove();
  }, [userId, isPremium, connected, awaitingDecision, lastBackupAt, runBackup]);

  const connect = useCallback(async () => {
    if (!userId || !isPremium) return;
    setBusy("connecting");
    setMessage(null);
    try {
      await connectDrive();
      // ANTES de liberar o automático: existe backup no Drive? Se a consulta falhar, NÃO conecta
      // (cai no catch) — falha de consulta nunca é tratada como "não há backup".
      const existing = await findBackup(false);
      if (existing) {
        // Backup anterior (outro aparelho/reinstalação/conta nova): o automático só começa depois da escolha do usuário.
        // Sem catch de propósito: se não der para gravar a pausa, não conecta.
        await AsyncStorage.setItem(holdKey(userId), "1");
        setAwaitingDecision(true);
        await saveLast(existing.modifiedTime);
      } else {
        await releaseHold(); // sem backup no Drive: nenhuma pausa antiga deve continuar valendo
      }
      await AsyncStorage.setItem(connKey(userId), "1").catch(() => {});
      setConnected(true);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy("idle");
    }
  }, [userId, isPremium, saveLast, errorText, releaseHold]);

  const disconnect = useCallback(async () => {
    if (!userId) return;
    await disconnectDrive();
    await AsyncStorage.removeItem(connKey(userId)).catch(() => {});
    await releaseHold(); // ao reconectar, a verificação do backup existente roda de novo
    setAutoBlocked(false);
    setConnected(false);
  }, [userId, releaseHold]);

  // `force === true` (e não "qualquer valor"): evita que um evento de toque passado direto vire confirmação.
  const backupNow = useCallback((force?: boolean) => runBackup(false, force === true), [runBackup]);

  const keepCurrentLibrary = useCallback(() => releaseHold(), [releaseHold]);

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
        await releaseHold(); // o backup não existe mais: nada a decidir
        setMessage({ kind: "error", text: tx("noBackup") });
        return;
      }
      const zip = await downloadBackup(file.id);
      const report = await restoreBackup(zip, userId);
      // Restauração completa = decisão tomada; com falhas parciais mantém a pausa (dá para tentar de novo).
      if (report.failed.length === 0) await releaseHold();
      setMessage(
        report.failed.length > 0 ? { kind: "error", text: tx("restorePartial") } : { kind: "success", text: tx("restoreOk") },
      );
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      running.current = false;
      setBusy("idle");
    }
  }, [userId, isPremium, tx, errorText, releaseHold]);

  const value = useMemo<BackupContextValue>(
    () => ({
      lastBackupAt,
      driveConfigured,
      connected,
      awaitingDecision,
      autoBlocked,
      busy,
      message,
      connect,
      disconnect,
      backupNow,
      keepCurrentLibrary,
      exportFile,
      restoreFromDrive,
      clearMessage: () => setMessage(null),
    }),
    [
      lastBackupAt,
      driveConfigured,
      connected,
      awaitingDecision,
      autoBlocked,
      busy,
      message,
      connect,
      disconnect,
      backupNow,
      keepCurrentLibrary,
      exportFile,
      restoreFromDrive,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBackup(): BackupContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBackup fora do BackupProvider");
  return v;
}

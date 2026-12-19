import type { Locale } from "@/lib/i18n/translations";

type Dict = Record<string, string>;

const ptBR: Dict = {
  sectionTitle: "Backup",
  connectHint: "Conecte sua conta Google para guardar o backup no seu Google Drive.",
  notConfigured: "O backup no Google Drive ainda não está disponível nesta versão.",
  connect: "Conectar Google Drive",
  disconnect: "Desconectar Google Drive",
  backupNow: "Fazer backup agora",
  exportFile: "Exportar arquivo",
  restore: "Restaurar do Google Drive",
  lastBackup: "Último backup",
  never: "Ainda não há backup",
  working: "Aguarde…",
  backupOk: "Backup concluído.",
  exportOk: "Arquivo gerado.",
  restoreConfirmTitle: "Restaurar backup?",
  restoreConfirmBody: "Os itens do backup que faltam no app serão adicionados. Nada do que você já tem será apagado ou substituído.",
  restoreConfirmYes: "Restaurar",
  cancel: "Cancelar",
  restoreOk: "Restauração concluída. Feche e abra o app para ver tudo atualizado.",
  restorePartial: "A restauração terminou, mas algumas partes falharam. Você pode tentar de novo com segurança.",
  noBackup: "Nenhum backup encontrado no seu Google Drive.",
  invalidBackup: "O arquivo de backup está inválido ou foi criado por uma versão mais nova do app.",
  errCancelled: "Conexão cancelada.",
  errAuth: "Não foi possível entrar na conta Google. Conecte novamente.",
  errUnavailable: "Os serviços do Google não estão disponíveis neste aparelho.",
  errNetwork: "Sem conexão. Tente novamente.",
  errGeneric: "Não foi possível concluir. Tente novamente.",
  settingsRow: "Último backup",
};

const en: Dict = {
  sectionTitle: "Backup",
  connectHint: "Connect your Google account to keep your backup in your Google Drive.",
  notConfigured: "Google Drive backup is not available in this version yet.",
  connect: "Connect Google Drive",
  disconnect: "Disconnect Google Drive",
  backupNow: "Back up now",
  exportFile: "Export file",
  restore: "Restore from Google Drive",
  lastBackup: "Last backup",
  never: "No backup yet",
  working: "Please wait…",
  backupOk: "Backup complete.",
  exportOk: "File created.",
  restoreConfirmTitle: "Restore backup?",
  restoreConfirmBody: "Items from the backup that are missing in the app will be added. Nothing you already have will be deleted or replaced.",
  restoreConfirmYes: "Restore",
  cancel: "Cancel",
  restoreOk: "Restore complete. Close and reopen the app to see everything updated.",
  restorePartial: "Restore finished, but some parts failed. It is safe to try again.",
  noBackup: "No backup found in your Google Drive.",
  invalidBackup: "The backup file is invalid or was created by a newer version of the app.",
  errCancelled: "Connection cancelled.",
  errAuth: "Could not sign in to Google. Connect again.",
  errUnavailable: "Google services are not available on this device.",
  errNetwork: "No connection. Try again.",
  errGeneric: "Could not complete. Try again.",
  settingsRow: "Last backup",
};

const es: Dict = {
  sectionTitle: "Copia de seguridad",
  connectHint: "Conecta tu cuenta de Google para guardar la copia en tu Google Drive.",
  notConfigured: "La copia en Google Drive aún no está disponible en esta versión.",
  connect: "Conectar Google Drive",
  disconnect: "Desconectar Google Drive",
  backupNow: "Hacer copia ahora",
  exportFile: "Exportar archivo",
  restore: "Restaurar desde Google Drive",
  lastBackup: "Última copia",
  never: "Aún no hay copia",
  working: "Espera…",
  backupOk: "Copia completada.",
  exportOk: "Archivo creado.",
  restoreConfirmTitle: "¿Restaurar copia?",
  restoreConfirmBody: "Se añadirán los elementos de la copia que falten en la app. No se borrará ni reemplazará nada de lo que ya tienes.",
  restoreConfirmYes: "Restaurar",
  cancel: "Cancelar",
  restoreOk: "Restauración completada. Cierra y abre la app para ver todo actualizado.",
  restorePartial: "La restauración terminó, pero algunas partes fallaron. Puedes intentarlo de nuevo con seguridad.",
  noBackup: "No se encontró ninguna copia en tu Google Drive.",
  invalidBackup: "El archivo de copia no es válido o fue creado por una versión más nueva de la app.",
  errCancelled: "Conexión cancelada.",
  errAuth: "No se pudo iniciar sesión en Google. Conecta de nuevo.",
  errUnavailable: "Los servicios de Google no están disponibles en este dispositivo.",
  errNetwork: "Sin conexión. Inténtalo de nuevo.",
  errGeneric: "No se pudo completar. Inténtalo de nuevo.",
  settingsRow: "Última copia",
};

export type BackupStringKey = keyof typeof ptBR;

export function backupText(locale: Locale | string, key: BackupStringKey): string {
  const l = String(locale).toLowerCase();
  const dict = l.startsWith("pt") ? ptBR : l.startsWith("es") ? es : en;
  return dict[key] ?? ptBR[key] ?? key;
}

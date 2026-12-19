import { Alert, Linking, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "@/lib/supabase";
import { MANAGE_SUBSCRIPTIONS_URL } from "@/lib/premium/products";
import { deleteDriveBackup } from "@/lib/premium/backup/drive";

type Dict = Record<string, string>;

const ptBR: Dict = {
  confirmTitle: "Excluir conta",
  confirmBody:
    "Sua conta e os dados que o SeenList controla (perfil, biblioteca, avaliações, listas, favoritos e arquivos enviados) serão excluídos de forma permanente.\n\n" +
    "Se você tem backup no Google Drive, o app tentará remover o arquivo SeenList-backup.zip, mas isso pode não ser confirmado e os arquivos podem continuar no seu Drive.",
  confirmSubs:
    "\n\nAssinatura Premium: excluir a conta NÃO cancela uma assinatura da App Store; cancele você mesmo nos Ajustes do iPhone. Em assinaturas do Google Play, as cobranças futuras serão interrompidas.",
  confirmYes: "Excluir definitivamente",
  cancel: "Cancelar",
  failTitle: "Não foi possível excluir",
  fail: "Sua conta foi mantida. Tente novamente em instantes.",
  doneTitle: "Conta excluída",
  groupAccount: "CONTA E DADOS DO SEENLIST",
  groupDrive: "BACKUP NO GOOGLE DRIVE",
  groupSub: "ASSINATURA NA LOJA",
  accountDone: "Sua conta e os dados controlados pelo SeenList foram excluídos.",
  driveRemoved: "O arquivo de backup SeenList-backup.zip foi removido.",
  driveUnconfirmed:
    "Não foi possível confirmar a remoção. Os arquivos de backup podem continuar no seu Drive — procure por SeenList-backup.zip e exclua. Para revogar o acesso do app: myaccount.google.com/permissions.",
  googleStopped: "As cobranças futuras foram interrompidas.",
  googleFailed:
    "Não foi possível confirmar o cancelamento e a cobrança pode continuar. Cancele em Play Store → Pagamentos e assinaturas → Assinaturas.",
  appleManual:
    "NÃO foi cancelada pela exclusão da conta. Cancele em Ajustes do iPhone → seu nome → Assinaturas.",
  manage: "Gerenciar assinatura",
  ok: "OK",
};
const en: Dict = {
  confirmTitle: "Delete account",
  confirmBody:
    "Your account and the data SeenList controls (profile, library, reviews, lists, favorites and uploaded files) will be permanently deleted.\n\n" +
    "If you have a Google Drive backup, the app will try to remove SeenList-backup.zip, but this may not be confirmed and the files may remain in your Drive.",
  confirmSubs:
    "\n\nPremium subscription: deleting the account does NOT cancel an App Store subscription; cancel it yourself in iPhone Settings. For Google Play subscriptions, future charges will be stopped.",
  confirmYes: "Delete permanently",
  cancel: "Cancel",
  failTitle: "Could not delete",
  fail: "Your account was kept. Please try again shortly.",
  doneTitle: "Account deleted",
  groupAccount: "ACCOUNT AND SEENLIST DATA",
  groupDrive: "GOOGLE DRIVE BACKUP",
  groupSub: "STORE SUBSCRIPTION",
  accountDone: "Your account and the data controlled by SeenList were deleted.",
  driveRemoved: "The backup file SeenList-backup.zip was removed.",
  driveUnconfirmed:
    "Removal could not be confirmed. Backup files may remain in your Drive — look for SeenList-backup.zip and delete it. To revoke the app's access: myaccount.google.com/permissions.",
  googleStopped: "Future charges were stopped.",
  googleFailed:
    "Cancellation could not be confirmed and billing may continue. Cancel in Play Store → Payments & subscriptions → Subscriptions.",
  appleManual:
    "NOT cancelled by deleting the account. Cancel in iPhone Settings → your name → Subscriptions.",
  manage: "Manage subscription",
  ok: "OK",
};
const es: Dict = {
  confirmTitle: "Eliminar cuenta",
  confirmBody:
    "Tu cuenta y los datos que SeenList controla (perfil, biblioteca, reseñas, listas, favoritos y archivos subidos) se eliminarán de forma permanente.\n\n" +
    "Si tienes copia en Google Drive, la app intentará quitar SeenList-backup.zip, pero puede que no se confirme y los archivos sigan en tu Drive.",
  confirmSubs:
    "\n\nSuscripción Premium: eliminar la cuenta NO cancela una suscripción de la App Store; cancélala tú en Ajustes del iPhone. En suscripciones de Google Play se detendrán los cobros futuros.",
  confirmYes: "Eliminar definitivamente",
  cancel: "Cancelar",
  failTitle: "No se pudo eliminar",
  fail: "Tu cuenta se mantuvo. Inténtalo de nuevo en unos instantes.",
  doneTitle: "Cuenta eliminada",
  groupAccount: "CUENTA Y DATOS DE SEENLIST",
  groupDrive: "COPIA EN GOOGLE DRIVE",
  groupSub: "SUSCRIPCIÓN EN LA TIENDA",
  accountDone: "Tu cuenta y los datos controlados por SeenList se eliminaron.",
  driveRemoved: "Se quitó el archivo de copia SeenList-backup.zip.",
  driveUnconfirmed:
    "No se pudo confirmar la eliminación. Los archivos de copia pueden seguir en tu Drive — busca SeenList-backup.zip y elimínalo. Para revocar el acceso de la app: myaccount.google.com/permissions.",
  googleStopped: "Se detuvieron los cobros futuros.",
  googleFailed:
    "No se pudo confirmar la cancelación y el cobro puede continuar. Cancela en Play Store → Pagos y suscripciones → Suscripciones.",
  appleManual:
    "NO se canceló al eliminar la cuenta. Cancela en Ajustes del iPhone → tu nombre → Suscripciones.",
  manage: "Gestionar suscripción",
  ok: "OK",
};

function tr(locale: string, key: string): string {
  const l = String(locale).toLowerCase();
  const d = l.startsWith("pt") ? ptBR : l.startsWith("es") ? es : en;
  return d[key] ?? ptBR[key] ?? key;
}

type ServerResult = {
  ok?: boolean;
  accountDeleted?: boolean;
  seenlistDataDeleted?: boolean;
  subscription?: { google?: "none" | "stopped" | "failed"; appleManual?: boolean };
};

function confirmDeletion(locale: string, isPremium: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      tr(locale, "confirmTitle"),
      tr(locale, "confirmBody") + (isPremium ? tr(locale, "confirmSubs") : ""),
      [
        { text: tr(locale, "cancel"), style: "cancel", onPress: () => resolve(false) },
        { text: tr(locale, "confirmYes"), style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

function showSummary(locale: string, lines: string[], offerManage: boolean): Promise<void> {
  return new Promise((resolve) => {
    const buttons = [{ text: tr(locale, "ok"), onPress: () => resolve() }] as {
      text: string;
      onPress: () => void;
    }[];
    if (offerManage) {
      buttons.unshift({
        text: tr(locale, "manage"),
        onPress: () => {
          Linking.openURL(MANAGE_SUBSCRIPTIONS_URL.ios).catch(() => {});
          resolve();
        },
      });
    }
    Alert.alert(tr(locale, "doneTitle"), lines.join("\n\n"), buttons, { cancelable: false });
  });
}

/**
 * Exclusão iniciada no app (N5). Devolve true quando a conta foi excluída
 * (o chamador deve levar o usuário ao login). Em falha a conta é mantida.
 */
export async function runAccountDeletion(opts: {
  locale: string;
  userId: string;
  isPremium: boolean;
  signOut: () => Promise<void>;
}): Promise<boolean> {
  const { locale, userId, isPremium, signOut } = opts;
  if (!(await confirmDeletion(locale, isPremium))) return false;

  let result: ServerResult | null = null;
  try {
    const { data, error } = await supabase.functions.invoke("account-delete", { body: { confirm: true } });
    if (!error) result = data as ServerResult;
  } catch {
    result = null;
  }
  if (!result || result.ok !== true || !result.accountDeleted || !result.seenlistDataDeleted) {
    Alert.alert(tr(locale, "failTitle"), tr(locale, "fail"));
    return false;
  }

  // Estado 3 (arquivos externos): melhor esforço, só DEPOIS da exclusão confirmada.
  const drive = await deleteDriveBackup();

  try {
    await AsyncStorage.multiRemove([`seenlist.backup.last.${userId}`, `seenlist.backup.drive.${userId}`]);
  } catch {
    /* não crítico */
  }
  try {
    await signOut();
  } catch {
    /* a sessão já não existe no servidor */
  }

  const sub = result.subscription ?? {};
  // Três blocos separados: conta/dados, backup externo, assinatura na loja.
  const lines = [tr(locale, "groupAccount") + "\n" + tr(locale, "accountDone")];
  lines.push(tr(locale, "groupDrive") + "\n" + tr(locale, drive === "removed" ? "driveRemoved" : "driveUnconfirmed"));
  const apple = sub.appleManual === true;
  const subLines: string[] = [];
  if (sub.google === "stopped") subLines.push(tr(locale, "googleStopped"));
  if (sub.google === "failed") subLines.push(tr(locale, "googleFailed"));
  if (apple) subLines.push(tr(locale, "appleManual"));
  if (subLines.length > 0) lines.push(tr(locale, "groupSub") + "\n" + subLines.join("\n"));
  await showSummary(locale, lines, apple && Platform.OS === "ios");
  return true;
}

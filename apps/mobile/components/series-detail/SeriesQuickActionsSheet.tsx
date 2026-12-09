import { useState } from "react";
import { View, Modal, Pressable, TextInput, Share, KeyboardAvoidingView, Platform, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import type { LibraryStatus } from "@seenlist/types";
import { useMyLists } from "@/lib/useMyLists";
import { addToList as addSeriesToList } from "@/lib/lists";
import { removeSeries } from "@/lib/useSeriesDetails";
import { hapticTick, hapticWarning } from "@/lib/haptics";
import { Text, Skeleton, Glass } from "@/components/ui";
import { colors, radius, spacing, scrim, fontSize } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { RecommendSheet } from "../social/RecommendSheet";
import { getSeriesMenuStatusActions } from "@/lib/seriesMenuActions";

export interface SeriesQuickActionsSheetProps {
  seriesId: number;
  seriesTitle: string;
  currentStatus: LibraryStatus | null;
  /** Quantos episódios o usuário já marcou — distingue série nunca tocada de série derivada "Assistindo" (sem linha em `series_status`). */
  watchedCount: number;
  /** Se a série já tem pelo menos um episódio lançado — "Começar a assistir" só aparece com isso (ver `lib/seriesMenuActions.ts`). */
  hasAiredEpisode: boolean;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onSetStatus: (status: LibraryStatus) => void;
  /**
   * FASE 2 (consistência visual sistêmica, Task 9 "ações e feedback",
   * 2026-09-26) — antes era `onRemove: () => void`, chamado pelo pai
   * ANTES de a remoção terminar (o pai fechava a folha na hora e só
   * navegava de volta quando a promise resolvia — sem nenhum feedback
   * de carregamento nesse meio-tempo). Agora o próprio sheet chama
   * `removeSeries` (mesmo padrão de `MovieQuickActionsSheet.tsx`,
   * que já fazia assim) e mostra "Removendo…"; `onRemoved` só roda
   * DEPOIS, pro pai navegar.
   */
  onRemoved: () => void;
  onClose: () => void;
}

type SheetView = "menu" | "pick-list";

/**
 * TASK-098/106 — porta fiel de `SeriesQuickActionsSheet.tsx` do web.
 * "Adicionar a lista" (TASK-106) entrou agora que a feature de
 * listas existe — mesmo fluxo de duas telas do web: menu principal
 * → escolher lista (ou criar uma nova ali mesmo).
 */
export function SeriesQuickActionsSheet({
  seriesId,
  seriesTitle,
  currentStatus,
  watchedCount,
  hasAiredEpisode,
  isFavorite,
  onToggleFavorite,
  onSetStatus,
  onRemoved,
  onClose,
}: SeriesQuickActionsSheetProps) {
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [view, setView] = useState<SheetView>("menu");
  const { lists, isLoading: listsLoading, creating, create } = useMyLists();
  const [showNewListForm, setShowNewListForm] = useState(false);
  const [newListName, setNewListName] = useState("");
  const [addedListId, setAddedListId] = useState<string | null>(null);
  const [showRecommend, setShowRecommend] = useState(false);
  const statusActions = getSeriesMenuStatusActions({ status: currentStatus, watchedCount, hasAiredEpisode });
  /*
   * "Remover série" apaga as linhas de `watched_episodes` e de `series_status` (ver `removeSeriesFromLibrary`).
   * Em série que o usuário nunca adicionou (sem status gravado e sem nenhum episódio marcado) não há nada pra apagar,
   * então a ação não aparece — por exemplo, ao abrir uma série de "Destaques" que não está na biblioteca.
   * `watchedCount > 0` cobre a série derivada "Assistindo" (sem linha em `series_status`, mas com episódios marcados).
   */
  const canRemove = currentStatus !== null || watchedCount > 0;

  async function handleShare() {
    try {
      await Share.share({ message: seriesTitle, title: seriesTitle });
    } catch (error) {
      console.error("[SeriesQuickActionsSheet] Falha ao compartilhar", error);
    }
    onClose();
  }

  async function handleAddToList(listId: string) {
    hapticTick();
    try {
      await addSeriesToList(listId, "series", seriesId);
      setAddedListId(listId);
    } catch (error) {
      console.error("[SeriesQuickActionsSheet] Falha ao adicionar à lista", error);
    }
  }

  async function handleCreateAndAdd() {
    if (!newListName.trim()) return;
    hapticTick();
    const ok = await create(newListName);
    if (ok) setNewListName("");
    setShowNewListForm(false);
  }

  async function handleRemove() {
    hapticWarning();
    setRemoving(true);
    try {
      await removeSeries(seriesId);
      onRemoved();
    } catch (error) {
      console.error("[SeriesQuickActionsSheet] Falha ao remover série", error);
      setRemoving(false);
    }
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      {/* TASK-176 (achado real, comparado com CreatePostButton.tsx que já funcionava) — o `KeyboardAvoidingView` precisa ser filho DIRETO do `Modal`, sem nenhum `Pressable`/View extra o envolvendo, ou o cálculo de altura no Android não funciona direito. O "tocar fora fecha" virou um `Pressable` de fundo separado (posição absoluta, atrás da folha), não mais um wrapper por cima do KeyboardAvoidingView. */}
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        {/* Vidro `dark` + `border-t border-white/10`, como no web — ver o comentário em `styles.sheet`. */}
        <Glass style={[styles.sheet, { paddingBottom: spacing.lg + insets.bottom }]} variant="dark">
          {confirmingRemove ? (
            <View style={styles.confirm}>
              <Text style={styles.confirmTitle}>{t("series.removeThisSeries")}</Text>
              <Text variant="muted" style={styles.confirmMessage}>
                {t("series.removeSeriesMessage", { title: seriesTitle })}
              </Text>
              <View style={styles.confirmButtons}>
                <Pressable style={styles.confirmCancelButton} onPress={() => setConfirmingRemove(false)}>
                  <Text>{t("common.cancel")}</Text>
                </Pressable>
                <Pressable style={styles.confirmRemoveButton} onPress={handleRemove} disabled={removing}>
                  <Text style={styles.confirmRemoveText}>{removing ? t("common.removing") : t("common.remove")}</Text>
                </Pressable>
              </View>
            </View>
          ) : view === "pick-list" ? (
            <View>
              <View style={styles.pickListHeader}>
                <Pressable onPress={() => setView("menu")} hitSlop={8}>
                  <Feather name="arrow-left" size={16} color={colors.muted} />
                </Pressable>
                <Text numberOfLines={1} variant="muted" style={styles.sheetTitle}>
                  {t("movie.addToListTitle", { title: seriesTitle })}
                </Text>
              </View>

              {listsLoading && (
                <View style={styles.loadingListsSkeleton}>
                  <Skeleton width="100%" height={16} />
                  <Skeleton width="80%" height={16} />
                </View>
              )}

              {!listsLoading && lists && lists.length === 0 && !showNewListForm && (
                <Text variant="muted" style={styles.loadingLists}>
                  {t("movie.noListsYet")}
                </Text>
              )}

              {/*
                CORREÇÃO (2026-09-10, auditoria — ícone de "adicionar a
                lista" era `Feather "list"` — lista lisa, sem "+". O web
                usa `ListPlus` do lucide; `MaterialCommunityIcons
                "playlist-plus"` é o mais parecido disso disponível.
              */}
              {lists?.map((list) => (
                <Pressable key={list.id} style={styles.actionRow} onPress={() => handleAddToList(list.id)}>
                  {addedListId === list.id ? (
                    <Feather name="check" size={16} color={colors.primary} />
                  ) : (
                    <MaterialCommunityIcons name="playlist-plus" size={18} color={colors.text} />
                  )}
                  <Text style={[styles.actionLabel, addedListId === list.id && { color: colors.primary }]}>{list.name}</Text>
                </Pressable>
              ))}

              {showNewListForm ? (
                <View style={styles.newListForm}>
                  <TextInput
                    autoFocus
                    value={newListName}
                    onChangeText={setNewListName}
                    placeholder={t("profile.listNamePlaceholder")}
                    placeholderTextColor={colors.muted}
                    maxLength={80}
                    style={styles.newListInput}
                  />
                  <Pressable hitSlop={8} style={styles.newListSaveButton} onPress={handleCreateAndAdd} disabled={!newListName.trim() || creating}>
                    <Feather name="check" size={16} color={colors.background} />
                  </Pressable>
                </View>
              ) : (
                <Pressable style={styles.actionRow} onPress={() => setShowNewListForm(true)}>
                  <Feather name="plus" size={16} color={colors.primary} />
                  <Text style={[styles.actionLabel, { color: colors.primary }]}>{t("profile.createNewList")}</Text>
                </Pressable>
              )}
            </View>
          ) : (
            <View>
              <Text numberOfLines={1} variant="muted" style={styles.sheetTitle}>
                {seriesTitle}
              </Text>

              <ActionRow
                icon="heart"
                label={isFavorite ? t("profile.removeFromFavorites") : t("profile.addToFavorites")}
                active={isFavorite}
                onPress={onToggleFavorite}
              />
              <Pressable style={styles.actionRow} onPress={() => setView("pick-list")}>
                <MaterialCommunityIcons name="playlist-plus" size={18} color={colors.text} />
                <Text style={styles.actionLabel}>{t("movie.addToList")}</Text>
              </Pressable>
              {/* Ações de status conforme a situação da série — ver `lib/seriesMenuActions.ts` (regras e motivo de cada uma). */}
              {statusActions.includes("startWatching") && (
                <ActionRow icon="play" label={t("series.startWatching")} onPress={() => onSetStatus("watching")} />
              )}
              {statusActions.includes("resumeWatching") && (
                <ActionRow icon="play" label={t("series.resumeWatching")} onPress={() => onSetStatus("watching")} />
              )}
              {statusActions.includes("wantToWatch") && (
                <ActionRow icon="clock" label={t("seriesCategory.wantToWatch")} onPress={() => onSetStatus("want_to_watch")} />
              )}
              {statusActions.includes("removeFromWatchLater") && (
                <ActionRow icon="clock" label={t("series.removeFromWatchLater")} onPress={() => onSetStatus("want_to_watch")} />
              )}
              <ActionRow icon="send" label={t("social.recommendToSomeone")} onPress={() => setShowRecommend(true)} />
              {statusActions.includes("stopWatching") && (
                <ActionRow icon="pause-circle" label={t("series.stopWatching")} onPress={() => onSetStatus("paused")} />
              )}
              {canRemove && (
                <ActionRow icon="trash-2" label={t("series.removeSeries")} danger onPress={() => setConfirmingRemove(true)} />
              )}
              <ActionRow icon="share-2" label={t("social.share")} onPress={handleShare} />

              <Pressable style={styles.cancelButton} onPress={onClose}>
                <Feather name="x" size={16} color={colors.muted} />
                <Text variant="muted">{t("common.cancel")}</Text>
              </Pressable>
            </View>
          )}
        </Glass>
      </KeyboardAvoidingView>

      {showRecommend && (
        <RecommendSheet
          mediaType="series"
          mediaId={seriesId}
          mediaTitle={seriesTitle}
          onClose={() => setShowRecommend(false)}
        />
      )}
    </Modal>
  );
}

function ActionRow({
  icon,
  label,
  onPress,
  active,
  danger,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  onPress: () => void;
  active?: boolean;
  danger?: boolean;
}) {
  const color = danger ? colors.danger : active ? colors.danger : colors.text;
  return (
    <Pressable style={styles.actionRow} onPress={onPress}>
      <Feather name={icon} size={16} color={color} />
      <Text style={[styles.actionLabel, { color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: scrim.modal,
  },
  /**
   * PORTE DO WEB (2026-09-09, comparado no print) — a folha era
   * `colors.surface` chapado. No `SeriesQuickActionsSheet.tsx` do web
   * ela é vidro: `border-t border-white/10 backdrop-blur-[18px]
   * backdrop-saturate-[180%]` sobre
   * `radial(75% 100% at 14% 15%, rgba(255,255,255,0.17), transparent 60%),
   * rgba(20,22,30,0.85)` — que é a receita `dark` do `Glass`, valor por
   * valor. `rounded-t-2xl` = 16 e `p-4` = 16 já batiam.
   */
  sheet: {
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: spacing.md,
    paddingBottom: spacing.lg,
  },
  /** `mb-2 px-2 text-xs font-medium` do web — o respiro lateral é 8 e o de baixo 8. */
  // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.xs` (era literal 12, mesmo valor).
  sheetTitle: {
    paddingHorizontal: 8,
    marginBottom: 8,
    fontSize: fontSize.xs,
    fontWeight: "600",
  },
  pickListHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  loadingLists: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
  },
  loadingListsSkeleton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  newListForm: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.xs,
  },
  newListInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm - 2,
    // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.sm` (era literal 14, mesmo valor).
    fontSize: fontSize.sm,
    color: colors.text,
  },
  newListSaveButton: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  /**
   * `flex items-center gap-3 rounded-lg px-3 py-3 text-sm` do web. As
   * quatro medidas estavam menores — respiro 8 (contra 12), raio 10
   * (contra 8) e padding 8/10 (contra 12/12) —, e era isso que fazia as
   * linhas ficarem visivelmente mais apertadas que as do web no print.
   */
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.sm` (era literal 14, mesmo valor).
  actionLabel: {
    fontSize: fontSize.sm,
  },
  /** `mt-2` = 8 (era `spacing.xs` = 4), `gap-2` = 8, `rounded-lg` = 8, `py-3` = 12. */
  cancelButton: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 12,
  },
  confirm: {
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.sm` (era literal 14, mesmo valor).
  confirmTitle: {
    fontSize: fontSize.sm,
    color: colors.text,
  },
  confirmMessage: {
    textAlign: "center",
  },
  confirmButtons: {
    flexDirection: "row",
    gap: spacing.sm,
    width: "100%",
  },
  confirmCancelButton: {
    flex: 1,
    alignItems: "center",
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  confirmRemoveButton: {
    flex: 1,
    alignItems: "center",
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.md,
    backgroundColor: colors.danger,
  },
  confirmRemoveText: {
    color: "#FFFFFF",
    fontWeight: "700",
  },
});

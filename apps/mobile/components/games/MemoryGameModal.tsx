import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  Modal,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "@/components/ui";
import { Avatar } from "@/components/common/Avatar";
import { useAuth } from "@/lib/auth/AuthProvider";
import { tmdbImageUrl } from "@/lib/library";
import {
  DECK_SIZE,
  PAIRS,
  buildDeck,
  fetchMemoryRanking,
  isNoPostersError,
  loadMemoryPosters,
  saveBestIfBetter,
  startMemoryGame,
  submitMemoryGame,
  useMemoryGameBest,
  type MemoryPoster,
  type MemoryRankRow,
  type MemorySubmitResult,
} from "@/lib/memoryGame";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { colors, fontSize, radius, spacing } from "@/lib/theme";

/**
 * NOVO (a pedido, 2026-12-10 — "gostei do jogo da memória", ranking global
 * Top 10, abertura "cartas saem do botão") — tela cheia do jogo da memória:
 * 12 cartas (6 pares de pôsteres em alta), contador de jogadas, aba
 * "Ranking" e resultado no fim da partida.
 *
 * - Abertura: as 12 cartas voam do botão que abriu o jogo (`origin`, centro
 *   dele em coordenadas da janela) até a grade, uma por uma. Com "reduzir
 *   movimento" ligado, aparecem direto.
 * - Virar carta: cada FACE gira sozinha (verso 0→180°, frente 180→360°, cada
 *   uma com a própria `perspective`) — mesma causa raiz do "Escolhe pra mim":
 *   o RN não tem `preserve-3d`, então `backfaceVisibility` só olha a rotação
 *   da PRÓPRIA face, não a do pai.
 * - Só `Animated` do React Native com driver nativo — nenhuma callback de
 *   worklet do Reanimated (histórico de crash documentado no projeto).
 * - Ranking validado no servidor (ver `lib/memoryGame.ts`).
 */

const LOGO = require("@/assets/images/splash-mark.png");

const GAP = 7;
const COLUMNS = 3;
/**
 * LAYOUT (2026-12-10, a pedido — "solução pra essa quantidade de espaço
 * vago", opção A): 3 colunas × 4 linhas, com o tamanho das cartas calculado
 * pelo espaço LIVRE da tela (largura E altura), em vez de 4×3 fixo pela
 * largura (que deixava ~30% da tela vazia embaixo). A proporção da carta
 * (altura/largura) fica entre `MIN_RATIO` e `MAX_RATIO`: 1.5 é o pôster
 * (2:3); em telas mais baixas a carta encurta até 1.35 antes de encolher
 * o tabuleiro todo.
 */
const MAX_RATIO = 1.5;
const MIN_RATIO = 1.35;
/** Altura reservada pro texto-dica acima do tabuleiro (linha ~16 + margem 8 + folga). */
const HINT_RESERVE = 28;
const FLIP_MS = 380;
const MISMATCH_MS = 800;
const ENTER_MS = 520;
const ENTER_STAGGER_MS = 55;
const ENTER_DELAY_MS = 120;

export interface MemoryGameOrigin {
  /** Centro do botão que abriu o jogo, em coordenadas da janela (`measureInWindow`). */
  x: number;
  y: number;
}

export interface MemoryGameModalProps {
  onClose: () => void;
  origin?: MemoryGameOrigin;
}

type Tab = "play" | "rank";
type LoadState = "loading" | "ready" | "error";
type RankState = { status: "loading" } | { status: "error" } | { status: "ok"; rows: MemoryRankRow[] };

interface FinishState {
  moves: number;
  result: MemorySubmitResult | null;
  /** `true` enquanto o envio ao servidor ainda não respondeu. */
  pending: boolean;
  localRecord: boolean;
}

export function MemoryGameModal({ onClose, origin }: MemoryGameModalProps) {
  const { t, locale } = useTranslation();
  const { session } = useAuth();
  const userId = session?.user?.id ?? null;
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const best = useMemoryGameBest(userId);

  const [tab, setTab] = useState<Tab>("play");
  const [loadState, setLoadState] = useState<LoadState>("loading");
  /** Texto do estado de erro: "conecte-se uma vez" (nunca baixou as cartas) ou falha genérica. */
  const [loadErrorKey, setLoadErrorKey] = useState<"memoryGame.loadError" | "memoryGame.needOnline">("memoryGame.loadError");
  const [deck, setDeck] = useState<MemoryPoster[]>([]);
  const [deckVersion, setDeckVersion] = useState(0);
  const [moves, setMoves] = useState(0);
  const [matched, setMatched] = useState<boolean[]>(() => new Array(DECK_SIZE).fill(false));
  const [finish, setFinish] = useState<FinishState | null>(null);
  const [rank, setRank] = useState<RankState>({ status: "loading" });
  const [boardOrigin, setBoardOrigin] = useState<{ x: number; y: number } | null>(null);
  /** Altura livre da área do jogo (abaixo dos chips), medida por `onLayout`. 0 = ainda não medida. */
  const [areaHeight, setAreaHeight] = useState(0);

  const reduceMotionRef = useRef(false);
  const firstRef = useRef<number | null>(null);
  const lockRef = useRef(false);
  const faceUpRef = useRef<boolean[]>(new Array(DECK_SIZE).fill(false));
  const movesRef = useRef(0);
  const pairsRef = useRef(0);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const enteredVersionRef = useRef(-1);
  const boardRef = useRef<View>(null);
  const finishFade = useRef(new Animated.Value(0)).current;

  const flips = useRef(Array.from({ length: DECK_SIZE }, () => new Animated.Value(0))).current;
  const enters = useRef(Array.from({ length: DECK_SIZE }, () => new Animated.Value(0))).current;

  const rows = DECK_SIZE / COLUMNS;
  const maxBoardWidth = width - spacing.md * 2;
  const maxCardW = (maxBoardWidth - GAP * (COLUMNS - 1)) / COLUMNS;
  // Altura máxima de cada carta pra as `rows` linhas + hint caberem na área livre (sem medir ainda: só a largura manda).
  const maxCardH = areaHeight > 0 ? (areaHeight - HINT_RESERVE - GAP * (rows - 1)) / rows : maxCardW * MAX_RATIO;
  const cardH = Math.min(maxCardW * MAX_RATIO, maxCardH);
  // Largura: a da tela, ou menos se a carta ficaria mais "magra" que 1:`MIN_RATIO` (assim ela encurta até MIN_RATIO antes de o tabuleiro encolher).
  const cardW = Math.min(maxCardW, cardH / MIN_RATIO);
  const boardWidth = cardW * COLUMNS + GAP * (COLUMNS - 1);
  const boardHeight = rows * cardH + (rows - 1) * GAP;

  const later = useCallback((fn: () => void, ms: number) => {
    timersRef.current.push(setTimeout(fn, ms));
  }, []);

  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((reduce) => {
        if (alive) reduceMotionRef.current = reduce;
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const timers = timersRef;
    return () => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    };
  }, []);

  /* ------------------------------------------------------------ nova partida */
  const startGame = useCallback(async () => {
    timersRef.current.forEach(clearTimeout);
    timersRef.current = [];
    firstRef.current = null;
    lockRef.current = false;
    faceUpRef.current = new Array(DECK_SIZE).fill(false);
    movesRef.current = 0;
    pairsRef.current = 0;
    flips.forEach((v) => v.setValue(0));
    enters.forEach((v) => v.setValue(0));
    finishFade.setValue(0);
    setMoves(0);
    setMatched(new Array(DECK_SIZE).fill(false));
    setFinish(null);
    setLoadState("loading");
    try {
      const pool = await loadMemoryPosters(locale);
      const next = buildDeck(pool);
      // Pré-carrega os pôsteres pra virar a carta já mostrando a imagem.
      next.forEach((poster) => {
        const url = tmdbImageUrl(poster.posterPath, "w342");
        if (url) Image.prefetch(url).catch(() => {});
      });
      setDeck(next);
      setDeckVersion((v) => v + 1);
      setLoadState("ready");
      if (userId) startMemoryGame().catch(() => {});
    } catch (error) {
      console.warn("[MemoryGameModal] Falha ao carregar os pôsteres", error);
      setLoadErrorKey(isNoPostersError(error) ? "memoryGame.needOnline" : "memoryGame.loadError");
      setLoadState("error");
    }
  }, [enters, finishFade, flips, locale, userId]);

  useEffect(() => {
    startGame();
    // Só na abertura — "Jogar de novo"/"Tentar de novo" chamam `startGame` direto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------------------------------------- posição da grade (animação) */
  const measureBoard = useCallback(() => {
    boardRef.current?.measureInWindow((x, y) => {
      setBoardOrigin((prev) => (prev && prev.x === x && prev.y === y ? prev : { x, y }));
    });
  }, []);

  /* ------------------------------------------------- abertura: cartas voando */
  useEffect(() => {
    if (loadState !== "ready" || tab !== "play" || deckVersion === 0) return;
    if (enteredVersionRef.current === deckVersion) return;
    if (reduceMotionRef.current) {
      enters.forEach((v) => v.setValue(1));
      enteredVersionRef.current = deckVersion;
      return;
    }
    if (!boardOrigin) return;
    enteredVersionRef.current = deckVersion;
    enters.forEach((v, i) => {
      Animated.timing(v, {
        toValue: 1,
        duration: ENTER_MS,
        delay: ENTER_DELAY_MS + i * ENTER_STAGGER_MS,
        easing: Easing.bezier(0.2, 0.9, 0.25, 1.1),
        useNativeDriver: true,
      }).start();
    });
  }, [boardOrigin, deckVersion, enters, loadState, tab]);

  /* ---------------------------------------------------------------- ranking */
  const loadRanking = useCallback(() => {
    if (!userId) return;
    setRank({ status: "loading" });
    fetchMemoryRanking()
      .then((rows) => {
        setRank({ status: "ok", rows });
        const mine = rows.find((row) => row.isMe);
        if (mine) saveBestIfBetter(userId, mine.moves).catch(() => {});
      })
      .catch((error) => {
        console.warn("[MemoryGameModal] Falha ao carregar o ranking", error);
        setRank({ status: "error" });
      });
  }, [userId]);

  const selectTab = useCallback(
    (next: Tab) => {
      setTab(next);
      if (next === "rank") loadRanking();
    },
    [loadRanking]
  );

  /* ------------------------------------------------------------- fim de jogo */
  const finishGame = useCallback(
    (finalMoves: number) => {
      setFinish({ moves: finalMoves, result: null, pending: !!userId, localRecord: best == null || finalMoves < best });
      finishFade.setValue(0);
      Animated.timing(finishFade, { toValue: 1, duration: 300, useNativeDriver: true }).start();
      saveBestIfBetter(userId, finalMoves).catch(() => {});
      if (!userId) return;
      submitMemoryGame(finalMoves)
        .then((result) => setFinish((prev) => (prev ? { ...prev, result, pending: false } : prev)))
        .catch(() => setFinish((prev) => (prev ? { ...prev, pending: false } : prev)));
    },
    [best, finishFade, userId]
  );

  /* ------------------------------------------------------------- virar carta */
  const flipTo = useCallback(
    (index: number, up: boolean) => {
      faceUpRef.current[index] = up;
      const value = flips[index];
      if (!value) return;
      Animated.timing(value, {
        toValue: up ? 1 : 0,
        duration: FLIP_MS,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }).start();
    },
    [flips]
  );

  const onCardPress = useCallback(
    (index: number) => {
      if (lockRef.current || loadState !== "ready") return;
      if (faceUpRef.current[index]) return;
      flipTo(index, true);
      const first = firstRef.current;
      if (first === null) {
        firstRef.current = index;
        return;
      }
      firstRef.current = null;
      movesRef.current += 1;
      setMoves(movesRef.current);
      const a = deck[first];
      const b = deck[index];
      if (a && b && a.key === b.key) {
        pairsRef.current += 1;
        setMatched((prev) => {
          const next = prev.slice();
          next[first] = true;
          next[index] = true;
          return next;
        });
        if (pairsRef.current === PAIRS) {
          lockRef.current = true;
          const finalMoves = movesRef.current;
          later(() => finishGame(finalMoves), 700);
        }
        return;
      }
      lockRef.current = true;
      later(() => {
        flipTo(first, false);
        flipTo(index, false);
        lockRef.current = false;
      }, MISMATCH_MS);
    },
    [deck, finishGame, flipTo, later, loadState]
  );

  /* ----------------------------------------------------------------- render */
  const originX = origin?.x ?? width / 2;
  const originY = origin?.y ?? height + 40;

  const cards = useMemo(() => {
    return deck.map((poster, index) => {
      const col = index % COLUMNS;
      const row = Math.floor(index / COLUMNS);
      const centerX = (boardOrigin?.x ?? spacing.md) + col * (cardW + GAP) + cardW / 2;
      const centerY = (boardOrigin?.y ?? 0) + row * (cardH + GAP) + cardH / 2;
      return { poster, index, dx: originX - centerX, dy: originY - centerY, deg: (index % 2 ? 1 : -1) * (20 + index * 7) };
    });
  }, [boardOrigin, cardH, cardW, deck, originX, originY]);

  const movesLabel = t(moves === 1 ? "memoryGame.moveOne" : "memoryGame.moves", { n: moves });
  const pairsDone = matched.filter(Boolean).length / 2;

  return (
    <Modal visible animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top + spacing.sm, paddingBottom: insets.bottom + spacing.md }]}>
        <View style={styles.header}>
          <Text style={styles.title}>{t("memoryGame.title")}</Text>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={styles.closeButton}
            accessibilityRole="button"
            accessibilityLabel={t("memoryGame.close")}
          >
            <Feather name="x" size={18} color={colors.muted} />
          </Pressable>
        </View>

        <View style={styles.tabs}>
          <TabPill label={t("memoryGame.tabPlay")} active={tab === "play"} onPress={() => selectTab("play")} />
          <TabPill label={t("memoryGame.tabRanking")} active={tab === "rank"} onPress={() => selectTab("rank")} />
        </View>

        {tab === "play" ? (
          <View style={styles.flex}>
            <View style={styles.chips}>
              <Chip text={movesLabel} accent />
              <Chip text={t("memoryGame.pairs", { n: pairsDone, total: PAIRS })} />
              {best != null && <Chip text={t("memoryGame.record", { n: best })} />}
            </View>

            <View style={styles.flex} onLayout={(e) => setAreaHeight(e.nativeEvent.layout.height)}>
            {loadState === "loading" && (
              <View style={styles.center}>
                <ActivityIndicator color={colors.primary} />
              </View>
            )}

            {loadState === "error" && (
              <View style={styles.center}>
                <Text style={styles.message}>{t(loadErrorKey)}</Text>
                <ActionPill label={t("memoryGame.retry")} onPress={startGame} primary />
              </View>
            )}

            {loadState === "ready" && (
              <>
                <Text style={styles.hint}>{t("memoryGame.hint", { total: PAIRS })}</Text>
                <View
                  ref={boardRef}
                  onLayout={measureBoard}
                  style={[styles.board, { width: boardWidth, height: boardHeight }]}
                >
                  {cards.map(({ poster, index, dx, dy, deg }) => {
                    const enter = enters[index];
                    const flip = flips[index];
                    if (!enter || !flip) return null;
                    const col = index % COLUMNS;
                    const row = Math.floor(index / COLUMNS);
                    const uri = tmdbImageUrl(poster.posterPath, "w342");
                    const isMatched = !!matched[index];
                    return (
                      <Animated.View
                        key={`${deckVersion}-${index}`}
                        style={[
                          styles.cardSlot,
                          {
                            width: cardW,
                            height: cardH,
                            left: col * (cardW + GAP),
                            top: row * (cardH + GAP),
                            opacity: enter.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 1, 1] }),
                            transform: [
                              { translateX: enter.interpolate({ inputRange: [0, 1], outputRange: [dx, 0] }) },
                              { translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [dy, 0] }) },
                              { scale: enter.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) },
                              { rotate: enter.interpolate({ inputRange: [0, 1], outputRange: [`${deg}deg`, "0deg"] }) },
                            ],
                          },
                        ]}
                      >
                        <Pressable
                          style={styles.fill}
                          onPress={() => onCardPress(index)}
                          accessibilityRole="button"
                          accessibilityLabel={t("memoryGame.cardLabel", { n: index + 1 })}
                        >
                          <Animated.View
                            style={[
                              styles.face,
                              styles.back,
                              { transform: [{ perspective: 900 }, { rotateY: flip.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "180deg"] }) }] },
                            ]}
                          >
                            <LinearGradient
                              colors={["#1b2440", "#0f1424"]}
                              start={{ x: 0.2, y: 0 }}
                              end={{ x: 0.8, y: 1 }}
                              style={StyleSheet.absoluteFillObject}
                            />
                            <Image source={LOGO} style={styles.logo} contentFit="contain" />
                          </Animated.View>
                          <Animated.View
                            style={[
                              styles.face,
                              styles.front,
                              isMatched && styles.frontMatched,
                              { transform: [{ perspective: 900 }, { rotateY: flip.interpolate({ inputRange: [0, 1], outputRange: ["180deg", "360deg"] }) }] },
                            ]}
                          >
                            {uri ? (
                              <Image source={{ uri }} style={styles.fill} contentFit="cover" />
                            ) : (
                              <View style={[styles.fill, styles.noPoster]}>
                                <Feather name="film" size={22} color={colors.muted} />
                              </View>
                            )}
                          </Animated.View>
                        </Pressable>
                      </Animated.View>
                    );
                  })}
                </View>
              </>
            )}
            </View>

            {finish && (
              <Animated.View style={[styles.overlay, { opacity: finishFade }]}>
                <FinishPanel
                  finish={finish}
                  loggedIn={!!userId}
                  onRanking={() => selectTab("rank")}
                  onAgain={startGame}
                />
              </Animated.View>
            )}
          </View>
        ) : (
          <RankingPanel loggedIn={!!userId} state={rank} onRetry={loadRanking} />
        )}
      </View>
    </Modal>
  );
}

/* ------------------------------------------------------------------------ */

function TabPill({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.tabPill, active && styles.tabPillActive]}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
    >
      <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
    </Pressable>
  );
}

function Chip({ text, accent = false }: { text: string; accent?: boolean }) {
  return (
    <View style={[styles.chip, accent && styles.chipAccent]}>
      <Text style={[styles.chipText, accent && styles.chipTextAccent]}>{text}</Text>
    </View>
  );
}

function ActionPill({ label, onPress, primary = false }: { label: string; onPress: () => void; primary?: boolean }) {
  return (
    <Pressable onPress={onPress} style={[styles.actionPill, primary && styles.actionPillPrimary]} accessibilityRole="button">
      <Text style={[styles.actionText, primary && styles.actionTextPrimary]}>{label}</Text>
    </Pressable>
  );
}

function FinishPanel({
  finish,
  loggedIn,
  onRanking,
  onAgain,
}: {
  finish: FinishState;
  loggedIn: boolean;
  onRanking: () => void;
  onAgain: () => void;
}) {
  const { t } = useTranslation();
  const result = finish.result;
  const isRecord = result?.accepted ? result.isRecord : finish.pending ? false : finish.localRecord;
  return (
    <View style={styles.finishCard}>
      <Text style={styles.finishTitle}>{t("memoryGame.done")}</Text>
      <Text style={styles.finishSub}>{t(finish.moves === 1 ? "memoryGame.moveOne" : "memoryGame.moves", { n: finish.moves })}</Text>
      {isRecord && (
        <View style={styles.recordBadge}>
          <Text style={styles.recordBadgeText}>{t("memoryGame.newRecord")}</Text>
        </View>
      )}
      {loggedIn && finish.pending && <ActivityIndicator color={colors.primary} style={styles.finishSpinner} />}
      {loggedIn && !finish.pending && result?.accepted && result.position != null && (
        <>
          <Text style={styles.position}>{t("memoryGame.position", { n: result.position })}</Text>
          <Text style={styles.finishSub}>
            {result.position <= 10 ? t("memoryGame.inTop10") : t("memoryGame.yourPosition")}
          </Text>
        </>
      )}
      {loggedIn && !finish.pending && !result?.accepted && (
        <Text style={styles.finishSub}>{t("memoryGame.notRanked")}</Text>
      )}
      {!loggedIn && <Text style={styles.finishSub}>{t("memoryGame.loginToRank")}</Text>}
      <View style={styles.finishButtons}>
        {loggedIn && <ActionPill label={t("memoryGame.seeRanking")} onPress={onRanking} />}
        <ActionPill label={t("memoryGame.playAgain")} onPress={onAgain} primary />
      </View>
    </View>
  );
}

function RankingPanel({ loggedIn, state, onRetry }: { loggedIn: boolean; state: RankState; onRetry: () => void }) {
  const { t } = useTranslation();
  if (!loggedIn) {
    return (
      <View style={styles.center}>
        <Feather name="award" size={28} color={colors.primary} />
        <Text style={styles.message}>{t("memoryGame.loginToRank")}</Text>
      </View>
    );
  }
  if (state.status === "loading") {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (state.status === "error") {
    return (
      <View style={styles.center}>
        <Text style={styles.message}>{t("memoryGame.rankError")}</Text>
        <ActionPill label={t("memoryGame.retry")} onPress={onRetry} primary />
      </View>
    );
  }
  const top = state.rows.filter((row) => row.position <= 10);
  const outside = state.rows.find((row) => row.position > 10 && row.isMe);
  if (top.length === 0 && !outside) {
    return (
      <View style={styles.center}>
        <Feather name="award" size={28} color={colors.primary} />
        <Text style={styles.message}>{t("memoryGame.rankEmpty")}</Text>
      </View>
    );
  }
  return (
    <View style={styles.flex}>
      <Text style={styles.rankHeading}>{t("memoryGame.rankHeading")}</Text>
      <View style={styles.rankList}>
        {top.map((row) => (
          <RankRow key={row.position} row={row} />
        ))}
      </View>
      {outside && (
        <View style={styles.rankPinned}>
          <Text style={styles.dots}>•••</Text>
          <RankRow row={outside} />
        </View>
      )}
    </View>
  );
}

function RankRow({ row }: { row: MemoryRankRow }) {
  const { t } = useTranslation();
  const name = row.isMe ? t("memoryGame.you") : row.username ?? t("memoryGame.anonymous");
  const medal = row.position === 1 ? styles.posGold : row.position === 2 ? styles.posSilver : row.position === 3 ? styles.posBronze : null;
  return (
    <View style={[styles.rankRow, row.position === 1 && styles.rankRowFirst, row.isMe && styles.rankRowMe]}>
      <Text style={[styles.rankPos, medal, row.isMe && styles.rankPosMe]}>{t("memoryGame.position", { n: row.position })}</Text>
      {row.username || row.isMe ? (
        <Avatar uri={row.avatarUrl} name={row.username ?? name} style={styles.avatar} textStyle={styles.avatarText} />
      ) : (
        <View style={styles.avatar}>
          <Feather name="user" size={14} color={colors.muted} />
        </View>
      )}
      <Text style={[styles.rankName, !row.username && !row.isMe && styles.rankNameAnon]} numberOfLines={1}>
        {name}
      </Text>
      <Text style={styles.rankMoves}>
        {row.moves} <Text style={styles.rankMovesUnit}>{t("memoryGame.movesUnit")}</Text>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background, paddingHorizontal: spacing.md },
  flex: { flex: 1 },
  fill: { width: "100%", height: "100%" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: spacing.sm },
  title: { fontSize: fontSize.xl, fontWeight: "800", color: colors.text },
  closeButton: {
    width: 32,
    height: 32,
    borderRadius: radius.full,
    backgroundColor: "rgba(255,255,255,0.08)",
    alignItems: "center",
    justifyContent: "center",
  },
  tabs: { flexDirection: "row", gap: 6, marginBottom: spacing.sm },
  tabPill: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
    backgroundColor: "rgba(255,255,255,0.04)",
  },
  tabPillActive: { backgroundColor: "rgba(232,163,61,0.16)", borderColor: "rgba(232,163,61,0.5)" },
  tabText: { fontSize: fontSize.xsPlus, fontWeight: "700", color: colors.muted },
  tabTextActive: { color: colors.primary },
  chips: { flexDirection: "row", gap: 8, marginBottom: spacing.sm, flexWrap: "wrap" },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
    backgroundColor: "rgba(255,255,255,0.07)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  chipAccent: { backgroundColor: "rgba(232,163,61,0.14)", borderColor: "rgba(232,163,61,0.4)" },
  chipText: { fontSize: fontSize.xs, fontWeight: "700", color: colors.text },
  chipTextAccent: { color: colors.primary },
  hint: { textAlign: "center", color: colors.muted, fontSize: fontSize.xs, marginBottom: spacing.sm },
  board: { alignSelf: "center" },
  cardSlot: { position: "absolute" },
  face: { ...StyleSheet.absoluteFillObject, borderRadius: 9, overflow: "hidden", backfaceVisibility: "hidden" },
  back: { borderWidth: 1.5, borderColor: "rgba(232,163,61,0.55)", alignItems: "center", justifyContent: "center" },
  front: { borderWidth: 1.5, borderColor: "rgba(255,255,255,0.25)" },
  frontMatched: { borderColor: colors.success },
  logo: { width: "46%", height: "46%" },
  noPoster: { alignItems: "center", justifyContent: "center", backgroundColor: colors.surface },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm, paddingHorizontal: spacing.lg },
  message: { color: colors.muted, fontSize: fontSize.sm, textAlign: "center" },
  actionPill: {
    paddingHorizontal: 18,
    height: 42,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.07)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
  },
  actionPillPrimary: { backgroundColor: colors.primary, borderColor: "transparent" },
  actionText: { fontSize: fontSize.sm, fontWeight: "700", color: colors.text },
  actionTextPrimary: { color: colors.background },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(7,9,13,0.88)",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
  },
  finishCard: { alignItems: "center", gap: 8, paddingHorizontal: spacing.lg },
  finishTitle: { fontSize: 22, fontWeight: "800", color: colors.text },
  finishSub: { fontSize: fontSize.sm, color: colors.muted, textAlign: "center" },
  finishSpinner: { marginVertical: 12 },
  finishButtons: { flexDirection: "row", gap: 8, marginTop: 8 },
  recordBadge: { backgroundColor: colors.secondary, borderRadius: radius.full, paddingHorizontal: 10, paddingVertical: 3 },
  recordBadgeText: { fontSize: 11, fontWeight: "800", color: colors.background },
  position: { fontSize: 44, fontWeight: "800", color: colors.primary, lineHeight: 50 },
  rankHeading: { color: colors.muted, fontSize: fontSize.xs, fontWeight: "700", marginBottom: 6, marginLeft: 2 },
  rankList: { gap: 4 },
  rankPinned: { marginTop: "auto" },
  dots: { textAlign: "center", color: colors.muted, letterSpacing: 4, fontSize: 12, marginVertical: 4 },
  rankRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.04)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.06)",
  },
  rankRowFirst: { backgroundColor: "rgba(232,163,61,0.14)", borderColor: "rgba(232,163,61,0.45)" },
  rankRowMe: { backgroundColor: "rgba(79,209,197,0.13)", borderColor: "rgba(79,209,197,0.55)" },
  rankPos: { width: 30, textAlign: "center", fontWeight: "800", fontSize: fontSize.xsPlus, color: colors.muted },
  rankPosMe: { color: colors.secondary },
  posGold: { color: "#f3bd62" },
  posSilver: { color: "#cfd5e6" },
  posBronze: { color: "#d08a52" },
  avatar: {
    width: 24,
    height: 24,
    borderRadius: 12,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.2)",
  },
  avatarText: { fontSize: 9 },
  rankName: { flex: 1, minWidth: 0, fontWeight: "700", fontSize: fontSize.xsPlus, color: colors.text },
  rankNameAnon: { color: colors.muted, fontWeight: "600" },
  rankMoves: { fontWeight: "800", fontSize: fontSize.xsPlus, color: colors.text },
  rankMovesUnit: { fontWeight: "600", color: colors.muted, fontSize: 10.5 },
});

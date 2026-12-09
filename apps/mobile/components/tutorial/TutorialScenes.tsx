import { useCallback, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Image as ExpoImage } from "expo-image";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import Animated, {
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useDerivedValue,
  type SharedValue,
} from "react-native-reanimated";
import { Text, Glass } from "@/components/ui";
import { colors, fontSize, radius, spacing } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { useTutorialTitles } from "@/lib/tutorialTitles";
import { seg, useLoop } from "./anim";

/**
 * CENAS DO CARROSSEL DE BOAS-VINDAS (2026-12-08, mockup A aprovado). Cada cena é uma réplica
 * estática (sem dados, sem hooks de API) dos componentes reais do app, com as medidas do código:
 * cartão "Continue assistindo" (pôster 80×120, selo, `T02 | E04`, "+N", check 32), sheet de ações
 * (`SeriesQuickActionsSheet`), sheet de pendentes (`PendingEpisodesSheet`), sheet de recomendação
 * (`RecommendSheet`). Os pôsteres são degradês (não há imagem real aqui).
 */
export const ART_HEIGHT = 400;

const AMBER_TINT = "rgba(232,163,61,0.18)";
const AMBER_CLEAR = "rgba(232,163,61,0)";
const POSTERS: [string, string][] = [
  ["#5b6bd6", "#1d2a63"],
  ["#e0736a", "#6d1f2d"],
  ["#3fb7a6", "#124a54"],
  ["#c9a24a", "#4a3512"],
];

function Poster({ width, height, index, style }: { width: number; height: number; index: number; style?: object }) {
  const titles = useTutorialTitles();
  const uri = titles[index % titles.length]?.posterUri ?? null;
  return (
    <View style={[{ width, height, borderRadius: radius.sm, overflow: "hidden" }, style]}>
      <LinearGradient
        colors={POSTERS[index % POSTERS.length] ?? POSTERS[0]!}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {uri ? <ExpoImage source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} /> : null}
    </View>
  );
}

/**
 * INDICADOR DE TOQUE (2026-12-09, escolha do usuário no mockup: opção C "ponto que desliza",
 * no lugar da mãozinha 👆). Um ponto translúcido entra na tela, desliza até o primeiro alvo,
 * aperta soltando ondas e segue deslizando até o próximo toque. Cada toque é o CENTRO do alvo, em
 * dp, relativo à área da cena (`[cx, cy, início, pressiona, solta, some]`); os centros vêm de
 * `useSceneTargets` (medidos no layout real, não números chutados).
 */
const DOT = 40;
type Tap = [number, number, number, number, number, number];

function smooth(t: number) {
  "worklet";
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/** Posição do ponto no tempo `v`: parado em cada alvo (pressiona→solta) e deslizando entre eles. */
function dotPosition(v: number, taps: Tap[]) {
  "worklet";
  const first = taps[0];
  if (!first) return { x: 0, y: 0 };
  // Antes do 1º toque: vem de baixo/direita até o alvo.
  if (v <= first[3]) {
    const t = smooth((v - first[2]) / Math.max(0.0001, first[3] - first[2]));
    const sx = first[0] + 56;
    const sy = first[1] + 84;
    return { x: sx + (first[0] - sx) * t, y: sy + (first[1] - sy) * t };
  }
  for (let i = 0; i < taps.length; i++) {
    const cur = taps[i]!;
    if (v <= cur[4]) return { x: cur[0], y: cur[1] }; // parado no alvo (aperta e solta)
    const next = taps[i + 1];
    if (!next) break;
    if (v < next[3]) {
      const t = smooth((v - cur[4]) / Math.max(0.0001, next[3] - cur[4]));
      return { x: cur[0] + (next[0] - cur[0]) * t, y: cur[1] + (next[1] - cur[1]) * t };
    }
  }
  const last = taps[taps.length - 1]!;
  return { x: last[0], y: last[1] };
}

function TapRipple({ p, tap, delay, reach }: { p: SharedValue<number>; tap: Tap; delay: number; reach: number }) {
  const style = useAnimatedStyle(() => {
    const q = (p.value - tap[3] - delay) / 0.17;
    const on = q >= 0 && q <= 1;
    return {
      opacity: on ? 0.85 * (1 - q) : 0,
      transform: [{ translateX: tap[0] - DOT / 2 }, { translateY: tap[1] - DOT / 2 }, { scale: on ? 0.6 + reach * q : 0.6 }],
    };
  });
  return <Animated.View pointerEvents="none" style={[styles.touchRing, style]} />;
}

function Hand({ p, taps }: { p: SharedValue<number>; taps: Tap[] }) {
  const dot = useAnimatedStyle(() => {
    const first = taps[0];
    const last = taps[taps.length - 1];
    if (!first || !last) return { opacity: 0 };
    const v = p.value;
    if (v < first[2] || v > last[5]) return { opacity: 0 };
    const pos = dotPosition(v, taps);
    const opacity = interpolate(v, [first[2], first[2] + (first[3] - first[2]) * 0.5, last[4], last[5]], [0, 1, 1, 0]);
    let scale = 1;
    for (const tap of taps) {
      if (v >= tap[3] && v <= tap[4]) scale = interpolate(v, [tap[3], (tap[3] + tap[4]) / 2, tap[4]], [1, 0.78, 1]);
    }
    return { opacity, transform: [{ translateX: pos.x - DOT / 2 }, { translateY: pos.y - DOT / 2 }, { scale }] };
  });
  return (
    <>
      {taps.map((tap, index) => (
        <View key={index} pointerEvents="none" style={styles.touchLayer}>
          <TapRipple p={p} tap={tap} delay={0} reach={1.7} />
          <TapRipple p={p} tap={tap} delay={0.03} reach={2.0} />
        </View>
      ))}
      <Animated.View pointerEvents="none" style={[styles.touchDot, dot]} />
    </>
  );
}

type Pt = { x: number; y: number };

/**
 * Mede os alvos da mão no layout real. Alvos "soltos" são medidos contra a área da cena; alvos
 * dentro do sheet (que entra animado com translateY) são medidos contra o `sheetBox` (sem
 * transform entre os dois) e somados à posição sem transform do sheet (`ART_HEIGHT - altura`).
 */
function useSceneTargets<K extends string>() {
  const artRef = useRef<View>(null);
  const nodes = useRef<Partial<Record<K, { node: View | null; inSheet: boolean }>>>({});
  const sheetBoxRef = useRef<View>(null);
  const sheetHeight = useRef(0);
  const [pts, setPts] = useState<Partial<Record<K, Pt>>>({});

  const measure = useCallback(() => {
    const art = artRef.current;
    const sheet = sheetBoxRef.current;
    if (!art) return;
    (Object.keys(nodes.current) as K[]).forEach((key) => {
      const entry = nodes.current[key];
      if (!entry?.node) return;
      const relativeTo = entry.inSheet ? sheet : art;
      if (!relativeTo) return;
      entry.node.measureLayout(
        relativeTo,
        (x, y, w, h) => {
          const top = entry.inSheet ? ART_HEIGHT - sheetHeight.current + y : y;
          setPts((prev) => {
            const next = { x: x + w / 2, y: top + h / 2 };
            const old = prev[key];
            if (old && Math.abs(old.x - next.x) < 0.5 && Math.abs(old.y - next.y) < 0.5) return prev;
            return { ...prev, [key]: next };
          });
        },
        () => {}
      );
    });
  }, []);

  const scheduleMeasure = useCallback(() => {
    requestAnimationFrame(measure);
    setTimeout(measure, 400);
  }, [measure]);

  const target = (key: K, inSheet = false) => ({
    ref: (node: View | null) => {
      nodes.current[key] = { node, inSheet };
    },
    collapsable: false,
    onLayout: scheduleMeasure,
  });

  const sheetBox = {
    ref: sheetBoxRef,
    collapsable: false,
    onLayout: (event: LayoutChangeEvent) => {
      sheetHeight.current = event.nativeEvent.layout.height;
      scheduleMeasure();
    },
  };

  const art = { ref: artRef, collapsable: false, onLayout: scheduleMeasure };
  return { art, target, sheetBox, pts };
}

function ActionRow({
  icon,
  mci,
  label,
  danger,
  rowStyle,
  anchor,
}: {
  icon: string;
  mci?: boolean;
  label: string;
  danger?: boolean;
  rowStyle?: object;
  anchor?: object;
}) {
  const color = danger ? colors.danger : colors.text;
  return (
    <View {...anchor}>
    <Animated.View style={[styles.actionRow, rowStyle]}>
      {mci ? (
        <MaterialCommunityIcons name={icon as never} size={16} color={color} />
      ) : (
        <Feather name={icon as never} size={16} color={color} />
      )}
      <Text style={[styles.actionLabel, { color }]}>{label}</Text>
    </Animated.View>
    </View>
  );
}

function CancelRow() {
  const { t } = useTranslation();
  return (
    <View style={styles.cancel}>
      <Feather name="x" size={16} color={colors.muted} />
      <Text variant="muted" style={styles.actionLabel}>
        {t("common.cancel")}
      </Text>
    </View>
  );
}

function BottomSheet({ children, style, box }: { children: ReactNode; style?: object; box?: object }) {
  return (
    <Animated.View style={[styles.sheetWrap, style]}>
      <View {...box}>
        <Glass variant="dark" style={styles.sheet}>
          {children}
        </Glass>
      </View>
    </Animated.View>
  );
}

/** Cartão "Continue assistindo" (ver `ContinueWatchingListRow.tsx`). */
function SeriesCard({
  index,
  title,
  code,
  episode,
  plus,
  done,
  plusStyle,
  checkAnchor,
  plusAnchor,
}: {
  index: number;
  title: string;
  code: string;
  episode: string;
  plus?: string;
  /** 0 → 1: check branco vira verde e o selo troca pra "Assistido". */
  done?: SharedValue<number>;
  plusStyle?: object;
  checkAnchor?: object;
  plusAnchor?: object;
}) {
  const { t } = useTranslation();
  const zero = useDerivedValue(() => 0);
  const d = done ?? zero;
  const checkStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(d.value, [0, 1], ["#FFFFFF", colors.success]),
    transform: [{ scale: 1 + 0.22 * Math.sin(d.value * Math.PI) }],
  }));
  const darkTick = useAnimatedStyle(() => ({ opacity: 1 - d.value }));
  const lightTick = useAnimatedStyle(() => ({ opacity: d.value }));
  const newBadge = useAnimatedStyle(() => ({ opacity: 1 - d.value }));
  const okBadge = useAnimatedStyle(() => ({ opacity: d.value }));
  return (
    <Glass style={styles.card}>
      <Poster width={80} height={120} index={index} />
      <View style={styles.cardInfo}>
        <View style={styles.seriesPill}>
          <Text style={styles.seriesPillText}>{title.toUpperCase()}</Text>
          <Feather name="chevron-right" size={12} color={colors.text} />
        </View>
        <View style={styles.codeRow}>
          <Text style={styles.code}>{code}</Text>
          {plus ? (
            <View {...plusAnchor}>
              <Animated.View style={[styles.plusPill, plusStyle]}>
                <Text style={styles.plusText}>{plus}</Text>
                <Feather name="chevron-down" size={10} color={colors.primary} />
              </Animated.View>
            </View>
          ) : null}
        </View>
        <Text variant="muted" style={styles.episode}>
          {episode}
        </Text>
        <View style={styles.badgeBox}>
          <Animated.View style={[styles.badge, styles.abs, newBadge]}>
            <Text style={styles.badgeText}>{t("seriesHome.badge.new")}</Text>
          </Animated.View>
          <Animated.View style={[styles.badge, styles.badgeOk, okBadge]}>
            <Text style={[styles.badgeText, { color: colors.background }]}>✓ {t("episode.watched")}</Text>
          </Animated.View>
        </View>
      </View>
      <View {...checkAnchor} style={styles.check}>
        <Animated.View style={[styles.check, checkStyle, { marginRight: 0 }]}>
        <Animated.View style={[styles.abs, darkTick]}>
          <Feather name="check" size={19} color="#000000" />
        </Animated.View>
        <Animated.View style={lightTick}>
          <Feather name="check" size={19} color="#FFFFFF" />
        </Animated.View>
        </Animated.View>
      </View>
    </Glass>
  );
}

/* ---------------- 1. Pesquisar → detalhes → ⋯ → "Começar a assistir" ---------------- */
export function SearchScene({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const titles = useTutorialTitles();
  const main = titles[0]?.title ?? "";
  const second = titles[1]?.title ?? "";
  const { art, target, sheetBox, pts } = useSceneTargets<"start">();
  const p = useLoop(9500, active);
  const v1 = useAnimatedStyle(() => ({ opacity: 1 - seg(p.value, 0.36, 0.42) }));
  const v2 = useAnimatedStyle(() => ({ opacity: seg(p.value, 0.38, 0.44) }));
  const typed = useAnimatedStyle(() => ({ width: 2 + 78 * seg(p.value, 0.04, 0.15) }));
  const r1 = useAnimatedStyle(() => ({
    opacity: seg(p.value, 0.21, 0.27),
    transform: [{ translateY: 12 * (1 - seg(p.value, 0.21, 0.27)) }],
  }));
  const r2 = useAnimatedStyle(() => ({ opacity: seg(p.value, 0.24, 0.3) }));
  const scrim = useAnimatedStyle(() => ({ opacity: seg(p.value, 0.58, 0.64) }));
  const sheet = useAnimatedStyle(() => ({ transform: [{ translateY: 420 * (1 - seg(p.value, 0.58, 0.64)) }] }));
  const goRow = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(seg(p.value, 0.77, 0.79), [0, 1], [AMBER_CLEAR, AMBER_TINT]),
  }));
  return (
    <View {...art} style={styles.art}>
      <Animated.View style={[styles.layer, v1]}>
        <Glass style={styles.searchBox}>
          <Feather name="search" size={18} color={colors.muted} />
          <Animated.View style={[{ overflow: "hidden" }, typed]}>
            <Text numberOfLines={1} style={styles.searchText}>
              {main}
            </Text>
          </Animated.View>
        </Glass>
        <Animated.View style={r1}>
          <Glass style={styles.resultRow}>
            <Poster width={56} height={80} index={0} />
            <View>
              <Text style={styles.resultTitle}>{main}</Text>
              <Text variant="muted" style={styles.resultMeta}>
                {t("tutorial.sampleSeries1")}
              </Text>
            </View>
          </Glass>
        </Animated.View>
        <Animated.View style={r2}>
          <Glass style={styles.resultRow}>
            <Poster width={56} height={80} index={1} />
            <View>
              <Text style={styles.resultTitle}>{second}</Text>
              <Text variant="muted" style={styles.resultMeta}>
                {t("tutorial.sampleSeries2")}
              </Text>
            </View>
          </Glass>
        </Animated.View>
      </Animated.View>

      <Animated.View style={[StyleSheet.absoluteFill, v2]}>
        <View style={styles.detailHead}>
          <LinearGradient colors={["#4a5fc7", "#1d2a63", colors.surface]} style={StyleSheet.absoluteFill} />
          {titles[0]?.posterUri ? (
            <ExpoImage source={{ uri: titles[0].posterUri }} style={StyleSheet.absoluteFill} contentFit="cover" contentPosition="top" />
          ) : null}
          <LinearGradient
            colors={["rgba(11,14,20,0.15)", "rgba(11,14,20,0.85)", colors.background]}
            locations={[0.3, 0.82, 1]}
            style={StyleSheet.absoluteFill}
          />
          <View style={[styles.roundBtn, { left: 12 }]}>
            <Feather name="chevron-left" size={20} color={colors.text} />
          </View>
          <View style={[styles.roundBtn, { right: 12 }]}>
            <Feather name="more-horizontal" size={20} color={colors.text} />
          </View>
          <View style={styles.detailText}>
            <Text style={styles.detailTitle} numberOfLines={1}>{main}</Text>
            <Text style={styles.detailMeta}>{t("tutorial.sampleMeta")}</Text>
          </View>
        </View>
      </Animated.View>

      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scrim, scrim]} />
      <BottomSheet style={sheet} box={sheetBox}>
        <Text style={styles.sheetTitle} numberOfLines={1}>{main}</Text>
        <ActionRow icon="heart" label={t("profile.addToFavorites")} />
        <ActionRow icon="playlist-plus" mci label={t("movie.addToList")} />
        <ActionRow icon="play" label={t("series.startWatching")} rowStyle={goRow} anchor={target("start", true)} />
        <ActionRow icon="clock" label={t("seriesCategory.wantToWatch")} />
        <ActionRow icon="send" label={t("social.recommendToSomeone")} />
        <ActionRow icon="share-2" label={t("social.share")} />
        <CancelRow />
      </BottomSheet>
      <Hand
        p={p}
        taps={[
          [0.34 * width, 124, 0.28, 0.36, 0.4, 0.43],
          [0.9 * width, 30, 0.48, 0.54, 0.57, 0.59],
          ...(pts.start ? ([[pts.start.x - 60, pts.start.y, 0.7, 0.76, 0.8, 0.85]] as [number, number, number, number, number, number][]) : []),
        ]}
      />
    </View>
  );
}

/* ---------------- 2. Marcar episódios ---------------- */
export function MarkScene({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const titles = useTutorialTitles();
  const { art, target, pts } = useSceneTargets<"check1" | "check2">();
  const p = useLoop(5600, active);
  const d1 = useDerivedValue(() => seg(p.value, 0.2, 0.26));
  const d2 = useDerivedValue(() => seg(p.value, 0.5, 0.56));
  return (
    <View {...art} style={styles.art}>
      <SeriesCard index={1} title={titles[1]?.title ?? ""} code="T01 | E01" episode={t("tutorial.sampleEp1")} done={d1} checkAnchor={target("check1")} />
      <View style={{ height: spacing.sm }} />
      <SeriesCard index={0} title={titles[0]?.title ?? ""} code="T02 | E04" episode={t("tutorial.sampleEp2")} done={d2} checkAnchor={target("check2")} />
      <Hand
        p={p}
        taps={[
          ...(pts.check1 ? ([[pts.check1.x, pts.check1.y, 0.12, 0.19, 0.23, 0.3]] as [number, number, number, number, number, number][]) : []),
          ...(pts.check2 ? ([[pts.check2.x, pts.check2.y, 0.4, 0.48, 0.53, 0.62]] as [number, number, number, number, number, number][]) : []),
        ]}
      />
    </View>
  );
}

/* ---------------- 3. Categorias ---------------- */
const CATEGORY_ROWS: { color: string; name: string; desc: string }[] = [
  { color: "#eab308", name: "seriesCategory.watching", desc: "tutorial.catWatching" },
  { color: "#a855f7", name: "seriesCategory.wantToWatch", desc: "tutorial.catWantToWatch" },
  { color: "#3b82f6", name: "seriesCategory.upToDate", desc: "tutorial.catUpToDate" },
  { color: "#22c55e", name: "seriesCategory.completed", desc: "tutorial.catCompleted" },
  { color: "#ef4444", name: "seriesCategory.paused", desc: "tutorial.catPaused" },
];

function CategoryRow({ p, index, color, name, desc }: { p: SharedValue<number>; index: number; color: string; name: string; desc: string }) {
  const start = 0.05 + index * 0.13;
  const style = useAnimatedStyle(() => ({
    opacity: seg(p.value, start, start + 0.09),
    transform: [{ translateX: 18 * (1 - seg(p.value, start, start + 0.09)) }],
  }));
  return (
    <Animated.View style={style}>
      <Glass style={styles.catRow}>
        <View style={[styles.catBar, { backgroundColor: color }]} />
        <View style={[styles.catDot, { backgroundColor: color }]} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.catName, { color }]}>{name}</Text>
          <Text variant="muted" style={styles.catDesc}>
            {desc}
          </Text>
        </View>
      </Glass>
    </Animated.View>
  );
}

export function CategoriesScene({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const p = useLoop(5600, active);
  return (
    <View style={[styles.art, { gap: spacing.sm }]}>
      {CATEGORY_ROWS.map((row, index) => (
        <CategoryRow key={row.name} p={p} index={index} color={row.color} name={t(row.name)} desc={t(row.desc)} />
      ))}
    </View>
  );
}

/* ---------------- 4. Pendentes ---------------- */
function PendingRow({ p, code, title, at }: { p: SharedValue<number>; code: string; title: string; at: number }) {
  const done = useDerivedValue(() => seg(p.value, at, at + 0.06));
  const style = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(done.value, [0, 1], ["rgba(52,199,123,0)", colors.success]),
    borderColor: interpolateColor(done.value, [0, 1], ["rgba(255,255,255,0.15)", colors.success]),
    transform: [{ scale: 1 + 0.2 * Math.sin(done.value * Math.PI) }],
  }));
  const tick = useAnimatedStyle(() => ({ opacity: done.value }));
  return (
    <View style={styles.pendingRow}>
      <Text style={styles.pendingCode}>{code}</Text>
      <Text numberOfLines={1} style={styles.pendingTitle}>
        {title}
      </Text>
      <Animated.View style={[styles.markButton, style]}>
        <Animated.View style={tick}>
          <Feather name="check" size={16} color="#FFFFFF" />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

export function PendingScene({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const titles = useTutorialTitles();
  const { art, target, pts } = useSceneTargets<"plus">();
  const p = useLoop(5600, active);
  const plusPulse = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + 0.18 * Math.max(0, Math.sin(p.value * Math.PI * 4)) * (1 - seg(p.value, 0.3, 0.36)) }],
  }));
  const scrim = useAnimatedStyle(() => ({ opacity: seg(p.value, 0.36, 0.44) }));
  const sheet = useAnimatedStyle(() => ({ transform: [{ translateY: 420 * (1 - seg(p.value, 0.36, 0.44)) }] }));
  return (
    <View {...art} style={styles.art}>
      <SeriesCard index={0} title={titles[0]?.title ?? ""} code="T02 | E04" episode={t("tutorial.sampleEp2")} plus="+3" plusStyle={plusPulse} plusAnchor={target("plus")} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scrim, scrim]} />
      <BottomSheet style={sheet}>
        <View style={styles.handle} />
        <View style={styles.pendingHeader}>
          <Text style={styles.pendingHeaderTitle} numberOfLines={1}>{titles[0]?.title ?? ""}</Text>
          <View style={styles.closeBtn}>
            <Feather name="x" size={15} color={colors.muted} />
          </View>
        </View>
        <PendingRow p={p} code="T02 | E04" title={t("tutorial.sampleEp2")} at={0.54} />
        <PendingRow p={p} code="T02 | E05" title={t("tutorial.sampleEp3")} at={0.64} />
        <PendingRow p={p} code="T02 | E06" title={t("tutorial.sampleEp4")} at={0.74} />
      </BottomSheet>
      <Hand
        p={p}
        taps={pts.plus ? ([[pts.plus.x, pts.plus.y, 0.16, 0.26, 0.31, 0.37]] as [number, number, number, number, number, number][]) : []}
      />
    </View>
  );
}

/* ---------------- 5. Listas ---------------- */
function MosaicTile({ p, index, at }: { p: SharedValue<number>; index: number; at: number }) {
  const style = useAnimatedStyle(() => ({
    opacity: seg(p.value, at, at + 0.05),
    transform: [{ scale: seg(p.value, at, at + 0.08) }],
  }));
  return (
    <Animated.View style={[styles.tile, style]}>
      <Poster width={83} height={83} index={index} style={{ borderRadius: 0 }} />
    </Animated.View>
  );
}

export function ListsScene({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const titles = useTutorialTitles();
  const { art, target, sheetBox, pts } = useSceneTargets<"add">();
  const p = useLoop(5600, active);
  const goRow = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(seg(p.value, 0.1, 0.2), [0, 1], [AMBER_CLEAR, AMBER_TINT]),
  }));
  return (
    <View {...art} style={[styles.art, { alignItems: "center" }]}>
      <View style={styles.mosaicBox}>
        <View style={styles.mosaic}>
          <MosaicTile p={p} index={0} at={0.28} />
          <MosaicTile p={p} index={1} at={0.44} />
          <MosaicTile p={p} index={2} at={0.6} />
          <View style={styles.tile} />
        </View>
        <Text style={styles.listName}>{t("tutorial.sampleListName")}</Text>
        <Text variant="muted" style={styles.listCount}>
          {t("tutorial.sampleListCount")}
        </Text>
      </View>
      <BottomSheet box={sheetBox}>
        <Text style={styles.sheetTitle} numberOfLines={1}>{titles[0]?.title ?? ""}</Text>
        <ActionRow icon="playlist-plus" mci label={t("movie.addToList")} rowStyle={goRow} anchor={target("add", true)} />
      </BottomSheet>
      <Hand
        p={p}
        taps={pts.add ? ([[pts.add.x - 40, pts.add.y, 0.06, 0.18, 0.24, 0.32]] as [number, number, number, number, number, number][]) : []}
      />
    </View>
  );
}

/* ---------------- 6. Recomendar pra alguém ---------------- */
export function RecommendScene({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const titles = useTutorialTitles();
  const { art, target, sheetBox, pts } = useSceneTargets<"person" | "send">();
  const p = useLoop(5600, active);
  const selected = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(seg(p.value, 0.17, 0.2), [0, 1], [AMBER_CLEAR, "rgba(232,163,61,0.12)"]),
  }));
  const radio = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(seg(p.value, 0.17, 0.2), [0, 1], ["rgba(232,163,61,0)", colors.primary]),
    borderColor: interpolateColor(seg(p.value, 0.17, 0.2), [0, 1], [colors.border, colors.primary]),
  }));
  const send = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(seg(p.value, 0.62, 0.65), [0, 1], [colors.primary, colors.success]),
  }));
  const sendLabel = useAnimatedStyle(() => ({ opacity: 1 - seg(p.value, 0.62, 0.65) }));
  const sendDone = useAnimatedStyle(() => ({ opacity: seg(p.value, 0.62, 0.65) }));
  return (
    <View {...art} style={styles.art}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.scrim]} />
      <BottomSheet box={sheetBox}>
        <View style={styles.recHeader}>
          <Text style={styles.recTitle} numberOfLines={1}>{t("social.recommendTitle", { title: titles[0]?.title ?? "" })}</Text>
          <View style={styles.closeBtn}>
            <Feather name="x" size={15} color={colors.muted} />
          </View>
        </View>
        <View style={styles.recInput}>
          <Text variant="muted" style={{ fontSize: fontSize.sm }}>
            {t("social.searchFollowing")}
          </Text>
        </View>
        <View style={styles.personRow}>
          <View style={[styles.avatar, { backgroundColor: "#7a6ce0" }]}>
            <Text style={styles.avatarText}>A</Text>
          </View>
          <Text style={styles.personName}>
            Ana <Text variant="muted" style={styles.personUser}>@ana</Text>
          </Text>
          <View style={styles.radio} />
        </View>
        <View {...target("person", true)}>
        <Animated.View style={[styles.personRow, selected]}>
          <View style={[styles.avatar, { backgroundColor: "#e07a9a" }]}>
            <Text style={styles.avatarText}>M</Text>
          </View>
          <Text style={styles.personName}>
            Marcos <Text variant="muted" style={styles.personUser}>@marcos</Text>
          </Text>
          <Animated.View style={[styles.radio, radio]} />
        </Animated.View>
        </View>
        <View style={styles.recMessage}>
          <Text variant="muted" style={{ fontSize: fontSize.sm }}>
            {t("social.messagePlaceholder")}
          </Text>
        </View>
        <View {...target("send", true)}>
        <Animated.View style={[styles.sendButton, send]}>
          <Animated.View style={sendLabel}>
            <Text style={styles.sendText}>{t("social.sendRecommendation")}</Text>
          </Animated.View>
          <Animated.View style={[styles.abs, sendDone]}>
            <Feather name="check" size={18} color="#FFFFFF" />
          </Animated.View>
        </Animated.View>
        </View>
      </BottomSheet>
      <Hand
        p={p}
        taps={[
          ...(pts.person ? ([[pts.person.x, pts.person.y, 0.08, 0.15, 0.2, 0.26]] as [number, number, number, number, number, number][]) : []),
          ...(pts.send ? ([[pts.send.x, pts.send.y, 0.48, 0.58, 0.63, 0.7]] as [number, number, number, number, number, number][]) : []),
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  art: { height: ART_HEIGHT, width: "100%", paddingHorizontal: spacing.md, overflow: "hidden" },
  abs: { position: "absolute" },
  layer: { ...StyleSheet.absoluteFillObject, paddingHorizontal: spacing.md },
  touchLayer: { ...StyleSheet.absoluteFillObject, zIndex: 29 },
  touchRing: { position: "absolute", left: 0, top: 0, width: 40, height: 40, borderRadius: 20, borderWidth: 2, borderColor: "rgba(255,255,255,0.85)" },
  touchDot: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 40,
    height: 40,
    borderRadius: 20,
    zIndex: 30,
    backgroundColor: "rgba(255,255,255,0.3)",
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.75)",
    shadowColor: "#000000",
    shadowOpacity: 0.45,
    shadowRadius: 9,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  scrim: { backgroundColor: "rgba(0,0,0,0.6)" },
  /* busca */
  searchBox: { flexDirection: "row", alignItems: "center", gap: spacing.sm, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 2, marginTop: spacing.md },
  searchText: { fontSize: fontSize.sm, color: colors.text },
  resultRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, borderRadius: radius.md, padding: spacing.sm, marginTop: spacing.sm + 4 },
  resultTitle: { fontSize: fontSize.sm, fontWeight: "600", color: colors.text },
  resultMeta: { fontSize: fontSize.xs, marginTop: 2 },
  /* detalhes */
  detailHead: { height: 250, justifyContent: "flex-end" },
  roundBtn: { position: "absolute", top: 12, width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(11,14,20,0.75)", borderWidth: 1, borderColor: "rgba(255,255,255,0.1)", alignItems: "center", justifyContent: "center" },
  detailText: { paddingHorizontal: spacing.md, paddingBottom: 18 },
  detailTitle: { fontSize: fontSize.xl, fontWeight: "800", lineHeight: 28, color: "#FFFFFF" },
  detailMeta: { fontSize: fontSize.xs, color: "rgba(255,255,255,0.8)" },
  /* sheets */
  sheetWrap: { position: "absolute", left: 0, right: 0, bottom: 0 },
  sheet: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: spacing.md },
  sheetTitle: { fontSize: fontSize.xs, fontWeight: "600", color: colors.muted, paddingHorizontal: spacing.sm, marginBottom: spacing.sm },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 8 },
  actionLabel: { fontSize: fontSize.sm },
  cancel: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingVertical: 12, marginTop: spacing.sm },
  /* cartão continue assistindo */
  card: { flexDirection: "row", alignItems: "center", gap: spacing.sm, borderRadius: radius.lg, padding: spacing.sm, marginTop: spacing.md },
  cardInfo: { flex: 1, minWidth: 0, gap: 4, alignItems: "flex-start" },
  seriesPill: { flexDirection: "row", alignItems: "center", gap: 2, borderWidth: 1, borderColor: "rgba(255,255,255,0.15)", borderRadius: radius.full, paddingHorizontal: 10, paddingVertical: 4 },
  seriesPillText: { fontSize: fontSize.xxs, fontWeight: "700", letterSpacing: 0.275, color: colors.text },
  codeRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  code: { fontSize: fontSize.sm, fontWeight: "700", color: colors.text },
  plusPill: { flexDirection: "row", alignItems: "center", gap: 2, backgroundColor: "rgba(232,163,61,0.15)", borderRadius: radius.full, paddingHorizontal: 6, paddingTop: 2, paddingBottom: 3 },
  plusText: { fontSize: fontSize.micro, fontWeight: "700", color: colors.primary },
  episode: { fontSize: fontSize.xs },
  badgeBox: { height: 18, minWidth: 90 },
  badge: { alignSelf: "flex-start", backgroundColor: "rgba(255,255,255,0.1)", borderRadius: radius.full, paddingHorizontal: 8, paddingVertical: 2 },
  badgeOk: { backgroundColor: colors.success },
  badgeText: { fontSize: 9, fontWeight: "600", color: colors.text },
  check: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", marginRight: 4 },
  /* categorias */
  catRow: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 12, paddingVertical: 12, paddingRight: 14, paddingLeft: 18, overflow: "hidden" },
  catBar: { position: "absolute", left: 0, top: 0, bottom: 0, width: 4 },
  catDot: { width: 10, height: 10, borderRadius: 5 },
  catName: { fontSize: fontSize.sm, fontWeight: "700" },
  catDesc: { fontSize: fontSize.xs },
  /* pendentes */
  handle: { alignSelf: "center", width: 36, height: 4, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.15)", marginBottom: spacing.sm },
  pendingHeader: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: spacing.xs },
  pendingHeaderTitle: { flex: 1, fontSize: fontSize.sm, fontWeight: "700", color: colors.text },
  closeBtn: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.06)" },
  pendingRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.sm, paddingHorizontal: spacing.xs },
  pendingCode: { width: 72, fontSize: fontSize.xsPlus, fontWeight: "700", color: colors.muted },
  pendingTitle: { flex: 1, fontSize: fontSize.sm, color: colors.text },
  markButton: { width: 30, height: 30, borderRadius: 15, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  /* listas */
  mosaicBox: { width: 170, marginTop: spacing.lg },
  mosaic: { width: 170, height: 170, borderRadius: radius.card, overflow: "hidden", backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, flexDirection: "row", flexWrap: "wrap", gap: 2 },
  tile: { width: 83, height: 83, overflow: "hidden", backgroundColor: colors.surface },
  listName: { marginTop: spacing.xs, fontSize: fontSize.sm, fontWeight: "700", color: colors.text },
  listCount: { fontSize: fontSize.xxs, marginTop: 2 },
  /* recomendar */
  recHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: spacing.sm },
  recTitle: { flex: 1, marginRight: spacing.sm, fontSize: fontSize.sm, fontWeight: "600", color: colors.text },
  recInput: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background, borderRadius: radius.md, padding: spacing.sm, marginBottom: spacing.sm },
  personRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, borderRadius: radius.md, paddingHorizontal: spacing.xs, paddingVertical: spacing.sm },
  avatar: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  avatarText: { fontSize: fontSize.sm, fontWeight: "800", color: "#FFFFFF" },
  personName: { flex: 1, fontSize: fontSize.sm, fontWeight: "500", color: colors.text },
  personUser: { fontSize: fontSize.xs },
  radio: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: colors.border },
  recMessage: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background, borderRadius: radius.md, padding: spacing.sm, minHeight: 60, marginVertical: spacing.sm },
  sendButton: { alignItems: "center", justifyContent: "center", borderRadius: radius.md, paddingVertical: spacing.sm + 2 },
  sendText: { color: colors.background, fontWeight: "700", fontSize: fontSize.sm },
});

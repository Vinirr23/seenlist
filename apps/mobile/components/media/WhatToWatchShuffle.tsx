import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { Feather } from "@expo/vector-icons";
import { Text } from "@/components/ui";
import { colors, fontSize } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";

/**
 * NOVO (a pedido, 2026-12-10 — "o escolhe pra mim, preciso que apareça uma
 * animação tipo como se tivesse realmente escolhendo e não só subir o
 * sheet com o filme lá"; mockup "baralho" aprovado: "ficou perfeito,
 * quero que fique exatamente assim no app") — as cartas entram em leque,
 * juntam num monte, embaralham 3 vezes e a de cima vira revelando o
 * pôster do filme escolhido. Verso das cartas = logo do SeenList
 * (`splash-mark.png`).
 *
 * Só usa `Animated` do React Native (driver nativo), com UM único valor
 * de tempo (`t`, 0→1) e várias `interpolate` por carta — nenhuma callback
 * de worklet do Reanimated (histórico de crash documentado no projeto) e
 * nenhum `setState` durante a animação. A única callback é `onFinished`,
 * chamada em JS quando o `Animated.timing` termina.
 *
 * Quem escolhe o filme NÃO é este componente: `WhatToWatchSheet` já
 * decidiu (`pickNext`) antes de montá-lo e passa só o pôster e o motivo.
 */

const LOGO = require("@/assets/images/splash-mark.png");

/** Duração total da linha do tempo (ms). Os tempos abaixo são marcos nela. */
const TOTAL_MS = 4300;
const CARD_COUNT = 7;
const TOP = CARD_COUNT - 1;
const CARD_W = 110;
const CARD_H = 165;

// Marcos (ms) — mesmos do mockup aprovado.
const GATHER_END = 1200; // entrada em leque termina em ~820; aqui o monte já está formado
const SHUFFLE_START = 1200;
const SHUFFLE_ROUND_MS = 500; // 240 abrindo + 260 fechando
const SHUFFLE_ROUNDS = 3;
const SHUFFLE_END = SHUFFLE_START + SHUFFLE_ROUND_MS * SHUFFLE_ROUNDS; // 2700
const LIFT_END = 3080;
const FLIP_END = 3880;

/** Posição inicial espalhada (x, y, rotação) de cada carta — fixa, não aleatória, pra animação ser estável. */
const SCATTER: ReadonlyArray<readonly [number, number, number]> = [
  [-150, -240, -35],
  [140, -200, 28],
  [-120, 210, 22],
  [150, 180, -30],
  [-60, -260, 15],
  [70, 250, -18],
  [-160, 40, 38],
];

interface Frame {
  ms: number;
  x: number;
  y: number;
  r: number;
  s: number;
}

/** Remove marcos repetidos/fora de ordem (o `interpolate` exige inputRange crescente). */
function increasing<T extends { ms: number }>(frames: T[]): T[] {
  const out: T[] = [];
  for (const frame of frames) {
    const last = out[out.length - 1];
    if (!last || frame.ms > last.ms) out.push(frame);
  }
  return out;
}

function transformFrames(i: number): Frame[] {
  const scatter = SCATTER[i] ?? [0, 0, 0];
  const start = i * 50;
  const end = start + 520;
  const side = i % 2 === 1 ? 1 : -1;
  const stackX = i * 0.8;
  const stackY = -i * 1.2;
  const frames: Frame[] = [
    { ms: 0, x: scatter[0], y: scatter[1], r: scatter[2], s: 0.5 },
    { ms: start, x: scatter[0], y: scatter[1], r: scatter[2], s: 0.5 },
    { ms: end, x: (i - 3) * 24, y: 0, r: (i - 3) * 7, s: 1 }, // leque
    { ms: 820, x: (i - 3) * 24, y: 0, r: (i - 3) * 7, s: 1 },
    { ms: GATHER_END, x: stackX, y: stackY, r: 0, s: 1 }, // monte
  ];
  for (let k = 0; k < SHUFFLE_ROUNDS; k++) {
    const base = SHUFFLE_START + k * SHUFFLE_ROUND_MS;
    frames.push({ ms: base + 240, x: side * 66, y: stackY, r: side * 8, s: 1 }); // abre
    frames.push({ ms: base + 500, x: stackX, y: stackY, r: 0, s: 1 }); // fecha
  }
  if (i === TOP) {
    frames.push({ ms: LIFT_END, x: 0, y: -30, r: 0, s: 1.25 }); // levanta
    frames.push({ ms: FLIP_END, x: 0, y: -30, r: 0, s: 1.45 }); // cresce enquanto vira
    frames.push({ ms: TOTAL_MS, x: 0, y: -30, r: 0, s: 1.45 });
  } else {
    frames.push({ ms: SHUFFLE_END + 500, x: stackX, y: 60, r: 0, s: 0.85 }); // as outras caem e somem
    frames.push({ ms: TOTAL_MS, x: stackX, y: 60, r: 0, s: 0.85 });
  }
  return increasing(frames);
}

function opacityFrames(i: number): { ms: number; v: number }[] {
  const start = i * 50;
  const keep = i === TOP ? 1 : 0;
  return increasing([
    { ms: 0, v: 0 },
    { ms: start, v: 0 },
    { ms: start + 150, v: 1 },
    { ms: SHUFFLE_END, v: 1 },
    { ms: SHUFFLE_END + 500, v: keep },
    { ms: TOTAL_MS, v: keep },
  ]);
}

export function WhatToWatchShuffle({
  posterUrl,
  reason,
  onFinished,
}: {
  posterUrl: string | null;
  reason: "top-rated" | "popular" | null;
  onFinished: () => void;
}) {
  const { t } = useTranslation();
  const time = useRef(new Animated.Value(0)).current;
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  // Baixa o pôster já no começo — a carta só vira por volta de 3 s, então ele
  // costuma estar pronto; se não estiver, o sheet reaproveita o mesmo cache.
  useEffect(() => {
    if (posterUrl) {
      Promise.resolve(Image.prefetch(posterUrl)).catch(() => {});
    }
  }, [posterUrl]);

  useEffect(() => {
    const animation = Animated.timing(time, {
      toValue: 1,
      duration: TOTAL_MS,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) onFinishedRef.current();
    });
    return () => animation.stop();
  }, [time]);

  const range = (frames: { ms: number }[]) => frames.map((frame) => frame.ms / TOTAL_MS);

  const cards = useMemo(
    () =>
      Array.from({ length: CARD_COUNT }, (_, i) => {
        const frames = transformFrames(i);
        const input = range(frames);
        const opacityF = opacityFrames(i);
        return {
          i,
          translateX: time.interpolate({ inputRange: input, outputRange: frames.map((f) => f.x) }),
          translateY: time.interpolate({ inputRange: input, outputRange: frames.map((f) => f.y) }),
          rotate: time.interpolate({ inputRange: input, outputRange: frames.map((f) => `${f.r}deg`) }),
          scale: time.interpolate({ inputRange: input, outputRange: frames.map((f) => f.s) }),
          opacity: time.interpolate({ inputRange: range(opacityF), outputRange: opacityF.map((f) => f.v) }),
        };
      }),
    [time]
  );

  // CORRIGIDO (2026-12-10, "a carta vira e mostra a logo em vez da capa"): o RN NÃO tem
  // `preserve-3d` — `backfaceVisibility: hidden` de cada face olha só a rotação da PRÓPRIA
  // face, não a do pai. Com o `rotateY` no pai, o verso (0°) ficava sempre visível e a frente
  // (180° fixo) sempre escondida. Padrão que funciona: cada face gira sozinha — verso 0°→180°,
  // frente 180°→360° (as duas viram juntas, uma some quando a outra aparece, em 90°).
  const flipBack = useMemo(
    () =>
      time.interpolate({
        inputRange: [0, LIFT_END / TOTAL_MS, FLIP_END / TOTAL_MS, 1],
        outputRange: ["0deg", "0deg", "180deg", "180deg"],
      }),
    [time]
  );
  const flipFront = useMemo(
    () =>
      time.interpolate({
        inputRange: [0, LIFT_END / TOTAL_MS, FLIP_END / TOTAL_MS, 1],
        outputRange: ["180deg", "180deg", "360deg", "360deg"],
      }),
    [time]
  );
  const glow = useMemo(
    () =>
      time.interpolate({
        inputRange: [0, FLIP_END / TOTAL_MS, 4100 / TOTAL_MS, 1],
        outputRange: [0, 0, 1, 0.7],
      }),
    [time]
  );
  const searchingOpacity = useMemo(
    () =>
      time.interpolate({
        inputRange: [0, SHUFFLE_END / TOTAL_MS, (SHUFFLE_END + 100) / TOTAL_MS, 1],
        outputRange: [1, 1, 0, 0],
      }),
    [time]
  );
  const foundOpacity = useMemo(
    () =>
      time.interpolate({
        inputRange: [0, SHUFFLE_END / TOTAL_MS, (SHUFFLE_END + 100) / TOTAL_MS, 1],
        outputRange: [0, 0, 1, 1],
      }),
    [time]
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* Frase no topo: "Embaralhando…" até o monte formar, depois "Achei!". */}
      <View style={styles.sayWrap}>
        <Animated.View style={[styles.say, { opacity: searchingOpacity }]}>
          <Text style={styles.sayTitle}>{t("whatToWatch.shufflingTitle")}</Text>
          <Text variant="muted" style={styles.saySub}>
            {reason === "popular" ? t("whatToWatch.shufflingPopular") : t("whatToWatch.shufflingTopRated")}
          </Text>
        </Animated.View>
        <Animated.View style={[styles.say, { opacity: foundOpacity }]}>
          <Text style={styles.sayTitle}>{t("whatToWatch.found")}</Text>
          <Text variant="muted" style={styles.saySub}>
            {t("whatToWatch.foundHint")}
          </Text>
        </Animated.View>
      </View>

      <View style={styles.deck}>
        {/* Brilho dourado atrás da carta revelada. */}
        <Animated.View
          style={[
            styles.glow,
            { opacity: glow, transform: [{ translateY: -30 }, { scale: 1.45 }] },
          ]}
        />
        {cards.map((card) => {
          const isTop = card.i === TOP;
          return (
            <Animated.View
              key={card.i}
              style={[
                styles.card,
                {
                  opacity: card.opacity,
                  transform: [
                    { translateX: card.translateX },
                    { translateY: card.translateY },
                    { rotate: card.rotate },
                    { scale: card.scale },
                  ],
                },
              ]}
            >
              <Animated.View
                style={[styles.face, styles.back, isTop && { transform: [{ perspective: 900 }, { rotateY: flipBack }] }]}
              >
                <LinearGradient
                  colors={["#1b2440", "#0f1424"]}
                  start={{ x: 0.3, y: 0 }}
                  end={{ x: 0.7, y: 1 }}
                  style={StyleSheet.absoluteFill}
                />
                <View style={styles.backInner} />
                <Image source={LOGO} style={styles.logo} contentFit="contain" />
              </Animated.View>
              {isTop && (
                <Animated.View
                  style={[styles.face, styles.front, { transform: [{ perspective: 900 }, { rotateY: flipFront }] }]}
                >
                  {posterUrl ? (
                    <Image source={{ uri: posterUrl }} style={StyleSheet.absoluteFill} contentFit="cover" />
                  ) : (
                    <View style={styles.frontFallback}>
                      <Feather name="film" size={28} color={colors.muted} />
                    </View>
                  )}
                </Animated.View>
              )}
            </Animated.View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sayWrap: {
    position: "absolute",
    top: "11%",
    left: 0,
    right: 0,
    height: 52,
  },
  say: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  sayTitle: {
    fontSize: fontSize.lg,
    fontWeight: "800",
    color: colors.text,
    textAlign: "center",
  },
  saySub: {
    marginTop: 2,
    fontSize: fontSize.xs,
    textAlign: "center",
  },
  // Ponto central das cartas (ligeiramente acima do meio, como no mockup).
  deck: {
    position: "absolute",
    left: "50%",
    top: "42%",
    width: 0,
    height: 0,
  },
  card: {
    position: "absolute",
    width: CARD_W,
    height: CARD_H,
    left: -CARD_W / 2,
    top: -CARD_H / 2,
  },
  glow: {
    position: "absolute",
    width: CARD_W,
    height: CARD_H,
    left: -CARD_W / 2,
    top: -CARD_H / 2,
    borderRadius: 14,
    boxShadow: "0 0 26px rgba(232,163,61,0.9)",
  },
  face: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 10,
    overflow: "hidden",
    backfaceVisibility: "hidden",
  },
  back: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "rgba(232,163,61,0.65)",
  },
  backInner: {
    position: "absolute",
    top: 7,
    left: 7,
    right: 7,
    bottom: 7,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "rgba(232,163,61,0.28)",
  },
  logo: {
    width: 66,
    height: 66,
  },
  front: {
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.3)",
  },
  frontFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
});

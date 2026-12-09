import { useCallback, useEffect } from "react";
import { BackHandler } from "react-native";
import { useRouter } from "expo-router";
import { WelcomeCarousel } from "@/components/tutorial/WelcomeCarousel";
import { useFirstRunTutorial } from "@/lib/firstRunTutorial";

/**
 * Rota do carrossel de boas-vindas (2026-12-08). Aberta por cima da aba Séries na primeira
 * vez de uma conta elegível (ver `lib/firstRunTutorial.ts`); sem gesto de voltar. Sair —
 * "Pular", "Começar" ou o botão voltar do Android — grava a marca e fecha.
 */
export default function TutorialScreen() {
  const router = useRouter();
  const tutorial = useFirstRunTutorial();
  const { markSeen } = tutorial;

  const finish = useCallback(() => {
    markSeen("carousel");
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/series");
  }, [markSeen, router]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      finish();
      return true;
    });
    return () => subscription.remove();
  }, [finish]);

  return <WelcomeCarousel onFinish={finish} />;
}

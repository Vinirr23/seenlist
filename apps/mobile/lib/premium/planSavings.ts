/**
 * Economia do plano anual, calculada a partir dos PREÇOS QUE A LOJA DEVOLVE
 * (`displayPrice`, já no formato local, ex.: "R$ 39,90"). Nenhum valor é fixo no
 * código. Se os dois preços não puderem ser lidos com segurança (formato
 * inesperado, moedas diferentes, anual não mais barato), devolve `null` e a tela
 * simplesmente não mostra o selo de economia nem o "equivale a".
 *
 * A conta é feita em unidades menores (centavos) para não depender de ponto
 * flutuante: 39,90 / 12 = 3,325 vira exatamente 333 centavos (R$ 3,33).
 */
type PriceParts = {
  prefix: string;
  suffix: string;
  minor: number;
  fractionDigits: number;
  decimalSep: string;
  groupSep: string;
};

function parsePrice(display: string | null | undefined): PriceParts | null {
  if (!display) return null;
  const match = /\d[\d.,\s\u00a0\u202f]*\d|\d/.exec(display);
  if (!match) return null;
  const prefix = display.slice(0, match.index);
  const suffix = display.slice(match.index + match[0].length);
  const token = match[0].replace(/[\s\u00a0\u202f]/g, "");

  const lastDot = token.lastIndexOf(".");
  const lastComma = token.lastIndexOf(",");
  const lastSep = Math.max(lastDot, lastComma);
  let decimalSep = "";
  let groupSep = "";
  let intPart = token;
  let fracPart = "";

  if (lastSep >= 0) {
    const sepChar = lastDot > lastComma ? "." : ",";
    const otherChar = sepChar === "." ? "," : ".";
    const afterLen = token.length - lastSep - 1;
    const hasOther = token.includes(otherChar);
    const sameCount = token.split(sepChar).length - 1;
    // Decimal: sobra 1–2 dígitos depois do último separador, ou há os dois tipos de separador
    // (o último é o decimal). Caso contrário (ex.: "1.239"), é separador de milhar.
    if ((afterLen >= 1 && afterLen <= 2 && sameCount === 1) || (hasOther && afterLen !== 3)) {
      decimalSep = sepChar;
      groupSep = hasOther ? otherChar : "";
      intPart = token.slice(0, lastSep);
      fracPart = token.slice(lastSep + 1);
    } else if (hasOther) {
      return null;
    } else {
      groupSep = sepChar;
      intPart = token;
    }
  }

  const intDigits = intPart.replace(/[.,]/g, "");
  if (!/^\d+$/.test(intDigits) || (fracPart && !/^\d+$/.test(fracPart))) return null;
  const fractionDigits = fracPart.length;
  const minor = Number(intDigits + fracPart);
  if (!Number.isFinite(minor) || minor <= 0) return null;
  return { prefix, suffix, minor, fractionDigits, decimalSep, groupSep };
}

function formatPrice(parts: PriceParts, minor: number): string {
  const scale = 10 ** parts.fractionDigits;
  const whole = Math.floor(minor / scale);
  const frac = minor % scale;
  let wholeText = String(whole);
  if (parts.groupSep) wholeText = wholeText.replace(/\B(?=(\d{3})+(?!\d))/g, parts.groupSep);
  const fracText = parts.fractionDigits > 0 ? parts.decimalSep + String(frac).padStart(parts.fractionDigits, "0") : "";
  return `${parts.prefix}${wholeText}${fracText}${parts.suffix}`;
}

export type AnnualSavings = { percent: number; perMonthPrice: string };

export function computeAnnualSavings(
  monthlyDisplay: string | null | undefined,
  annualDisplay: string | null | undefined
): AnnualSavings | null {
  const monthly = parsePrice(monthlyDisplay);
  const annual = parsePrice(annualDisplay);
  if (!monthly || !annual) return null;
  if (monthly.prefix.trim() !== annual.prefix.trim() || monthly.suffix.trim() !== annual.suffix.trim()) return null;
  if (monthly.fractionDigits !== annual.fractionDigits) return null;

  const percent = Math.round((1 - annual.minor / (monthly.minor * 12)) * 100);
  if (percent <= 0 || percent >= 100) return null;
  const perMonthMinor = Math.round(annual.minor / 12);
  return { percent, perMonthPrice: formatPrice(annual, perMonthMinor) };
}

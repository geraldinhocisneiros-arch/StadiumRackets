// Mensalidade da escolinha (tênis/pickleball) lançada no Caixa com o mês
// de referência (payments.reference_month, sempre dia 1º do mês).

import { fmtBRL, todayISO } from "@/lib/format";

/** Dia do mês em que vence a mensalidade das escolinhas (tênis e pickleball). */
export const MENSALIDADE_DUE_DAY = 10;

/** Até o dia do vencimento (exclusive) a mensalidade do mês ainda está no prazo. */
export const isBeforeMensalidadeDueDay = (): boolean =>
  Number(todayISO().slice(8, 10)) < MENSALIDADE_DUE_DAY;

/**
 * Lembrete de vencimento da mensalidade da escolinha — texto definido pela
 * gerência, com o valor. Usado no lançamento do caixa e no aviso de véspera.
 */
export const mensalidadeDueReminderText = (amount: number): string =>
  `Oi, gente! Tudo bem? 😊 Passando só pra lembrar que o dia ${MENSALIDADE_DUE_DAY} está chegando ` +
  `e é a data de vencimento da mensalidade, no valor de *${fmtBRL(amount)}*.\n\n` +
  `Abraço,\nEquipe Stadium Rackets 🎾`;

const MONTHS = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

/** Recebe o nome da categoria já normalizado (sem acento, minúsculo). */
export const isEscolinhaCategory = (catNorm: string): boolean => catNorm.startsWith("escolinha");

/** Categorias lançadas com mês de referência: mensalidade e Play Pickleball. */
export const hasReferenceMonth = (catNorm: string): boolean =>
  isEscolinhaCategory(catNorm) || catNorm === "play pickleball";

/*
 * Tênis e pickleball funcionam igual: "Gerar mensalidades" lança o débito do
 * mês na conta e o pagamento no Caixa entra como CRÉDITO que abate.
 */

const ref = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}-01`;

/** Mês atual (fuso de Recife) como "2026-11-01". */
export const currentMonthRef = (): string => todayISO().slice(0, 7) + "-01";

/** "2026-11-01" → "nov/26" */
export const shortMonthRef = (iso: string): string =>
  `${MONTHS[Number(iso.slice(5, 7)) - 1]!.slice(0, 3)}/${iso.slice(2, 4)}`;

/** "2026-11-01" → "novembro/2026" */
export const longMonthRef = (iso: string): string =>
  `${MONTHS[Number(iso.slice(5, 7)) - 1]}/${iso.slice(0, 4)}`;

/**
 * Opções do seletor: 2 meses antes até 2 depois do atual (pagamento
 * atrasado ou adiantado). Inclui o mês já gravado no lançamento, se estiver
 * fora dessa faixa.
 */
export function mensalidadeMonthOptions(selected?: string): Array<[string, string]> {
  const t = todayISO();
  const y = Number(t.slice(0, 4));
  const m = Number(t.slice(5, 7));
  const out: string[] = [];
  for (let d = -2; d <= 2; d++) {
    const idx = y * 12 + (m - 1) + d;
    out.push(ref(Math.floor(idx / 12), (idx % 12) + 1));
  }
  if (selected && !out.includes(selected)) out.push(selected);
  out.sort();
  return out.map((v) => [v, longMonthRef(v)]);
}

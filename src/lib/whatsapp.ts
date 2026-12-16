import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { fmtBRL, fmtDate } from "@/lib/format";
import { longMonthRef, mensalidadeDueReminderText } from "@/lib/mensalidade";
import { buildOpenDebtReminder } from "@/lib/open-debt";
import { courtLongLabel, courtShort } from "@/lib/court-map";

/** Normaliza telefone para o formato wa.me (somente dígitos, com DDI 55 quando ausente). */
export function normalizePhoneForWhatsApp(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D+/g, "");
  if (!digits) return null;
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) return digits;
  if (digits.length === 10 || digits.length === 11) return "55" + digits;
  return digits;
}

/** Celular/tablet: lá o wa.me abre o app do WhatsApp, que trata emoji direito. */
function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

const WHATSAPP_DESTINO_KEY = "sr.whatsapp.destino.v1";

/**
 * No computador, onde o link abre: "app" (aplicativo do WhatsApp instalado)
 * ou "web" (WhatsApp Web no navegador). Padrão: app no Mac, web nos demais —
 * no Windows o aplicativo trocava os emojis da mensagem por "�". Dá para
 * trocar por computador: localStorage["sr.whatsapp.destino.v1"] = "app" | "web".
 */
export function whatsappDestino(): "app" | "web" {
  if (typeof window === "undefined") return "web";
  try {
    const saved = window.localStorage.getItem(WHATSAPP_DESTINO_KEY);
    if (saved === "app" || saved === "web") return saved;
  } catch {
    /* sem localStorage: segue o padrão */
  }
  return /Mac/i.test(navigator.platform || navigator.userAgent) ? "app" : "web";
}

/**
 * Monta o link do WhatsApp com mensagem pré-preenchida. Celular: wa.me (abre
 * o app). Computador: aplicativo (whatsapp://) ou WhatsApp Web, conforme
 * whatsappDestino().
 */
export function buildWhatsAppUrl(phone: string, message: string): string {
  const text = encodeURIComponent(message);
  if (isMobileDevice()) return `https://wa.me/${phone}?text=${text}`;
  if (whatsappDestino() === "app") return `whatsapp://send?phone=${phone}&text=${text}`;
  return `https://web.whatsapp.com/send?phone=${phone}&text=${text}`;
}

/** Converte um link wa.me / WhatsApp Web no equivalente do aplicativo. */
function toAppUrl(url: string): string {
  const wa = url.match(/^https:\/\/wa\.me\/(\d*)\?(.*)$/);
  if (wa) return `whatsapp://send?${wa[1] ? `phone=${wa[1]}&` : ""}${wa[2]}`;
  const web = url.match(/^https:\/\/web\.whatsapp\.com\/send\?(.*)$/);
  if (web) return `whatsapp://send?${web[1]}`;
  return url;
}

/**
 * Abre o WhatsApp. No aplicativo, dispara o link whatsapp:// sem abrir aba
 * nova; no Web, reutiliza a mesma aba/janela nomeada.
 */
export function openWhatsApp(url: string) {
  const useApp = !isMobileDevice() && whatsappDestino() === "app";
  const target = useApp ? toAppUrl(url) : url;
  if (target.startsWith("whatsapp://")) {
    const a = document.createElement("a");
    a.href = target;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  const whatsappWindow = window.open(target, "stadium_whatsapp_web");
  whatsappWindow?.focus();
}

/**
 * Retorna true se o usuário atual pode enviar notificações WhatsApp para clientes.
 * Apenas admin/diretoria/recepcionista. Professores (e demais papéis) ficam bloqueados.
 */
let _staffCache: { userId: string; allowed: boolean } | null = null;
export async function canSendClientWhatsApp(): Promise<boolean> {
  try {
    const { data: userData } = await supabase.auth.getUser();
    const userId = userData.user?.id;
    if (!userId) return false;
    if (_staffCache && _staffCache.userId === userId) return _staffCache.allowed;
    const { data: rows } = await supabase.from("user_roles").select("role").eq("user_id", userId);
    const roles = (rows ?? []).map((r) => r.role as string);
    const allowed =
      roles.includes("admin") || roles.includes("diretoria") || roles.includes("recepcionista");
    _staffCache = { userId, allowed };
    return allowed;
  } catch {
    return false;
  }
}

/**
 * Contextos que geram follow-up de cobrança: só a cobrança da aba
 * Inadimplentes ("overdue" — também usada pelos botões de 2ª mensagem e
 * lembrete do Acompanhamento de cobrança). Por pedido explícito, o aviso
 * diário de véspera ("open_debt_d1"), a calculadora de crédito
 * ("month_end_credit_reminder") e os avisos da aba Caixa, do limite de
 * débito ficam de fora, mesmo sendo cobrança.
 */
const COBRANCA_CONTEXTS = new Set(["overdue"]);

/** Registra no banco que um WhatsApp foi enviado para o cliente. */
export async function logWhatsAppSent(clientId: string, context?: string) {
  try {
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr) console.error("[whatsapp] getUser error", userErr);
    const userId = userData.user?.id ?? null;
    if (!userId) {
      console.warn("[whatsapp] sem usuário autenticado — log não será gravado");
      return;
    }
    const { error } = await supabase.from("whatsapp_notifications").insert({
      client_id: clientId,
      sent_by: userId,
      context: context ?? null,
    });
    if (error) console.error("[whatsapp] insert error", error);

    // Toda mensagem de cobrança cria/atualiza um follow-up pendente, pra
    // a equipe conseguir acompanhar e marcar como resolvido quando o
    // cliente pagar — ver "Acompanhamento de cobrança" no menu.
    if (context && COBRANCA_CONTEXTS.has(context)) {
      const { error: followupError } = await supabase.rpc("cobranca_followup_register_send", {
        _client_id: clientId,
        _context: context,
      });
      if (followupError) console.error("[whatsapp] followup register error", followupError);
    }
  } catch (e) {
    console.error("[whatsapp] log exception", e);
  }
}

interface NotifyParams {
  clientId: string;
  amount: number;
  accountDirection?: string | null;
  /** ISO timestamp do pagamento (paid_at). Usado para agrupar lançamentos do mesmo horário. */
  paidAt?: string | null;
  /** Horário de início da quadra (HH:MM[:SS]). Usado para agrupar lançamentos do mesmo slot. */
  startTime?: string | null;
  /** Nome da categoria do pagamento (ex: estorno). */
  categoryName?: string | null;
  /** Se o pagamento já foi recebido (pagamento direto, fora da conta corrente). */
  received?: boolean | null;
  /** Mês da mensalidade da escolinha ("2026-11-01"). */
  referenceMonth?: string | null;
  /** Pagamento(s) a que o aviso se refere — permite substituir o aviso quando o lançamento é editado. */
  paymentIds?: string[];
  /** Aviso de um lançamento que foi editado (valor corrigido). */
  edited?: boolean;
}

function normCat(name: string | null | undefined): string {
  return (name ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * "Escolinha Tenis" → "Escolinha de Tênis", "Escolinha Pickleball" →
 * "Escolinha de Pickleball". Null se a categoria não for de escolinha.
 */
export function escolinhaLabel(categoryName: string | null | undefined): string | null {
  const n = normCat(categoryName);
  if (!n.startsWith("escolinha")) return null;
  if (n.includes("tenis")) return "Escolinha de Tênis";
  if (n.includes("pickle")) return "Escolinha de Pickleball";
  return "Escolinha";
}

interface FamilyMember {
  id: string;
  firstName: string;
  fullName: string;
  balance: number;
  isResponsible: boolean;
}

/**
 * Lista o responsável + todos os dependentes com seus saldos individuais.
 * Ordem: responsável primeiro, depois dependentes em ordem alfabética.
 */
async function getFamilyBalances(
  responsibleId: string,
  responsibleFullName: string,
): Promise<FamilyMember[]> {
  // Dependente com cadastro inativo (ex.: aluno que saiu da escolinha) não
  // entra na conta da família: a dívida dele não é cobrada do responsável.
  const { data: deps } = await supabase
    .from("clients")
    .select("id, full_name")
    .ilike("financial_responsible", responsibleFullName)
    .eq("active", true);

  const seen = new Set<string>([responsibleId]);
  const members: { id: string; full_name: string; isResponsible: boolean }[] = [
    { id: responsibleId, full_name: responsibleFullName, isResponsible: true },
  ];
  for (const d of deps ?? []) {
    if (seen.has(d.id)) continue;
    seen.add(d.id);
    members.push({ id: d.id, full_name: d.full_name, isResponsible: false });
  }

  const balances = await Promise.all(
    members.map(async (m) => {
      const { data } = await supabase.rpc("client_account_balance", { _client_id: m.id });
      return Number(data ?? 0);
    }),
  );

  const result: FamilyMember[] = members.map((m, i) => ({
    id: m.id,
    firstName: m.full_name.split(" ")[0],
    fullName: m.full_name,
    balance: balances[i],
    isResponsible: m.isResponsible,
  }));

  const resp = result.find((m) => m.isResponsible)!;
  const others = result
    .filter((m) => !m.isResponsible)
    .sort((a, b) => a.fullName.localeCompare(b.fullName, "pt-BR"));
  return [resp, ...others];
}

function formatFamilyBlock(members: FamilyMember[], title: string): string {
  const total = members.reduce((s, m) => s + m.balance, 0);
  let header: string;
  if (total < 0) header = `*${title}: ${fmtBRL(Math.abs(total))} pra acertar*`;
  else if (total > 0) header = `*${title}: ${fmtBRL(total)} (positivo)*`;
  else header = `*${title}: zerado*`;

  const lines = members.map((m) => {
    const v =
      m.balance < 0
        ? `-${fmtBRL(Math.abs(m.balance))}`
        : m.balance > 0
          ? `+${fmtBRL(m.balance)}`
          : fmtBRL(0);
    return `  • ${m.firstName}: ${v}`;
  });
  return [header, ...lines].join("\n");
}

async function buildNotificationMessage(params: NotifyParams): Promise<
  | {
      url: string;
      firstName: string;
    }
  | { error: string }
> {
  const {
    clientId,
    amount,
    accountDirection,
    paidAt,
    startTime,
    categoryName,
    received,
    referenceMonth,
  } = params;

  const { data: client } = await supabase
    .from("clients")
    .select("full_name, phone, financial_responsible, client_categories(name)")
    .eq("id", clientId)
    .maybeSingle();

  if (!client) return { error: "Cliente não encontrado." };

  // Se houver responsável financeiro, tenta localizar o telefone dele e enviar para ele.
  let recipientPhone = client.phone;
  let recipientFirstName = client.full_name.split(" ")[0];
  let dependentFirstName: string | null = null;
  let responsibleId: string | null = null;
  let responsibleFullName: string | null = null;

  if (client.financial_responsible && client.financial_responsible.trim()) {
    const respName = client.financial_responsible.trim();
    const { data: respRows } = await supabase
      .from("clients")
      .select("id, full_name, phone")
      .ilike("full_name", respName)
      .limit(1);
    const resp = respRows?.[0];
    if (resp && normalizePhoneForWhatsApp(resp.phone)) {
      recipientPhone = resp.phone;
      recipientFirstName = resp.full_name.split(" ")[0];
      dependentFirstName = client.full_name.split(" ")[0];
      responsibleId = resp.id;
      responsibleFullName = resp.full_name;
    }
  }

  const phone = normalizePhoneForWhatsApp(recipientPhone);
  if (!phone) return { error: "Cliente sem telefone cadastrado." };

  // A mensagem fala só do lançamento que acabou de ser feito. Antes somava
  // tudo do cliente no mesmo dia/horário (débito + crédito, outra quadra,
  // luz...) e o cliente recebia um valor misturado. O saldo abaixo já
  // mostra a situação completa da conta.
  const displayAmount = amount;

  // Mensalidade de escolinha: lançamento na categoria Escolinha, ou cliente
  // de escolinha com lançamento "Mensalista" (ou sem categoria) que não é
  // de quadra — é assim que a recepção lança a mensalidade dos alunos.
  const clientCatName =
    (client as { client_categories?: { name: string } | null }).client_categories?.name ?? null;
  const payCat = normCat(categoryName);
  const escolinha =
    escolinhaLabel(categoryName) ??
    ((payCat === "" || payCat === "mensalista") && !startTime
      ? escolinhaLabel(clientCatName)
      : null);

  // Mensalidade paga direto (sem passar pela conta) é recibo: sem saldo.
  // Se passou pela conta (débito da mensalidade gerado em Turmas e o
  // pagamento como crédito), o saldo mostra se o mês ficou quitado.
  let saldoBlock: string;
  if (escolinha && !accountDirection) {
    saldoBlock = "";
  } else if (responsibleId && responsibleFullName) {
    const family = await getFamilyBalances(responsibleId, responsibleFullName);
    saldoBlock = formatFamilyBlock(
      family,
      `Saldo consolidado da conta (${family[0].firstName} + dependentes)`,
    );
  } else {
    const { data: balanceData } = await supabase.rpc("client_account_balance", {
      _client_id: clientId,
    });
    const balance = Number(balanceData ?? 0);
    saldoBlock =
      balance < 0
        ? `*Valor pra acertar: ${fmtBRL(Math.abs(balance))}*`
        : balance > 0
          ? `*Crédito disponível: ${fmtBRL(balance)}*`
          : "*Saldo zerado*";
  }

  const catNorm = (categoryName ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  const isEstorno = catNorm === "estorno" && !escolinha;

  const contaRef = dependentFirstName ? `na conta de ${dependentFirstName}` : "na sua conta";

  // Formata data e hora do registro de pagamento
  let quandoLinha = "";
  if (paidAt) {
    const d = new Date(paidAt);
    if (!Number.isNaN(d.getTime())) {
      const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Recife" }).format(d);
      const horaSlot = startTime
        ? startTime.length >= 5
          ? startTime.slice(0, 5)
          : startTime
        : null;
      const hora =
        horaSlot ??
        new Intl.DateTimeFormat("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "America/Recife",
        }).format(d);
      if (!escolinha) quandoLinha = `📅 ${dia} às ${hora}`;
    }
  }

  const intro = `Oi, ${recipientFirstName}! Tudo bem? 😊 Aqui é da Stadium Rackets.`;

  // Mensalidade da escolinha: é gerada no dia 1º, mas cada aluno tem o seu
  // dia de vencimento — então a mensagem é um lembrete da mensalidade do
  // mês (sem dia), nunca "em aberto", e não leva o lembrete de saldo devedor.
  if (escolinha) {
    const doAluno = dependentFirstName ? ` de ${dependentFirstName}` : "";
    const mes = referenceMonth ? ` de ${longMonthRef(referenceMonth).split("/")[0]}` : "";
    const mensalidade = `mensalidade${mes} da *${escolinha}*${doAluno}`;
    const isPagamento =
      accountDirection === "credito" || (accountDirection !== "debito" && received !== false);
    // Lembrete da mensalidade: texto fixo definido pela gerência — o
    // vencimento das escolinhas é sempre no dia 10.
    const message = isPagamento
      ? `${intro}\n\n` +
        `Recebemos o pagamento da ${mensalidade}, no valor de *${fmtBRL(displayAmount)}*. Muito obrigado! 🙌` +
        (saldoBlock ? `\n\n${saldoBlock}` : "") +
        `\n\nQualquer dúvida, estamos por aqui. Boas aulas! 🎾`
      : mensalidadeDueReminderText(displayAmount);
    return { url: buildWhatsAppUrl(phone, message), firstName: recipientFirstName };
  }

  const linhaLancamento = isEstorno
    ? `Fizemos um estorno de *${fmtBRL(displayAmount)}* ${contaRef}.`
    : accountDirection === "credito"
      ? `Recebemos seu pagamento de *${fmtBRL(displayAmount)}* e já está ${contaRef}. Obrigado! 🙌`
      : `Passando só pra te deixar por dentro: anotamos *${fmtBRL(displayAmount)}* ${contaRef} pelo uso da quadra.`;

  const sobreDependente = dependentFirstName
    ? `\n\nEssa mensagem é sobre a conta de *${dependentFirstName}*.`
    : "";

  const debtReminder = await buildOpenDebtReminder(clientId, dependentFirstName);

  // Quando já vai o lembrete do saldo em aberto (com o mesmo valor e os
  // lançamentos), o bloco de saldo só repetiria a cobrança — fica de fora
  // na conta individual. Na conta familiar ele mostra o detalhe por pessoa.
  if (debtReminder && !responsibleId) saldoBlock = "";

  // A mensagem do lançamento NÃO confirma reserva: a confirmação vai em
  // mensagem separada (offerBookingReservedNotification). As duas juntas
  // confundiam o cliente.
  const message =
    `${intro}${sobreDependente}\n\n` +
    `${linhaLancamento}\n` +
    (quandoLinha ? `${quandoLinha}\n` : "") +
    (saldoBlock ? `\n${saldoBlock}\n\n` : "\n") +
    (debtReminder ? `${debtReminder}\n\n` : "") +
    `Qualquer coisa, estamos por aqui. Bom jogo! 🎾`;

  return { url: buildWhatsAppUrl(phone, message), firstName: recipientFirstName };
}

/** Aviso de WhatsApp aberto por lançamento (id do pagamento → id do toast). */
const paymentToastIds = new Map<string, string>();

/**
 * Após registrar um pagamento, oferece um toast com botão "Enviar WhatsApp".
 */
export async function offerWhatsAppPaymentNotification(
  params: NotifyParams,
  onSent?: (clientId: string) => void,
) {
  // Aviso já aberto para este(s) lançamento(s): o novo o substitui (mesmo id),
  // em vez de deixar na tela um aviso com o valor antigo.
  const ids = params.paymentIds ?? [];
  const toastId =
    ids.map((i) => paymentToastIds.get(i)).find((t): t is string => !!t) ??
    (ids[0] ? `wa-pay-${ids[0]}` : `wa-${params.clientId}-${Date.now()}`);
  ids.forEach((i) => paymentToastIds.set(i, toastId));

  const result = await buildNotificationMessage(params);
  if ("error" in result) {
    toast.dismiss(toastId);
    if (result.error === "Cliente sem telefone cadastrado.") {
      toast.info("Cliente sem telefone cadastrado — não é possível enviar WhatsApp.");
    }
    return;
  }
  const { url, firstName } = result;

  toast.success(
    params.edited ? `Avisar ${firstName} (valor corrigido)?` : `Avisar ${firstName} no WhatsApp?`,
    {
      id: toastId,
      description: params.edited
        ? "Lançamento editado. Clique para enviar a mensagem com o valor e o saldo atualizados."
        : "Clique para enviar a mensagem com o saldo atualizado.",
      duration: Infinity, // fica até clicar em Enviar ou fechar no X
      action: {
        label: "Enviar WhatsApp",
        onClick: () => {
          openWhatsApp(url);
          void logWhatsAppSent(params.clientId, "payment");
          onSent?.(params.clientId);
        },
      },
    },
  );
}

/**
 * Após EDITAR um lançamento: substitui o aviso anterior (que tinha o valor
 * antigo) por um novo, com o valor e o saldo atualizados. Se o lançamento
 * ficou sem cliente ou com valor zero, só fecha o aviso antigo.
 */
export async function offerWhatsAppForEditedPayment(
  paymentId: string,
  params: Omit<NotifyParams, "paymentIds" | "edited">,
  onSent?: (clientId: string) => void,
) {
  if (!params.clientId || !(params.amount > 0)) {
    dismissPaymentNotification(paymentId);
    return;
  }
  await offerWhatsAppPaymentNotification(
    { ...params, paymentIds: [paymentId], edited: true },
    onSent,
  );
}

/** Fecha o aviso de WhatsApp pendente de um lançamento (ex.: valor zerado na edição). */
export function dismissPaymentNotification(paymentId: string) {
  const id = paymentToastIds.get(paymentId);
  if (id) toast.dismiss(id);
}

/**
 * Abre o WhatsApp com mensagem de cobrança de saldo em aberto (inadimplência).
 * Se o cliente tiver responsável financeiro com telefone, envia para ele.
 */
export async function sendOverdueBalanceReminder(clientId: string) {
  const { data: client } = await supabase
    .from("clients")
    .select("full_name, phone, financial_responsible")
    .eq("id", clientId)
    .maybeSingle();

  if (!client) {
    toast.error("Cliente não encontrado.");
    return;
  }

  let recipientPhone = client.phone;
  let recipientFirstName = client.full_name.split(" ")[0];
  let dependentFirstName: string | null = null;
  let responsibleId: string | null = null;
  let responsibleFullName: string | null = null;

  if (client.financial_responsible && client.financial_responsible.trim()) {
    const respName = client.financial_responsible.trim();
    const { data: respRows } = await supabase
      .from("clients")
      .select("id, full_name, phone")
      .ilike("full_name", respName)
      .limit(1);
    const resp = respRows?.[0];
    if (resp && normalizePhoneForWhatsApp(resp.phone)) {
      recipientPhone = resp.phone;
      recipientFirstName = resp.full_name.split(" ")[0];
      dependentFirstName = client.full_name.split(" ")[0];
      responsibleId = resp.id;
      responsibleFullName = resp.full_name;
    }
  }

  const phone = normalizePhoneForWhatsApp(recipientPhone);
  if (!phone) {
    toast.info("Cliente sem telefone cadastrado — não é possível enviar WhatsApp.");
    return;
  }

  let message: string;
  if (responsibleId && responsibleFullName) {
    const family = await getFamilyBalances(responsibleId, responsibleFullName);
    const total = family.reduce((s, m) => s + m.balance, 0);
    if (total >= 0) {
      toast.info("A conta familiar não possui saldo em aberto.");
      return;
    }
    const block = formatFamilyBlock(
      family,
      `Saldo em aberto consolidado (${family[0].firstName} + dependentes)`,
    );
    const intro =
      `Oi, ${recipientFirstName}! Tudo bem? 😊 Aqui é da Stadium Rackets.\n\n` +
      `Passando rapidinho só pra te lembrar que ficou um valor pra acertar na conta da família:`;
    message =
      `${intro}\n\n` +
      `${block}\n\n` +
      `Quando vierem jogar, é só falar com a gente na recepção, ou, se preferir, chama por aqui mesmo que a gente ajuda. ` +
      `E se alguma coisa não bater, avisa que a gente confere junto, tá?\n\n` +
      `Um abraço e bom jogo! 🎾`;
  } else {
    const { data: balanceData } = await supabase.rpc("client_account_balance", {
      _client_id: clientId,
    });
    const balance = Number(balanceData ?? 0);
    if (balance >= 0) {
      toast.info("Este cliente não possui saldo em aberto.");
      return;
    }
    const valorAberto = fmtBRL(Math.abs(balance));
    message =
      `Oi, ${recipientFirstName}! Tudo bem? 😊 Aqui é da Stadium Rackets.\n\n` +
      `Passando rapidinho só pra te lembrar que ficou um valor de *${valorAberto}* pra acertar aqui no clube.\n\n` +
      `Quando vier jogar, é só falar com a gente na recepção, ou, se preferir, chama por aqui mesmo que a gente ajuda. ` +
      `E se alguma coisa não bater, avisa que a gente confere junto, tá?\n\n` +
      `Um abraço e bom jogo! 🎾`;
  }

  openWhatsApp(buildWhatsAppUrl(phone, message));
  void logWhatsAppSent(clientId, "overdue");
}

/**
 * Alerta de limite de débito atingido (clientes mensalistas) — mensagem
 * em tom acolhedor (pedido da gerência), nome/valor vindos dos dados do
 * cliente. Abre o WhatsApp já preenchido; o envio em si só acontece
 * quando o usuário clica em enviar dentro do próprio WhatsApp.
 */
export function sendDebtLimitAlertWhatsApp(params: {
  clientId: string;
  fullName: string;
  phone: string | null;
  debtAmount: number;
}) {
  const phone = normalizePhoneForWhatsApp(params.phone);
  if (!phone) {
    toast.info("Cliente sem telefone cadastrado — não é possível enviar WhatsApp.");
    return;
  }
  const firstName = params.fullName.split(" ")[0];
  const message = `Olá, ${firstName}! Tudo bem? Aqui é da Stadium Rackets. 🎾

Notamos que sua conta está com um saldo em aberto de *${fmtBRL(params.debtAmount)}* e queremos te ajudar a manter seu horário fixo garantido.

Como os horários de mensalista funcionam com pagamento antecipado, o ideal é acertar esse valor e já deixar crédito para as locações que ainda faltam no mês — assim seu horário fica reservado pra você sem nenhuma preocupação.

Lembrando que, se precisar cancelar alguma locação com 3h ou mais de antecedência, o crédito fica guardado para usar depois.

Pode nos chamar por aqui ou passar na recepção que a gente resolve junto. Conte com a gente!`;
  openWhatsApp(buildWhatsAppUrl(phone, message));
  void logWhatsAppSent(params.clientId, "debt_limit_alert");
}

interface FamilyMonthEndMember {
  clientId: string;
  fullName: string;
  phone: string | null;
  isResponsible: boolean;
  currentBalance: number;
  amountNeeded: number;
}

/**
 * Cliente + responsável financeiro/dependentes (se houver), cada um com
 * seu próprio saldo e locações restantes do mês — mesma resolução por
 * nome usada em getFamilyBalances.
 */
async function getFamilyMonthEndProjection(clientId: string): Promise<FamilyMonthEndMember[]> {
  const { data } = await supabase.rpc("client_family_month_end_projection", {
    _client_id: clientId,
  } as never);
  return (
    (data as never as
      | {
          client_id: string;
          full_name: string;
          phone: string | null;
          is_responsible: boolean;
          current_balance: number;
          amount_needed: number;
        }[]
      | null) ?? []
  ).map((r) => ({
    clientId: r.client_id,
    fullName: r.full_name,
    phone: r.phone,
    isResponsible: r.is_responsible,
    currentBalance: Number(r.current_balance),
    amountNeeded: Number(r.amount_needed),
  }));
}

/**
 * Aviso proativo pro cliente (qualquer um, não só quem já estourou o
 * limite de débito) de que o crédito atual não é suficiente pra cobrir
 * as locações do horário fixo que ainda faltam no mês — usado pelo
 * cálculo de projeção de fim de mês no cadastro do cliente. Quando o
 * cliente tem um responsável financeiro ou dependentes (cada um com sua
 * própria conta), informa quanto cada um precisa adicionar e o total.
 */
export async function sendMonthEndCreditWhatsApp(params: { clientId: string }) {
  const family = await getFamilyMonthEndProjection(params.clientId);
  if (family.length === 0) {
    toast.error("Cliente não encontrado.");
    return;
  }
  const responsible = family.find((m) => m.isResponsible) ?? family[0];
  const phone = normalizePhoneForWhatsApp(responsible.phone);
  if (!phone) {
    toast.info("Cliente sem telefone cadastrado — não é possível enviar WhatsApp.");
    return;
  }

  let body: string;
  if (family.length === 1) {
    const m = family[0];
    const balanceLabel =
      m.currentBalance < 0
        ? `*${fmtBRL(Math.abs(m.currentBalance))} em aberto*`
        : fmtBRL(m.currentBalance);
    body = `Fizemos as contas do seu horário fixo: hoje seu saldo aqui no clube é de ${balanceLabel}, e ele ainda não cobre todas as locações que faltam neste mês.

Pra fechar o mês tranquilo, sugerimos adicionar *${fmtBRL(m.amountNeeded)}* de crédito.`;
  } else {
    const totalNeeded = family.reduce((s, m) => s + m.amountNeeded, 0);
    const lines = family
      .filter((m) => m.amountNeeded > 0)
      .map((m) => `  • ${m.fullName.split(" ")[0]}: ${fmtBRL(m.amountNeeded)}`)
      .join("\n");
    body = `Fizemos as contas dos horários fixos da família: o crédito atual ainda não cobre todas as locações que faltam neste mês. Ficou assim:

${lines}

Pra fechar o mês tranquilo, sugerimos adicionar ao todo *${fmtBRL(totalNeeded)}* de crédito (o valor de cada um está acima).`;
  }

  const message = `Olá, ${responsible.fullName.split(" ")[0]}! Tudo bem? Aqui é da Stadium Rackets. 🎾

${body}

Quando for melhor pra você, é só passar na recepção ou nos chamar por aqui. Qualquer dúvida, estamos à disposição!`;
  openWhatsApp(buildWhatsAppUrl(phone, message));
  void logWhatsAppSent(params.clientId, "month_end_credit_reminder");
}

/**
 * Envia diretamente — abre o WhatsApp Web/App com mensagem pronta.
 */
export async function sendWhatsAppPaymentNotification(params: NotifyParams) {
  const result = await buildNotificationMessage(params);
  if ("error" in result) {
    toast.error(result.error);
    return;
  }
  openWhatsApp(result.url);
  void logWhatsAppSent(params.clientId, "payment");
}

/**
 * Abre WhatsApp com mensagem solicitando confirmação de uma locação
 * (fixa ou avulsa). Envia para o responsável financeiro se houver.
 */
export async function sendBookingConfirmationRequest(params: {
  clientId: string;
  court: number;
  bookingDate: string; // YYYY-MM-DD
  startTime: string; // "HH:MM" ou "HH:MM:SS"
  endTime: string; // "HH:MM" ou "HH:MM:SS"
}) {
  const { clientId, court, bookingDate, startTime, endTime } = params;

  const { data: client } = await supabase
    .from("clients")
    .select("full_name, phone, financial_responsible")
    .eq("id", clientId)
    .maybeSingle();

  if (!client) {
    toast.error("Cliente não encontrado.");
    return;
  }

  let recipientPhone = client.phone;
  let recipientFirstName = client.full_name.split(" ")[0];
  let dependentFirstName: string | null = null;

  if (client.financial_responsible && client.financial_responsible.trim()) {
    const { data: respRows } = await supabase
      .from("clients")
      .select("full_name, phone")
      .ilike("full_name", client.financial_responsible.trim())
      .limit(1);
    const resp = respRows?.[0];
    if (resp && normalizePhoneForWhatsApp(resp.phone)) {
      recipientPhone = resp.phone;
      recipientFirstName = resp.full_name.split(" ")[0];
      dependentFirstName = client.full_name.split(" ")[0];
    }
  }

  const phone = normalizePhoneForWhatsApp(recipientPhone);
  if (!phone) {
    toast.info("Cliente sem telefone cadastrado — não é possível enviar WhatsApp.");
    return;
  }

  const [y, m, d] = bookingDate.split("-").map(Number);
  const dateBR = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
  const weekdayName = new Date(y!, (m ?? 1) - 1, d ?? 1).toLocaleDateString("pt-BR", {
    weekday: "long",
  });
  const wd = weekdayName.charAt(0).toUpperCase() + weekdayName.slice(1);
  const s = startTime.length >= 5 ? startTime.slice(0, 5) : startTime;
  const e = endTime.length >= 5 ? endTime.slice(0, 5) : endTime;
  const quadra = courtLongLabel(court);

  const todayBR = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Recife",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [todayDay, todayMonth, todayYear] = todayBR.split("/");
  const isToday = bookingDate === `${todayYear}-${todayMonth}-${todayDay}`;

  const intro = dependentFirstName
    ? `Olá ${recipientFirstName}! Stadium Rackets.\n\n*Esta mensagem é referente ao seu dependente ${dependentFirstName}.*`
    : `Olá ${recipientFirstName}! Stadium Rackets.`;

  const holiday = (await import("./holidays")).findHoliday(bookingDate);
  const motivo = holiday ? `\n\n- *MOTIVO: FERIADO — ${holiday.name.toUpperCase()}*` : "";

  const message =
    `${intro}\n\n` +
    `Poderia confirmar a locação abaixo, por favor?${motivo}\n\n` +
    (isToday ? `- *${wd}, ${dateBR} - HOJE*\n` : `- *${wd}, ${dateBR}*\n`) +
    `- *${s} às ${e}*\n` +
    `- *${quadra}*\n\n` +
    `Se não puder vir, avise com antecedência para liberarmos a quadra. Obrigado!`;

  openWhatsApp(buildWhatsAppUrl(phone, message));
  void logWhatsAppSent(clientId, "booking_confirmation");
}

/**
 * Oferece um toast para avisar o cliente sobre a reserva criada.
 * Não abre automaticamente — usuário decide clicar.
 */
export async function offerBookingReservedNotification(params: {
  clientId: string;
  court: number;
  bookingDate: string;
  startTime: string;
  endTime: string;
  isFixed?: boolean;
}) {
  if (!(await canSendClientWhatsApp())) return;
  const { data: client } = await supabase
    .from("clients")
    .select("full_name, phone, financial_responsible")
    .eq("id", params.clientId)
    .maybeSingle();
  if (!client) return;

  let phone = client.phone;
  let firstName = client.full_name.split(" ")[0];
  let dependentFirstName: string | null = null;

  if (client.financial_responsible && client.financial_responsible.trim()) {
    const { data: respRows } = await supabase
      .from("clients")
      .select("full_name, phone")
      .ilike("full_name", client.financial_responsible.trim())
      .limit(1);
    const resp = respRows?.[0];
    if (resp && normalizePhoneForWhatsApp(resp.phone)) {
      phone = resp.phone;
      firstName = resp.full_name.split(" ")[0];
      dependentFirstName = client.full_name.split(" ")[0];
    }
  }

  const normalized = normalizePhoneForWhatsApp(phone);
  if (!normalized) return;

  const [y, m, d] = params.bookingDate.split("-").map(Number);
  const dateBR = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
  const weekday = new Date(y!, (m ?? 1) - 1, d ?? 1).toLocaleDateString("pt-BR", {
    weekday: "long",
  });
  const wd = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  const s = params.startTime.slice(0, 5);
  const e = params.endTime.slice(0, 5);
  const quadra = courtLongLabel(params.court);

  const intro = dependentFirstName
    ? `Olá ${firstName}! Stadium Rackets.\n\n*Referente ao seu dependente ${dependentFirstName}.*`
    : `Olá ${firstName}! Stadium Rackets.`;

  const label = params.isFixed ? "seu horário fixo" : "sua reserva";
  const debtReminder = await buildOpenDebtReminder(params.clientId, dependentFirstName);
  const message =
    `${intro}\n\n` +
    `Confirmamos ${label}:\n\n` +
    `- *${wd}, ${dateBR}*\n` +
    `- *${s} às ${e}*\n` +
    `- *${quadra}*\n\n` +
    (debtReminder ? `${debtReminder}\n\n` : "") +
    `Qualquer coisa, é só nos avisar.`;

  toast.success(`Avisar ${firstName} no WhatsApp?`, {
    id: `wa-booking-${params.clientId}-${Date.now()}`,
    description: "Reserva criada. Envie a confirmação ao cliente.",
    duration: Infinity, // fica até clicar em Enviar ou fechar no X
    action: {
      label: "Enviar WhatsApp",
      onClick: () => {
        openWhatsApp(buildWhatsAppUrl(normalized, message));
        void logWhatsAppSent(params.clientId, "booking_created");
      },
    },
  });
}

/**
 * Oferece um toast para avisar o cliente sobre a MUDANÇA DE QUADRA de uma reserva.
 * Não abre automaticamente — usuário decide clicar.
 * Se fromCourt === toCourt, não faz nada.
 */
export async function offerBookingCourtChangeNotification(params: {
  clientId: string;
  fromCourt: number;
  toCourt: number;
  bookingDate: string;
  startTime: string;
  endTime: string;
  isFixed?: boolean;
}) {
  if (params.fromCourt === params.toCourt) return;
  if (!(await canSendClientWhatsApp())) return;

  const { data: client } = await supabase
    .from("clients")
    .select("full_name, phone, financial_responsible")
    .eq("id", params.clientId)
    .maybeSingle();
  if (!client) return;

  let phone = client.phone;
  let firstName = client.full_name.split(" ")[0];
  let dependentFirstName: string | null = null;

  if (client.financial_responsible && client.financial_responsible.trim()) {
    const { data: respRows } = await supabase
      .from("clients")
      .select("full_name, phone")
      .ilike("full_name", client.financial_responsible.trim())
      .limit(1);
    const resp = respRows?.[0];
    if (resp && normalizePhoneForWhatsApp(resp.phone)) {
      phone = resp.phone;
      firstName = resp.full_name.split(" ")[0];
      dependentFirstName = client.full_name.split(" ")[0];
    }
  }

  const normalized = normalizePhoneForWhatsApp(phone);
  if (!normalized) return;

  const [y, m, d] = params.bookingDate.split("-").map(Number);
  const dateBR = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
  const weekday = new Date(y!, (m ?? 1) - 1, d ?? 1).toLocaleDateString("pt-BR", {
    weekday: "long",
  });
  const wd = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  const s = params.startTime.slice(0, 5);
  const e = params.endTime.slice(0, 5);

  const todayBR = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Recife",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [tD, tM, tY] = todayBR.split("/");
  const isToday = params.bookingDate === `${tY}-${tM}-${tD}`;

  const quadraLabel = (n: number) => courtLongLabel(n);

  const intro = dependentFirstName
    ? `Olá ${firstName}! Stadium Rackets.\n\n*Referente ao seu dependente ${dependentFirstName}.*`
    : `Olá ${firstName}! Stadium Rackets.`;

  const message =
    `${intro}\n\n` +
    `Precisamos avisar que houve uma *mudança de quadra* na ${params.isFixed ? "sua aula fixa" : "sua reserva"}:\n\n` +
    (isToday ? `- *${wd}, ${dateBR} - HOJE*\n` : `- *${wd}, ${dateBR}*\n`) +
    `- *${s} às ${e}*\n` +
    `- De *${quadraLabel(params.fromCourt)}* → *${quadraLabel(params.toCourt)}*\n\n` +
    `O horário permanece o mesmo. Qualquer dúvida, é só nos avisar.`;

  toast.success(`Avisar ${firstName} sobre mudança de quadra?`, {
    id: `wa-move-${params.clientId}-${Date.now()}`,
    description: `${courtShort(params.fromCourt)} → ${courtShort(params.toCourt)} · ${s}–${e}`,
    duration: Infinity, // fica até clicar em Enviar ou fechar no X
    action: {
      label: "Enviar WhatsApp",
      onClick: () => {
        openWhatsApp(buildWhatsAppUrl(normalized, message));
        void logWhatsAppSent(params.clientId, "booking_court_change");
      },
    },
  });
}

/**
 * Oferece um toast para avisar o cliente sobre o CANCELAMENTO de uma locação.
 * Não abre automaticamente — usuário decide clicar.
 */
export async function offerBookingCancelledNotification(params: {
  clientId: string;
  court: number;
  bookingDate: string;
  startTime: string;
  endTime: string;
  isFixed?: boolean;
  reason?: string | null;
}) {
  if (!(await canSendClientWhatsApp())) return;
  const { data: client } = await supabase
    .from("clients")
    .select("full_name, phone, financial_responsible")
    .eq("id", params.clientId)
    .maybeSingle();
  if (!client) return;

  let phone = client.phone;
  let firstName = client.full_name.split(" ")[0];
  let dependentFirstName: string | null = null;

  if (client.financial_responsible && client.financial_responsible.trim()) {
    const { data: respRows } = await supabase
      .from("clients")
      .select("full_name, phone")
      .ilike("full_name", client.financial_responsible.trim())
      .limit(1);
    const resp = respRows?.[0];
    if (resp && normalizePhoneForWhatsApp(resp.phone)) {
      phone = resp.phone;
      firstName = resp.full_name.split(" ")[0];
      dependentFirstName = client.full_name.split(" ")[0];
    }
  }

  const normalized = normalizePhoneForWhatsApp(phone);
  if (!normalized) return;

  const [y, m, d] = params.bookingDate.split("-").map(Number);
  const dateBR = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
  const weekday = new Date(y!, (m ?? 1) - 1, d ?? 1).toLocaleDateString("pt-BR", {
    weekday: "long",
  });
  const wd = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  const s = params.startTime.slice(0, 5);
  const e = params.endTime.slice(0, 5);
  const quadra = courtLongLabel(params.court);

  const todayBR = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Recife",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [tD, tM, tY] = todayBR.split("/");
  const isToday = params.bookingDate === `${tY}-${tM}-${tD}`;

  const intro = dependentFirstName
    ? `Olá ${firstName}! Stadium Rackets.\n\n*Referente ao seu dependente ${dependentFirstName}.*`
    : `Olá ${firstName}! Stadium Rackets.`;

  const label = params.isFixed ? "sua aula fixa" : "sua reserva";
  const reasonLine =
    params.reason && params.reason.trim() ? `\n- Motivo: ${params.reason.trim()}\n` : "";

  const message =
    `${intro}\n\n` +
    `Informamos que *${label}* foi *cancelada*:\n\n` +
    (isToday ? `- *${wd}, ${dateBR} - HOJE*\n` : `- *${wd}, ${dateBR}*\n`) +
    `- *${s} às ${e}*\n` +
    `- *${quadra}*\n` +
    reasonLine +
    `\nQualquer dúvida ou para remarcar, é só nos avisar.`;

  toast.success(`Avisar ${firstName} sobre cancelamento?`, {
    id: `wa-cancel-${params.clientId}-${Date.now()}`,
    description: `${quadra} · ${s}–${e}`,
    duration: Infinity, // fica até clicar em Enviar ou fechar no X
    action: {
      label: "Enviar WhatsApp",
      onClick: () => {
        openWhatsApp(buildWhatsAppUrl(normalized, message));
        void logWhatsAppSent(params.clientId, "booking_cancelled");
      },
    },
  });
}

/**
 * Abre WhatsApp com mensagem para o professor pedindo confirmação das aulas
 * numa data específica. Se a data cair num feriado oficial (nacional/PE/Recife),
 * o motivo é incluído automaticamente.
 */
export async function sendTeacherHolidayConfirmationRequest(params: {
  teacherName: string;
  phone: string | null | undefined;
  date: string; // YYYY-MM-DD
}) {
  const phone = normalizePhoneForWhatsApp(params.phone);
  if (!phone) {
    toast.info("Professor sem telefone cadastrado — edite o cadastro para incluir o WhatsApp.");
    return;
  }
  const [y, m, d] = params.date.split("-").map(Number);
  const dateBR = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
  const weekdayName = new Date(y!, (m ?? 1) - 1, d ?? 1).toLocaleDateString("pt-BR", {
    weekday: "long",
  });
  const wd = weekdayName.charAt(0).toUpperCase() + weekdayName.slice(1);
  const firstName = params.teacherName.split(" ")[0];
  const holiday = (await import("./holidays")).findHoliday(params.date);
  const motivo = holiday ? `\n\n- *MOTIVO: FERIADO — ${holiday.name.toUpperCase()}*` : "";
  const message =
    `Olá Prof. ${firstName}! Stadium Rackets.\n\n` +
    `Poderia confirmar se dará suas aulas no dia abaixo, por favor?${motivo}\n\n` +
    `- *${wd}, ${dateBR}*\n\n` +
    `Se não for dar aulas, avise-nos com antecedência para reorganizarmos a agenda dos alunos. Obrigado!`;
  openWhatsApp(buildWhatsAppUrl(phone, message));
}

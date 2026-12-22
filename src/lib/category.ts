// Helpers para identificar categorias especiais que NÃO devem entrar em
// somas de faturamento/recebidos (ex.: "Saldo Anterior" — apenas importado
// de outro sistema, nunca representa receita real; "Terno de bola" e "Grip"
// — vendas de produtos cujo valor não entra na conta da empresa).

// O sistema reconhece categorias especiais pelo NOME (Mensalista, Aluguel
// quadra...). Quando a recepção renomeia uma delas para algo mais claro, o nome
// novo precisa continuar valendo como a categoria de antes — senão a conta
// corrente, o preço e o débito do aluguel de quadra deixam de funcionar. Este
// mapa liga o nome novo ao nome antigo. Precisa bater com as funções do banco
// (payment_to_account_entry, is_avulso_category_norm, debt_limit_*).
const CATEGORY_ALIASES: Record<string, string> = {
  "conta corrente": "mensalista",
  "aluguel quadra avulsa": "aluguel quadra",
};

const stripAccents = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

export const normalizeCategoryName = (s: string | null | undefined): string => {
  const n = stripAccents(s ?? "");
  return CATEGORY_ALIASES[n] ?? n;
};

// Categoria de venda de produto da Lojinha (dá baixa no estoque). Produtos
// novos ficam ligados pela coluna stock_item_id; Terno de bola e Grip
// continuam reconhecidos pelo nome.
export const isStockCategory = (
  cat: { name?: string | null; stock_item_id?: string | null } | null | undefined,
): boolean => {
  if (!cat) return false;
  if (cat.stock_item_id) return true;
  const n = normalizeCategoryName(cat.name);
  return n === "grip" || n === "terno de bola";
};

// Categoria de "balcão" (cliente que aluga a quadra avulsa, sem plano). No
// Squash ela se chamava "Avulso"; na Stadium é "Aluguel quadra". É a base do
// preço mostrado no mapa, do valor automático no caixa e do preço online.
export const isAvulsoCategoryName = (name: string | null | undefined): boolean => {
  const n = normalizeCategoryName(name);
  return (
    n === "avulso" ||
    n === "aluguel quadra" ||
    n === "aluguel de quadra" ||
    n === "aluguel quadra avulsa"
  );
};

export const isSaldoAnterior = (name: string | null | undefined): boolean =>
  normalizeCategoryName(name) === "saldo anterior";

// "Funcionário", "Funcionária …": joga na casa sem
// pagar quadra — não é cliente pra vender plano, ligar ou contar receita.
export const isEmployeeCategoryName = (name: string | null | undefined): boolean =>
  normalizeCategoryName(name).startsWith("funcionari");

export const isEstorno = (name: string | null | undefined): boolean =>
  normalizeCategoryName(name) === "estorno";

// Categorias que não compõem o faturamento da empresa
const NON_REVENUE_CATEGORIES = new Set(["saldo anterior", "terno de bola", "grip"]);

// Produtos da Lojinha (categorias com stock_item_id) também ficam fora do
// faturamento: a Lojinha tem gestão própria (cliente pega, paga ou fica
// devendo). As telas que somam faturamento chamam registerLojinhaCategories
// com as categorias que carregaram (select "id, name, stock_item_id").
const lojinhaCategoryNames = new Set<string>();
export const registerLojinhaCategories = (
  cats: Array<{ name?: string | null; stock_item_id?: string | null }> | null | undefined,
) => {
  for (const c of cats ?? []) {
    if (c.stock_item_id) lojinhaCategoryNames.add(normalizeCategoryName(c.name));
  }
};

export const isNonRevenueCategory = (name: string | null | undefined): boolean => {
  const n = normalizeCategoryName(name);
  return NON_REVENUE_CATEGORIES.has(n) || lojinhaCategoryNames.has(n);
};

// Desconto efetivo do cliente nas locações. Na Stadium o Mensalista NÃO
// tem desconto padrão: vale só o desconto cadastrado no próprio cliente
// (0 = valor cheio da tabela de preços).
export const effectiveClientDiscount = (
  client:
    { default_discount_percent?: number | null; category_name?: string | null } | null | undefined,
): number => Number(client?.default_discount_percent) || 0;

// Categorias cujo lançamento no Caixa com "Adicionar na / Retirar da conta corrente" gera
// movimento na conta corrente do cliente. Precisa bater com a lista das
// funções payment_to_account_entry / payment_update_account_entry no banco:
// fora dela o pagamento entra no Caixa, mas a conta corrente é ignorada em
// silêncio — foi assim que mensalidades de escolinha pagas continuaram
// aparecendo como inadimplência.
export const ACCOUNT_ENTRY_CATEGORIES = [
  "mensalista",
  "debito avulso",
  "saldo anterior",
  "credito gympass",
  "pendencia avulsa",
  "estorno",
  "energia (luz)",
  "ranking masculino",
  "ranking feminino",
  "ranking dupla",
  "escolinha tenis",
  "escolinha pickleball",
] as const;

const ACCOUNT_ENTRY_CATEGORY_SET = new Set<string>(ACCOUNT_ENTRY_CATEGORIES);

export const isAccountEntryCategory = (name: string | null | undefined): boolean =>
  ACCOUNT_ENTRY_CATEGORY_SET.has(normalizeCategoryName(name));

// Venda de produto da Lojinha (terno de bola, munhequeira, meia, grip...)
// pode ser debitada da conta corrente do cliente — só débito, e só em venda
// nova (pagamento de pendência não é venda: o produto já saiu antes). Precisa
// bater com payment_to_account_entry / payment_update_account_entry no banco.
export const isProductAccountDebit = (
  cat: { name?: string | null; stock_item_id?: string | null } | null | undefined,
  direction: string | null | undefined,
  isPendingPayment: boolean | null | undefined,
): boolean => direction === "debito" && !isPendingPayment && isStockCategory(cat);

// O Crédito/Débito em C/C marcado vai gerar movimento na conta do cliente?
export const allowsAccountEntry = (
  cat: { name?: string | null; stock_item_id?: string | null } | null | undefined,
  direction: string | null | undefined,
  isPendingPayment: boolean | null | undefined,
): boolean =>
  isAccountEntryCategory(cat?.name) || isProductAccountDebit(cat, direction, isPendingPayment);

export const accountEntryIgnoredMessage = (categoryName: string | null | undefined): string =>
  `A categoria "${categoryName ?? ""}" não movimenta a conta corrente — a opção de conta corrente (Adicionar/Retirar) foi desmarcada. ` +
  `Se o objetivo é quitar ou cobrar um débito do cliente, use "Pendência avulsa" (ou a categoria do plano).`;

// Aluno de escolinha (cadastro em "Escolinha Tenis" / "Escolinha Pickleball")
// paga a mensalidade NA categoria da escolinha. Lançar como "Mensalista"
// (categoria da locação fixa de quadra) joga a receita da escolinha na
// locação e o relatório por categoria sai errado — foi o que aconteceu em
// nov/2026. Retorna a mensagem de erro, ou null se está tudo certo.
export const escolinhaAsMensalistaError = (
  selectedCategoryName: string | null | undefined,
  clientCategoryName: string | null | undefined,
): string | null => {
  if (normalizeCategoryName(selectedCategoryName) !== "mensalista") return null;
  const clientCat = normalizeCategoryName(clientCategoryName);
  if (clientCat !== "escolinha tenis" && clientCat !== "escolinha pickleball") return null;
  return `Este cliente é aluno da ${clientCategoryName}. A mensalidade dele deve ser lançada na categoria "${clientCategoryName}", não em "${selectedCategoryName}" (que é locação fixa de quadra).`;
};

/**
 * Regra de visibilidade da lista de contatos em relação ao Modo Ticket e à Busca de Contatos:
 * - Quando há pesquisa ativa (`hasSearchCriteria === true`), a busca NUNCA fica restrita ao Modo Ticket
 *   (`ticketMode` ou `filterType === 'tickets' | 'open'`), permitindo localizar qualquer contato, empresa,
 *   CNPJ ou mensagem da base disponível sem desativar o Modo Ticket.
 * - Quando NÃO há pesquisa ativa, o Modo Ticket mantém sua filtragem normal de tickets abertos, exceto
 *   se o contato atual tiver sido aberto explicitamente a partir de uma pesquisa (`isPinnedFromSearch`).
 */
export function evaluateTicketAndSearchVisibility({
  hasSearchCriteria = false,
  matchesSearch = true,
  ticketMode = false,
  filterType = 'all',
  isOpenTicket = false,
  isSearchResult = false,
  isExactActiveChat = false,
  isPinnedFromSearch = false
} = {}) {
  const isTicketRestrictionActive = Boolean(
    ticketMode || filterType === 'tickets' || filterType === 'open'
  );

  // 1. Durante pesquisa ativa: ignora restrição de ticket aberto e permite resultados de busca global
  if (hasSearchCriteria) {
    if (!matchesSearch) {
      return { visible: false, bypassPillFilters: true };
    }
    return { visible: true, bypassPillFilters: true };
  }

  // 2. Sem pesquisa ativa: chat aberto explicitamente via pesquisa permanece visível enquanto selecionado
  if (isExactActiveChat && isPinnedFromSearch) {
    return { visible: true, bypassPillFilters: true };
  }

  // 3. Sem pesquisa ativa: resultados transitórios de busca global (sem conversa local) são ocultados
  if (isSearchResult && !isExactActiveChat) {
    return { visible: false, bypassPillFilters: false };
  }

  // 4. Sem pesquisa ativa e com Modo Ticket ativo: exibe apenas tickets abertos válidos
  if (isTicketRestrictionActive && !isOpenTicket) {
    return { visible: false, bypassPillFilters: false };
  }

  if (ticketMode && isSearchResult && !isOpenTicket) {
    return { visible: false, bypassPillFilters: false };
  }

  return { visible: true, bypassPillFilters: false };
}

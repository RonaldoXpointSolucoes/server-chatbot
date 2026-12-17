export interface TicketSearchVisibilityInput {
  hasSearchCriteria?: boolean;
  matchesSearch?: boolean;
  ticketMode?: boolean;
  filterType?: string;
  isOpenTicket?: boolean;
  isSearchResult?: boolean;
  isExactActiveChat?: boolean;
  isPinnedFromSearch?: boolean;
}

export interface TicketSearchVisibilityResult {
  visible: boolean;
  bypassPillFilters: boolean;
}

export function evaluateTicketAndSearchVisibility(
  input?: TicketSearchVisibilityInput
): TicketSearchVisibilityResult;

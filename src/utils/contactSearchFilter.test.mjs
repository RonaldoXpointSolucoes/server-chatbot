import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateTicketAndSearchVisibility } from './contactSearchFilter.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

test('With ticketMode active and NO search term, only open tickets are visible', () => {
  const openTicket = evaluateTicketAndSearchVisibility({
    hasSearchCriteria: false,
    ticketMode: true,
    filterType: 'all',
    isOpenTicket: true,
    isSearchResult: false
  });
  assert.equal(openTicket.visible, true);

  const resolvedContact = evaluateTicketAndSearchVisibility({
    hasSearchCriteria: false,
    ticketMode: true,
    filterType: 'all',
    isOpenTicket: false,
    isSearchResult: false
  });
  assert.equal(resolvedContact.visible, false);

  const globalSearchLeftover = evaluateTicketAndSearchVisibility({
    hasSearchCriteria: false,
    ticketMode: true,
    filterType: 'all',
    isOpenTicket: false,
    isSearchResult: true
  });
  assert.equal(globalSearchLeftover.visible, false);
});

test('With ticketMode active AND search term present, ALL matching contacts and global search results are visible', () => {
  // Resolved contact matching search while ticketMode is ON
  const resolvedMatch = evaluateTicketAndSearchVisibility({
    hasSearchCriteria: true,
    matchesSearch: true,
    ticketMode: true,
    filterType: 'tickets',
    isOpenTicket: false,
    isSearchResult: false
  });
  assert.equal(resolvedMatch.visible, true);
  assert.equal(resolvedMatch.bypassPillFilters, true);

  // Global contact directory result (no open ticket) matching search while ticketMode is ON
  const directoryContactMatch = evaluateTicketAndSearchVisibility({
    hasSearchCriteria: true,
    matchesSearch: true,
    ticketMode: true,
    filterType: 'open',
    isOpenTicket: false,
    isSearchResult: true
  });
  assert.equal(directoryContactMatch.visible, true);
  assert.equal(directoryContactMatch.bypassPillFilters, true);

  // Non-matching contact during search is excluded
  const nonMatch = evaluateTicketAndSearchVisibility({
    hasSearchCriteria: true,
    matchesSearch: false,
    ticketMode: true,
    filterType: 'all',
    isOpenTicket: true,
    isSearchResult: false
  });
  assert.equal(nonMatch.visible, false);
});

test('Contact clicked from search stays visible while active even after clearing search input in ticketMode', () => {
  const pinnedActiveFromSearch = evaluateTicketAndSearchVisibility({
    hasSearchCriteria: false,
    ticketMode: true,
    filterType: 'all',
    isOpenTicket: false,
    isSearchResult: true,
    isExactActiveChat: true,
    isPinnedFromSearch: true
  });
  assert.equal(pinnedActiveFromSearch.visible, true);
  assert.equal(pinnedActiveFromSearch.bypassPillFilters, true);
});

test('Conversation header CSS Container Queries never stretch .chat-header-actions to width: 100% or crush contact identity', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'src/index.css'), 'utf8');
  assert.doesNotMatch(
    css,
    /\.chat-header-actions\s*\{[^}]*width:\s*100%/s,
    '.chat-header-actions must never expand to width: 100% inside the single-row flex header'
  );
  assert.match(css, /\.chat-header-phone-pill/, 'Phone pill responsive rule must exist');
  assert.match(css, /\.chat-cq-meta-secondary/, 'Secondary metadata responsive collapse must exist');
});

/**
 * Motor de Memória e Auto-Alimentação de Endereços de Clientes (Contact Address Memory)
 *
 * Responsável por:
 * 1. Consolidar endereço da ficha do contato (colunas raiz + JSONB `addresses[0]`).
 * 2. Extrair automaticamente endereços completos ou parciais a partir do histórico de mensagens
 *    do cliente e de mensagens automáticas do PDV / DataDivas / Gastrofood
 *    (ex: "✨ SEU PEDIDO ESTÁ SENDO PREPARADO!" e "🛵 SEU PEDIDO ESTÁ A CAMINHO!").
 * 3. Retroalimentar (auto-heal) a tabela `contacts` no Supabase para que a IA Luna nunca
 *    peça novamente um endereço que a loja já possui, limitando-se a confirmá-lo.
 */

function cleanMarkdownAndTrim(val = '') {
  return String(val || '')
    .replace(/\*/g, '')
    .replace(/\r/g, '')
    .trim();
}

/**
 * Faz o parse de uma linha de endereço do PDV/DataDivas como:
 * - "Rua Das Magnolias, 193, Ap: casa 09"
 * - "Rua Das Magnólias, 193"
 * - "Av. Paulo Ayres, 250 - Bloco B Ap 42"
 */
export function parsePdvAddressLine(rawLine = '') {
  const line = cleanMarkdownAndTrim(rawLine);
  if (!line) return { street: '', number: '', ap: '', block: '' };

  let street = '';
  let number = '';
  let ap = '';
  let block = '';

  // Extrai "Ap: ..." ou "Apto: ..." se presente
  const apMatch = line.match(/(?:,\s*|\s+-\s+|\s+)\b(?:ap|apto|apartamento|complemento)\s*:\s*(.+)$/i);
  let mainPart = line;
  if (apMatch) {
    ap = apMatch[1].trim();
    mainPart = line.slice(0, apMatch.index).trim();
  }

  // Extrai "Bloco: ..." se presente
  const blockMatch = mainPart.match(/(?:,\s*|\s+-\s+|\s+)\b(?:bloco|bl|torre)\s*:\s*(.+)$/i);
  if (blockMatch) {
    block = blockMatch[1].trim();
    mainPart = mainPart.slice(0, blockMatch.index).trim();
  }

  // Divide "Rua X, 193" ou "Rua X, 193, casa 9"
  const parts = mainPart.split(',').map(p => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    street = parts[0];
    const second = parts[1];
    const numMatch = second.match(/^(\d+[A-Za-z]?|S\/?N)\b(?:\s+(.+))?$/i);
    if (numMatch) {
      number = numMatch[1];
      if (numMatch[2] && !ap) {
        ap = numMatch[2].trim();
      }
    } else {
      number = second;
    }
    if (parts.length >= 3 && !ap) {
      ap = parts.slice(2).join(', ');
    }
  } else {
    // Tenta "Rua das magnólias 193 casa 9" sem vírgula
    const inlineMatch = mainPart.match(/^((?:rua|r\.|av\.?|avenida|alameda|travessa|estrada|praça|praca|rodovia|viela)\s+[^\d,]+?)\s+(\d+[A-Za-z]?)\b(?:\s+(.+))?$/i);
    if (inlineMatch) {
      street = inlineMatch[1].trim();
      number = inlineMatch[2].trim();
      if (inlineMatch[3] && !ap) {
        ap = inlineMatch[3].trim();
      }
    } else {
      street = mainPart;
    }
  }

  return { street, number, ap, block };
}

/**
 * Extrai dados estruturados de endereço a partir de uma lista de mensagens (PDV/DataDivas + Cliente).
 * Aceita mensagens em qualquer ordem (ordena internamente da mais antiga para a mais recente
 * para que atualizações recentes prevaleçam).
 */
export function extractStructuredAddressFromMessages(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const sorted = [...messages].sort((a, b) => {
    const tA = a?.timestamp ? new Date(a.timestamp).getTime() : 0;
    const tB = b?.timestamp ? new Date(b.timestamp).getTime() : 0;
    return tA - tB;
  });

  const extracted = {
    cep: '',
    street: '',
    number: '',
    neighborhood: '',
    city: '',
    state: '',
    ap: '',
    block: '',
    reference: ''
  };

  let lastBotAskedForNumberOrAddress = false;

  for (const msg of sorted) {
    const rawText = String(msg?.text_content || '').trim();
    if (!rawText) continue;

    const isStore =
      msg.sender_type === 'bot' ||
      msg.sender_type === 'human' ||
      msg.sender_type === 'agent' ||
      msg.sender_type === 'automation' ||
      msg.direction === 'outbound';

    // 1. Mensagens automáticas do PDV / DataDivas / Resumo de Entrega
    if (
      rawText.includes('*Endereço:*') ||
      rawText.includes('*End*:') ||
      rawText.includes('*End:*') ||
      rawText.includes('Informações da Entrega') ||
      rawText.includes('Informações do Cliente')
    ) {
      const lines = rawText.split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        const endMatch = line.match(/^\*?(?:Endere[çc]o|End)\*?\s*:\s*\*?(.+)$/i);
        if (endMatch) {
          const parsed = parsePdvAddressLine(endMatch[1]);
          if (parsed.street) extracted.street = parsed.street;
          if (parsed.number) extracted.number = parsed.number;
          if (parsed.ap) extracted.ap = parsed.ap;
          if (parsed.block) extracted.block = parsed.block;
          continue;
        }

        const bairroMatch = line.match(/^\*?Bairro\*?\s*:\s*\*?(.+)$/i);
        if (bairroMatch) {
          extracted.neighborhood = cleanMarkdownAndTrim(bairroMatch[1]);
          continue;
        }

        const cidadeMatch = line.match(/^\*?Cidade\*?\s*:\s*\*?(.+)$/i);
        if (cidadeMatch) {
          const rawCityState = cleanMarkdownAndTrim(cidadeMatch[1]);
          const csMatch = rawCityState.match(/^(.+?)\s*[-/]\s*([A-Za-z]{2})$/);
          if (csMatch) {
            extracted.city = csMatch[1].trim();
            extracted.state = csMatch[2].toUpperCase();
          } else {
            extracted.city = rawCityState;
          }
          continue;
        }

        const compMatch = line.match(/^\*?Complemento\*?\s*:\s*\*?(.+)$/i);
        if (compMatch) {
          const compVal = cleanMarkdownAndTrim(compMatch[1]);
          if (compVal) {
            if (!extracted.ap) extracted.ap = compVal;
            else if (!extracted.reference) extracted.reference = compVal;
          }
          continue;
        }

        const refMatch = line.match(/^\*?Ponto de refer[êe]ncia\*?\s*:\s*\*?(.+)$/i);
        if (refMatch) {
          const refVal = cleanMarkdownAndTrim(refMatch[1]);
          if (refVal) extracted.reference = refVal;
          continue;
        }

        const cepLineMatch = line.match(/^\*?CEP\*?\s*:\s*\*?(\d{5}-?\d{3})/i);
        if (cepLineMatch) {
          extracted.cep = cepLineMatch[1].replace(/\D/g, '');
        }
      }
    }

    // 2. Mensagem da IA Luna confirmando endereço atualizado:
    // Ex: "Endereço atualizado: Rua das Magnólias, 193 casa 9, Parque Assunção, Taboão da Serra."
    if (isStore && /Endere[çc]o atualizado\s*:/i.test(rawText)) {
      const confirmMatch = rawText.match(/Endere[çc]o atualizado\s*:\s*([^\n.;😉😊]+)/i);
      if (confirmMatch) {
        const segs = confirmMatch[1].split(',').map(s => s.trim()).filter(Boolean);
        if (segs.length >= 2) {
          const parsedFirst = parsePdvAddressLine(`${segs[0]}, ${segs[1]}`);
          if (parsedFirst.street) extracted.street = parsedFirst.street;
          if (parsedFirst.number) extracted.number = parsedFirst.number;
          if (parsedFirst.ap) extracted.ap = parsedFirst.ap;
          if (segs[2] && !extracted.neighborhood) extracted.neighborhood = segs[2];
          if (segs[3] && !extracted.city) extracted.city = segs[3];
        }
      }
    }

    // Detecta se a loja/IA acabou de perguntar o número/complemento/endereço ao cliente
    if (isStore) {
      lastBotAskedForNumberOrAddress =
        /(?:qual [ée] o \*?\*?n[úu]mero\*?\*? da sua resid[êe]ncia|qual o endere[çc]o da entrega|informar o \*?\*?CEP\*?\*? e o \*?\*?n[úu]mero\*?\*?)/i.test(
          rawText
        );
      continue;
    }

    // 3. Mensagens enviadas pelo próprio cliente
    // 3a. CEP isolado ou na frase (8 dígitos começando com 0 ou 1..9)
    const cepMatch = rawText.match(/\b(\d{5})-?(\d{3})\b/);
    if (cepMatch) {
      extracted.cep = `${cepMatch[1]}${cepMatch[2]}`;
    }

    // 3b. Endereço completo digitado pelo cliente (ex: "Rua das magnólias 193 casa 9\nDigitar 1939 no interfone")
    const firstLine = rawText.split(/\r?\n/)[0].trim();
    const otherLines = rawText.split(/\r?\n/).slice(1).map(l => l.trim()).filter(Boolean).join(' - ');
    if (/^(?:rua|r\.|av\.?|avenida|alameda|travessa|estrada|praça|praca)\s+/i.test(firstLine)) {
      const parsed = parsePdvAddressLine(firstLine);
      if (parsed.street) extracted.street = parsed.street;
      if (parsed.number) extracted.number = parsed.number;
      if (parsed.ap) extracted.ap = parsed.ap;
      if (otherLines) extracted.reference = otherLines;
    } else if (lastBotAskedForNumberOrAddress) {
      // Cliente respondeu diretamente à pergunta de número/complemento: ex. "193 casa 9\nDigitar 1939 no interfone"
      const numReplyMatch = firstLine.match(/^(?:n[º°o]?\s*)?(\d{1,5}[A-Za-z]?)\b(?:[\s,-]+(.+))?$/i);
      if (numReplyMatch && numReplyMatch[1].length <= 5) {
        extracted.number = numReplyMatch[1];
        if (numReplyMatch[2]) {
          extracted.ap = numReplyMatch[2].trim();
        }
        if (otherLines) {
          extracted.reference = otherLines;
        }
        lastBotAskedForNumberOrAddress = false;
      }
    }

    // 3c. Se o cliente mencionou interfone explicitamente em qualquer mensagem
    const interfoneMatch = rawText.match(/([^\n]*\binterfone[^\n]*)/i);
    if (interfoneMatch && !extracted.reference) {
      extracted.reference = interfoneMatch[1].trim();
    }
  }

  const hasAny =
    Boolean(extracted.street) ||
    Boolean(extracted.number) ||
    Boolean(extracted.cep);

  return hasAny ? extracted : null;
}

/**
 * Mescla o contato do banco com `addresses[0]` e eventuais dados descobertos no histórico,
 * retornando o objeto consolidado e os campos que precisam ser persistidos no banco.
 */
export function mergeContactAddressKnowledge(contactInfo = {}, discovered = null) {
  const firstSavedAddr =
    Array.isArray(contactInfo?.addresses) && contactInfo.addresses.length > 0
      ? contactInfo.addresses[0] || {}
      : {};

  const merged = {
    cep: String(contactInfo?.cep || firstSavedAddr.cep || discovered?.cep || '').replace(/\D/g, ''),
    address_street: String(contactInfo?.address_street || firstSavedAddr.street || firstSavedAddr.address_street || discovered?.street || '').trim(),
    address_number: String(contactInfo?.address_number || firstSavedAddr.number || firstSavedAddr.address_number || discovered?.number || '').trim(),
    address_neighborhood: String(contactInfo?.address_neighborhood || firstSavedAddr.neighborhood || firstSavedAddr.address_neighborhood || discovered?.neighborhood || '').trim(),
    address_city: String(contactInfo?.address_city || firstSavedAddr.city || firstSavedAddr.address_city || discovered?.city || '').trim(),
    address_state: String(contactInfo?.address_state || firstSavedAddr.state || firstSavedAddr.address_state || discovered?.state || '').trim(),
    ap: String(contactInfo?.ap || firstSavedAddr.apartment || firstSavedAddr.ap || discovered?.ap || '').trim(),
    block: String(contactInfo?.block || firstSavedAddr.block || discovered?.block || '').trim(),
    reference: String(contactInfo?.reference || firstSavedAddr.reference || discovered?.reference || '').trim(),
    latitude: String(contactInfo?.latitude || firstSavedAddr.latitude || '').trim(),
    longitude: String(contactInfo?.longitude || firstSavedAddr.longitude || '').trim()
  };

  // Verifica se descobrimos informações novas que estavam faltando nas colunas raiz do contato
  const needsDatabaseSync =
    (Boolean(merged.cep) && merged.cep !== String(contactInfo?.cep || '').replace(/\D/g, '')) ||
    (Boolean(merged.address_street) && merged.address_street !== String(contactInfo?.address_street || '').trim()) ||
    (Boolean(merged.address_number) && merged.address_number !== String(contactInfo?.address_number || '').trim()) ||
    (Boolean(merged.address_neighborhood) && merged.address_neighborhood !== String(contactInfo?.address_neighborhood || '').trim()) ||
    (Boolean(merged.address_city) && merged.address_city !== String(contactInfo?.address_city || '').trim()) ||
    (Boolean(merged.ap) && merged.ap !== String(contactInfo?.ap || '').trim()) ||
    (Boolean(merged.reference) && merged.reference !== String(contactInfo?.reference || '').trim());

  const currentAddresses = Array.isArray(contactInfo?.addresses) ? [...contactInfo.addresses] : [];
  const updatedMainAddr = {
    cep: merged.cep,
    street: merged.address_street,
    number: merged.address_number,
    neighborhood: merged.address_neighborhood,
    city: merged.address_city,
    state: merged.address_state,
    apartment: merged.ap,
    block: merged.block,
    reference: merged.reference,
    latitude: merged.latitude,
    longitude: merged.longitude
  };

  if (currentAddresses.length === 0) {
    currentAddresses.push(updatedMainAddr);
  } else {
    currentAddresses[0] = { ...currentAddresses[0], ...updatedMainAddr };
  }

  return {
    hydratedContact: {
      ...contactInfo,
      ...merged,
      addresses: currentAddresses
    },
    updatePayload: {
      cep: merged.cep,
      address_street: merged.address_street,
      address_number: merged.address_number,
      address_neighborhood: merged.address_neighborhood,
      address_city: merged.address_city,
      address_state: merged.address_state,
      ap: merged.ap,
      block: merged.block,
      reference: merged.reference,
      addresses: currentAddresses
    },
    needsDatabaseSync
  };
}

/**
 * Formata o endereço salvo do cliente para a IA apenas CONFIRMAR na conversa sem pedir novamente.
 */
export function evaluateContactAddressStatus(contactInfo = {}) {
  const { hydratedContact } = mergeContactAddressKnowledge(contactInfo, null);
  const street = hydratedContact.address_street;
  const number = hydratedContact.address_number;
  const neighborhood = hydratedContact.address_neighborhood;
  const city = hydratedContact.address_city;
  const state = hydratedContact.address_state;
  const cep = hydratedContact.cep;
  const ap = hydratedContact.ap;
  const block = hydratedContact.block;
  const reference = hydratedContact.reference;

  // Endereço completo = Temos pelo menos Rua e Número (mesmo que o CEP tenha vindo de pedido DataDivas ou da ficha)
  const hasCompleteAddress = Boolean(street && number);
  // Endereço parcial = Temos Rua ou CEP, mas ainda falta o número do imóvel
  const hasPartialAddress = Boolean(!hasCompleteAddress && (street || cep));

  const parts = [];
  if (street) {
    parts.push(`${street}${number ? `, Nº ${number}` : ''}`);
  }
  const compParts = [];
  if (ap) compParts.push(ap);
  if (block) compParts.push(`Bloco ${block}`);
  if (compParts.length > 0) {
    parts.push(`(${compParts.join(' - ')})`);
  }
  if (neighborhood) {
    parts.push(`- ${neighborhood}`);
  }
  if (city) {
    parts.push(`${city}${state ? `/${state}` : ''}`);
  }
  if (cep) {
    const formattedCep = cep.length === 8 ? `${cep.slice(0, 5)}-${cep.slice(5)}` : cep;
    parts.push(`(CEP: ${formattedCep})`);
  }
  if (reference && reference.toLowerCase() !== ap.toLowerCase()) {
    parts.push(`| Ref/Interfone: ${reference}`);
  }

  return {
    hasCompleteAddress,
    hasPartialAddress,
    formattedSummary: parts.join(' ').replace(/\s+/g, ' ').trim(),
    hydratedContact
  };
}

/**
 * Busca no histórico de todas as conversas do contato na empresa caso falte endereço/número na ficha,
 * alimenta automaticamente a tabela `contacts` e devolve o `contactInfo` enriquecido.
 */
export async function resolveAndHydrateContactAddress({ supabase, tenantId, contactInfo }) {
  if (!contactInfo || !supabase) return contactInfo;

  // 1. Primeiro consolida o que já está no próprio objeto (incluindo JSONB addresses[0])
  const initialEval = evaluateContactAddressStatus(contactInfo);
  if (initialEval.hasCompleteAddress && contactInfo.address_street && contactInfo.address_number) {
    return initialEval.hydratedContact;
  }

  // 2. Se falta rua ou número, inspeciona as mensagens recentes de TODAS as conversas deste contato no tenant
  try {
    const contactIds = [contactInfo.id].filter(Boolean);
    if (contactIds.length === 0) return initialEval.hydratedContact;

    const { data: convs } = await supabase
      .from('conversations')
      .select('id')
      .eq('tenant_id', tenantId)
      .in('contact_id', contactIds)
      .order('updated_at', { ascending: false })
      .limit(5);

    const convIds = (convs || []).map(c => c.id);
    if (convIds.length === 0) return initialEval.hydratedContact;

    const { data: recentMsgs } = await supabase
      .from('messages')
      .select('text_content, sender_type, direction, timestamp')
      .in('conversation_id', convIds)
      .order('timestamp', { ascending: false })
      .limit(50);

    const discovered = extractStructuredAddressFromMessages(recentMsgs || []);
    const { hydratedContact, updatePayload, needsDatabaseSync } = mergeContactAddressKnowledge(contactInfo, discovered);

    if (needsDatabaseSync && contactInfo.id) {
      const { error: syncErr } = await supabase
        .from('contacts')
        .update(updatePayload)
        .eq('id', contactInfo.id);

      if (syncErr) {
        // Fallback seguro sem as colunas extras caso o cache do PostgREST ainda não tenha atualizado
        const { ap, block, reference, ...safeRootPayload } = updatePayload;
        await supabase.from('contacts').update(safeRootPayload).eq('id', contactInfo.id);
      } else {
        console.log(`[ContactAddressMemory] Endereço auto-alimentado na ficha do contato ${contactInfo.id}:`, {
          street: updatePayload.address_street,
          number: updatePayload.address_number,
          ap: updatePayload.ap,
          reference: updatePayload.reference
        });
      }
    }

    return hydratedContact;
  } catch (err) {
    console.warn('[ContactAddressMemory] Aviso ao auto-alimentar endereço do histórico:', err?.message || err);
    return initialEval.hydratedContact;
  }
}

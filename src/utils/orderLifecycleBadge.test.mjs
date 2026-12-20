import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getSaoPauloDateKey,
  formatCourierShortName,
  parsePdvKdsTemplateMessage,
  applyPdvKdsMessageToCustomerProfile,
  mergeIncomingCustomerProfile,
  resolveOrderLifecycleBadge,
  extractWhatsAppLocationData
} from './orderLifecycleBadge.ts';

test('parsePdvKdsTemplateMessage parses all 7 real production DataDivas / GastroFood / KDS templates', () => {
  // 1. Delivery Coupon (⭐*Segue seu pedido*⭐)
  const deliveryCoupon = parsePdvKdsTemplateMessage(`⭐*Segue seu pedido*⭐
*Pedido N°*: 14453
*Nome*: Maria Aparecida
*End*: Rua Das Magnólias, 193
*Bairro*: Parque Pinheiros
*Cidade*: Taboão da Serra
*Complemento*: Casa 09
*Ponto de referencia*: Digitar 1939 no Interfone
2 Plus Mega R$ 78,00
--> Ao Ponto Rosado
1 Coca-Cola 2L R$ 14,00
*Subtotal: R$ 92,00*
*Taxa de entrega: R$ 8,00*
*Total: R$ 100,00*
*Pagamento: Cartão de Crédito*
📌*Estamos preparando seu pedido*
Pedido recebido pelo sistema
-DataDivas`);

  assert.ok(deliveryCoupon);
  assert.equal(deliveryCoupon.kind, 'ORDER_COUPON');
  assert.equal(deliveryCoupon.stage, 'EM_PREPARO');
  assert.equal(deliveryCoupon.modality, 'delivery');
  assert.equal(deliveryCoupon.orderNumber, '14453');
  assert.equal(deliveryCoupon.senhaNumber, null);
  assert.equal(deliveryCoupon.customerName, 'Maria Aparecida');
  assert.match(deliveryCoupon.addressSummary || '', /Rua Das Magnólias, 193/);
  assert.equal(deliveryCoupon.complement, 'Casa 09');
  assert.equal(deliveryCoupon.reference, 'Digitar 1939 no Interfone');
  assert.equal(deliveryCoupon.totalFormatted, 'R$ 100,00');
  assert.equal(deliveryCoupon.payment, 'Cartão de Crédito');

  // 1b. Pickup Coupon (*RETIRADA NO BALCÃO*)
  const pickupCoupon = parsePdvKdsTemplateMessage(`⭐*Segue seu pedido*⭐
*Pedido N°*: 13
*RETIRADA NO BALCÃO*
*Nome*: Luci
1 X-Salada R$ 32,00
*Total: R$ 32,00*
-DataDivas`);
  assert.ok(pickupCoupon);
  assert.equal(pickupCoupon.kind, 'ORDER_COUPON');
  assert.equal(pickupCoupon.modality, 'pickup');
  assert.equal(pickupCoupon.orderNumber, '13');

  // 2. Totem / Counter Coupon with Senha N° (no Pedido N°)
  const totemCoupon = parsePdvKdsTemplateMessage(`⭐ *Segue seu pedido* ⭐
*Senha N°*: 5
*RETIRADA NO BALCAO*
1 Combo Plus R$ 52,00
*Total:* 176,50
*Recebido:* 176,50
*Pagamento: PIX*
-DataDivas`);
  assert.ok(totemCoupon);
  assert.equal(totemCoupon.kind, 'TOTEM_ORDER_COUPON');
  assert.equal(totemCoupon.stage, 'EM_PREPARO');
  assert.equal(totemCoupon.modality, 'totem');
  assert.equal(totemCoupon.senhaNumber, '5');
  assert.equal(totemCoupon.orderNumber, null);
  assert.equal(totemCoupon.totalFormatted, 'R$ 176,50');

  // 3. Local Desktop PDV Preparation Confirmation (✨ SEU PEDIDO ESTÁ SENDO PREPARADO! ✨ without Pedido N°)
  const desktopPrep = parsePdvKdsTemplateMessage(`✨ *SEU PEDIDO ESTÁ SENDO PREPARADO!* ✨

📌 *Informações do Cliente:*
*Nome:* Guilherme
*Endereço:* Rua das Palmeiras, 88
*Bairro:* Jardim América
*Cidade:* Taboão da Serra

🍔 *Itens do Pedido:*
- *2x Plus Mega - R$ 78,00*
  🟢 Ao Ponto Rosado

💰 *Resumo Financeiro:*
*Subtotal:* R$ 78,00
*Taxa de Entrega:* R$ 7,00
🌟 *Total:* R$ 85,00

🛎 Pedido gerado pelo sistema DataDivas.

Por favor, confirme se os itens do pedido e endereço estão corretos?`);
  assert.ok(desktopPrep);
  assert.equal(desktopPrep.kind, 'PDV_PREPARING_CONFIRMATION');
  assert.equal(desktopPrep.stage, 'EM_PREPARO');
  assert.equal(desktopPrep.modality, 'delivery');
  assert.equal(desktopPrep.orderNumber, null);
  assert.equal(desktopPrep.customerName, 'Guilherme');
  assert.match(desktopPrep.addressSummary || '', /Rua das Palmeiras, 88/);
  assert.equal(desktopPrep.totalFormatted, 'R$ 85,00');

  // 4. Expedition Out-for-Delivery (🛵 SEU PEDIDO ESTÁ A CAMINHO! 🛵 with colon INSIDE asterisks *Pedido N°:* & *Nome:*)
  const outForDelivery = parsePdvKdsTemplateMessage(`🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵

*Pedido N°:* 14453
*End*: Rua Das Magnólias, 193
*Bairro*: Parque Pinheiros
*Cidade*: Taboão da Serra
*Complemento*: Casa 09
*Ponto de referencia*: Digitar 1939 no Interfone

*Informações do Entregador*
*Nome:* Leonardo De Jesus Rocha

*Seu pedido chegará em* 25 minutos`);
  assert.ok(outForDelivery);
  assert.equal(outForDelivery.kind, 'OUT_FOR_DELIVERY');
  assert.equal(outForDelivery.stage, 'SAIU_PARA_ENTREGA');
  assert.equal(outForDelivery.orderNumber, '14453');
  assert.equal(outForDelivery.courierName, 'Leonardo De Jesus Rocha');
  assert.equal(outForDelivery.courierShortName, 'Leonardo');
  assert.equal(outForDelivery.etaMinutes, 25);

  // 4b. Out-for-Delivery without ETA (e.g. tenant without distance matrix)
  const outNoEta = parsePdvKdsTemplateMessage(`🛵 SEU PEDIDO ESTÁ A CAMINHO! 🛵
*Pedido N°:* 15
*End*: Av. Brasil, 500
*Informações do Entregador*
Nome: Marcella Burguer`);
  assert.ok(outNoEta);
  assert.equal(outNoEta.orderNumber, '15');
  assert.equal(outNoEta.courierName, 'Marcella Burguer');
  assert.equal(outNoEta.courierShortName, 'Marcella');
  assert.equal(outNoEta.etaMinutes, null);

  // 5. Order Completed + Google Review (🎉 SEU PEDIDO FOI CONCLUÍDO 🎉)
  const completed = parsePdvKdsTemplateMessage(`🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉

🖊️ *Avalie sua experiência*
Nos avalie pelo link: https://g.page/r/CZ_55N8YBcItEBM/review
🌟 Obrigado pela preferência e volte sempre!`);
  assert.ok(completed);
  assert.equal(completed.kind, 'ORDER_COMPLETED');
  assert.equal(completed.stage, 'CONCLUIDO');
  assert.equal(completed.reviewUrl, 'https://g.page/r/CZ_55N8YBcItEBM/review');

  // 6. KDS Kitchen-Ready Broadcast to Couriers (Pedido 20 aguardando retirada!)
  const kdsPing = parsePdvKdsTemplateMessage('Pedido 20 aguardando retirada!');
  assert.ok(kdsPing);
  assert.equal(kdsPing.kind, 'KDS_COURIER_PICKUP_ALERT');
  assert.equal(kdsPing.isCourierBroadcast, true);
  assert.equal(kdsPing.kdsSeq, 20);

  // 7. Totem / Counter Order Ready for Customer Pickup (Atenção, 🥳🥳🥳 ... Seu pedido está pronto e aguardando retirada!)
  const readyPickup = parsePdvKdsTemplateMessage(`Atenção, 🥳🥳🥳
Olá! Seu pedido está pronto e aguardando retirada!
Nos avalie pelo link: https://g.page/r/CZ_55N8YBcItEBM/review`);
  assert.ok(readyPickup);
  assert.equal(readyPickup.kind, 'ORDER_READY_PICKUP');
  assert.equal(readyPickup.stage, 'PRONTO_RETIRADA');

  const readyShort = parsePdvKdsTemplateMessage('O seu pedido está pronto para retirada no balcão!');
  assert.ok(readyShort);
  assert.equal(readyShort.kind, 'ORDER_READY_PICKUP');
  assert.equal(readyShort.stage, 'PRONTO_RETIRADA');
});

test('resolveOrderLifecycleBadge resolves preparing, SLA > 45m warning, ready_pickup (Senha & Pedido), out_for_delivery, and completed states from messages & customer_profile', () => {
  const now = new Date('2026-12-20T22:30:00.000Z'); // 19:30 America/Sao_Paulo (date_key 2026-12-20)
  assert.equal(getSaoPauloDateKey(now), '2026-12-20');

  // 1. Preparing within SLA (15 min elapsed)
  const prepContact = {
    id: 'c1_inst1',
    name: 'Maria Aparecida',
    messages: [
      {
        id: 'm1',
        sender: 'automation',
        timestamp: new Date('2026-12-20T22:15:00.000Z'),
        text: `⭐*Segue seu pedido*⭐\n*Pedido N°:* 14453\n*End*: Rua Das Magnólias, 193\n*Total: R$ 86,00*`
      }
    ]
  };
  const prepBadge = resolveOrderLifecycleBadge(prepContact, { now });
  assert.ok(prepBadge);
  assert.equal(prepBadge.state, 'preparing');
  assert.equal(prepBadge.isSlaWarning, false);
  assert.match(prepBadge.compactLabel, /🍳 Preparo #14453/);
  assert.equal(prepBadge.details.elapsedMinutes, 15);

  // 2. Preparing exceeding SLA (> 45 min -> 52 min)
  const slaContact = {
    id: 'c2_inst1',
    name: 'Guilherme',
    messages: [
      {
        id: 'm2',
        sender: 'automation',
        timestamp: new Date('2026-12-20T21:38:00.000Z'),
        text: `✨ *SEU PEDIDO ESTÁ SENDO PREPARADO!* ✨\n*Nome:* Guilherme\n*Endereço:* Rua X, 10`
      }
    ]
  };
  const slaBadge = resolveOrderLifecycleBadge(slaContact, { now });
  assert.ok(slaBadge);
  assert.equal(slaBadge.state, 'preparing');
  assert.equal(slaBadge.isSlaWarning, true);
  assert.equal(slaBadge.tone, 'sla_warning');
  assert.equal(slaBadge.details.elapsedMinutes, 52);

  // 3. Totem Senha N°: 5 -> Ready for Pickup (Atenção, 🥳...)
  const totemReadyContact = {
    id: 'c3_inst1',
    name: 'Hellen Cris',
    messages: [
      {
        id: 'm3a',
        sender: 'automation',
        timestamp: new Date('2026-12-20T22:05:00.000Z'),
        text: `⭐ *Segue seu pedido* ⭐\n*Senha N°*: 5\n*RETIRADA NO BALCAO*\n*Total:* 62,00`
      },
      {
        id: 'm3b',
        sender: 'automation',
        timestamp: new Date('2026-12-20T22:22:00.000Z'),
        text: `Atenção, 🥳🥳🥳\nSeu pedido está pronto e aguardando retirada!`
      }
    ]
  };
  const totemBadge = resolveOrderLifecycleBadge(totemReadyContact, { now });
  assert.ok(totemBadge);
  assert.equal(totemBadge.state, 'ready_pickup');
  assert.equal(totemBadge.compactLabel, '📦 Pronto Senha #5');
  assert.equal(totemBadge.details.modality, 'totem');
  assert.equal(totemBadge.details.senhaNumber, '5');

  // 4. Out for Delivery inheriting items/total from coupon and showing courier short name & ETA
  const outContact = {
    id: 'c4_inst1',
    name: 'Maria Aparecida',
    messages: [
      {
        id: 'm4a',
        sender: 'automation',
        timestamp: new Date('2026-12-20T21:55:00.000Z'),
        text: `⭐*Segue seu pedido*⭐\n*Pedido N°*: 14453\n*End*: Rua Das Magnólias, 193\n2 Plus Mega R$ 78,00\n*Total: R$ 86,00*`
      },
      {
        id: 'm4b',
        sender: 'automation',
        timestamp: new Date('2026-12-20T22:20:00.000Z'),
        text: `🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\n*Pedido N°:* 14453\n*End*: Rua Das Magnólias, 193\n*Complemento*: Casa 09\n*Ponto de referencia*: Digitar 1939 no Interfone\n\n*Informações do Entregador*\n*Nome:* Leonardo De Jesus Rocha\n\n*Seu pedido chegará em* 25 minutos`
      }
    ]
  };
  const outBadge = resolveOrderLifecycleBadge(outContact, { now });
  assert.ok(outBadge);
  assert.equal(outBadge.state, 'out_for_delivery');
  assert.match(outBadge.compactLabel, /🛵 Em Rota #14453 • Leonardo/);
  assert.equal(outBadge.details.courierName, 'Leonardo De Jesus Rocha');
  assert.equal(outBadge.details.courierShortName, 'Leonardo');
  assert.equal(outBadge.details.etaMinutes, 25);
  assert.equal(outBadge.details.reference, 'Digitar 1939 no Interfone');

  // 5. Completed within 90 min (20 min ago) -> visible, inheriting #14453
  const completedContact = {
    ...outContact,
    messages: [
      ...outContact.messages,
      {
        id: 'm4c',
        sender: 'automation',
        timestamp: new Date('2026-12-20T22:25:00.000Z'),
        text: `🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉\nNos avalie pelo link: https://g.page/r/CZ_55N8YBcItEBM/review`
      }
    ]
  };
  const completedBadge = resolveOrderLifecycleBadge(completedContact, { now });
  assert.ok(completedBadge);
  assert.equal(completedBadge.state, 'completed');
  assert.equal(completedBadge.compactLabel, '✅ Entregue #14453');
  assert.equal(completedBadge.isPostDeliveryIssue, false);

  // 5b. Completed > 90 min ago without post-delivery issue -> returns null (clean resolved chat)
  const afterTwoHours = new Date('2026-12-21T00:10:00.000Z'); // still 21:10 on 2026-12-20 in America/Sao_Paulo (105 min after 22:25Z)
  assert.equal(getSaoPauloDateKey(afterTwoHours), '2026-12-20');
  assert.equal(resolveOrderLifecycleBadge(completedContact, { now: afterTwoHours }), null);

  // 5c. Completed with has_post_delivery_issue: true -> shows rose ⚠️ Pós-Entrega badge
  const issueContact = {
    id: 'c5_inst1',
    name: 'Cliente Reclamação',
    customer_profile: {
      active_order: {
        order_number: '14453',
        modality: 'delivery',
        stage: 'CONCLUIDO',
        date_key: '2026-12-20',
        completed_at: '2026-12-20T22:00:00.000Z',
        has_post_delivery_issue: true,
        updated_at: '2026-12-20T22:28:00.000Z'
      }
    },
    messages: []
  };
  const issueBadge = resolveOrderLifecycleBadge(issueContact, { now: afterTwoHours });
  assert.ok(issueBadge);
  assert.equal(issueBadge.state, 'completed');
  assert.equal(issueBadge.isPostDeliveryIssue, true);
  assert.equal(issueBadge.tone, 'rose');
  assert.match(issueBadge.compactLabel, /⚠️ Pós-Entrega #14453/);
});

test('resolveOrderLifecycleBadge handles Courier on Shift, Delivery Bridge Alert (AWAITING_CUSTOMER & RELAYED 15m), and Previous-Day expiration', () => {
  const now = new Date('2026-12-20T22:30:00.000Z'); // 2026-12-20 in America/Sao_Paulo

  // 1. Courier on shift via customer_profile.courier_profile with active deliveries
  const leoCourier = {
    id: 'leo_inst1',
    name: 'Leo Boy Burguer',
    customer_profile: {
      courier_profile: {
        is_courier: true,
        active_shift_date: '2026-12-20',
        last_kds_ping_at: '2026-12-20T22:10:00.000Z',
        last_kds_seq: 20,
        datadivas_aliases: ['Leonardo De Jesus Rocha'],
        active_deliveries_count: 2
      }
    },
    messages: []
  };
  const courierBadge = resolveOrderLifecycleBadge(leoCourier, { now });
  assert.ok(courierBadge);
  assert.equal(courierBadge.state, 'courier');
  assert.equal(courierBadge.tone, 'orange');
  assert.equal(courierBadge.compactLabel, '🛵 Entregador • 2 em rota');
  assert.match(courierBadge.expandedLabel, /🛵 Entregador/);

  // 1b. Courier on shift via client-side KDS fallback message ("Pedido 20 aguardando retirada!") even before customer_profile syncs
  const marcelaFallbackCourier = {
    id: 'marcela_inst1',
    name: 'Marcela BurguerPlus',
    last_message_preview: 'Pedido 20 aguardando retirada!',
    last_message_at: '2026-12-20T22:15:00.000Z',
    messages: []
  };
  const fallbackCourierBadge = resolveOrderLifecycleBadge(marcelaFallbackCourier, { now });
  assert.ok(fallbackCourierBadge);
  assert.equal(fallbackCourierBadge.state, 'courier');
  assert.equal(fallbackCourierBadge.compactLabel, '🛵 Entregador');
  assert.equal(fallbackCourierBadge.expandedLabel, '🛵 Entregador em Turno');

  // 2. Customer with Active Delivery Bridge (AWAITING_CUSTOMER)
  const customerBridgeAwaiting = {
    id: 'maria_inst1',
    name: 'Maria Aparecida',
    customer_profile: {
      active_order: {
        order_number: '14453',
        modality: 'delivery',
        stage: 'SAIU_PARA_ENTREGA',
        date_key: '2026-12-20',
        courier_name: 'Leonardo De Jesus Rocha',
        courier_short_name: 'Leonardo',
        address_summary: 'Rua Das Magnólias, 193 - Parque Pinheiros',
        updated_at: '2026-12-20T22:15:00.000Z'
      },
      active_delivery_bridge: {
        bridge_id: 'br-1',
        status: 'AWAITING_CUSTOMER',
        role: 'customer',
        order_number: '14453',
        courier_name: 'Leonardo De Jesus Rocha',
        customer_name: 'Maria Aparecida',
        reason: 'Interfone não atende',
        created_at: '2026-12-20T22:25:00.000Z',
        expires_at: '2026-12-20T22:55:00.000Z'
      }
    },
    messages: []
  };
  const bridgeAwaitingBadge = resolveOrderLifecycleBadge(customerBridgeAwaiting, { now });
  assert.ok(bridgeAwaitingBadge);
  assert.equal(bridgeAwaitingBadge.state, 'bridge_alert');
  assert.equal(bridgeAwaitingBadge.isPulsing, true);
  assert.equal(bridgeAwaitingBadge.compactLabel, '🚨 Motoboy aguardando retorno');
  assert.equal(bridgeAwaitingBadge.details.bridgeStatus, 'AWAITING_CUSTOMER');

  // 2b. Customer with RELAYED bridge within 15m -> cyan "📍 Retorno enviado ao motoboy"
  const customerBridgeRelayed = {
    ...customerBridgeAwaiting,
    customer_profile: {
      ...customerBridgeAwaiting.customer_profile,
      active_delivery_bridge: {
        ...customerBridgeAwaiting.customer_profile.active_delivery_bridge,
        status: 'RELAYED',
        relayed_at: '2026-12-20T22:26:00.000Z'
      }
    }
  };
  const bridgeRelayedBadge = resolveOrderLifecycleBadge(customerBridgeRelayed, { now });
  assert.ok(bridgeRelayedBadge);
  assert.equal(bridgeRelayedBadge.state, 'bridge_alert');
  assert.equal(bridgeRelayedBadge.tone, 'cyan');
  assert.equal(bridgeRelayedBadge.compactLabel, '📍 Retorno enviado ao motoboy');

  // 2c. RELAYED bridge older than 15m -> falls back cleanly to underlying out_for_delivery badge
  const customerBridgeRelayedExpired = {
    ...customerBridgeAwaiting,
    customer_profile: {
      ...customerBridgeAwaiting.customer_profile,
      active_delivery_bridge: {
        ...customerBridgeAwaiting.customer_profile.active_delivery_bridge,
        status: 'RELAYED',
        relayed_at: '2026-12-20T22:10:00.000Z' // 20 min ago (> 15m)
      }
    }
  };
  const fallbackToRouteBadge = resolveOrderLifecycleBadge(customerBridgeRelayedExpired, { now });
  assert.ok(fallbackToRouteBadge);
  assert.equal(fallbackToRouteBadge.state, 'out_for_delivery');

  // 3. Courier with active delivery bridge shows 🚨 Ponte Ativa c/ Cliente
  const courierWithBridge = {
    ...leoCourier,
    customer_profile: {
      ...leoCourier.customer_profile,
      active_delivery_bridge: {
        bridge_id: 'br-1',
        status: 'AWAITING_CUSTOMER',
        role: 'courier',
        order_number: '14453',
        customer_name: 'Maria Aparecida',
        created_at: '2026-12-20T22:25:00.000Z',
        expires_at: '2026-12-20T22:55:00.000Z'
      }
    }
  };
  const courierBridgeBadge = resolveOrderLifecycleBadge(courierWithBridge, { now });
  assert.ok(courierBridgeBadge);
  assert.equal(courierBridgeBadge.state, 'courier');
  assert.equal(courierBridgeBadge.isPulsing, true);
  assert.match(courierBridgeBadge.expandedLabel, /🚨 Ponte Ativa c\/ Cliente/);

  // 4. Stale / Previous-Day Guard -> orders & KDS pings from previous day return null!
  const previousDayOrderContact = {
    id: 'old_inst1',
    name: 'Cliente Ontem',
    customer_profile: {
      active_order: {
        order_number: '14399',
        modality: 'delivery',
        stage: 'SAIU_PARA_ENTREGA',
        date_key: '2026-12-19',
        dispatched_at: '2026-12-19T23:10:00.000Z',
        updated_at: '2026-12-19T23:10:00.000Z'
      }
    },
    messages: [
      {
        id: 'old-m1',
        sender: 'automation',
        timestamp: new Date('2026-12-19T23:10:00.000Z'),
        text: '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\n*Pedido N°:* 14399\n*Informações do Entregador*\n*Nome:* Leonardo'
      }
    ]
  };
  assert.equal(resolveOrderLifecycleBadge(previousDayOrderContact, { now }), null);

  const previousDayCourier = {
    id: 'old_courier_inst1',
    name: 'Motoboy Folga',
    customer_profile: {
      courier_profile: {
        is_courier: true,
        active_shift_date: '2026-12-19',
        last_kds_ping_at: '2026-12-19T23:00:00.000Z',
        active_deliveries_count: 0
      }
    },
    messages: []
  };
  assert.equal(resolveOrderLifecycleBadge(previousDayCourier, { now }), null);
});

test('applyPdvKdsMessageToCustomerProfile updates active_order and courier_profile reactively on realtime messages', () => {
  const ts1 = '2026-12-20T22:00:00.000Z';
  const p1 = applyPdvKdsMessageToCustomerProfile(
    null,
    '⭐*Segue seu pedido*⭐\n*Pedido N°*: 14453\n*End*: Rua Das Magnólias, 193\n*Total: R$ 86,00*',
    ts1
  );
  assert.ok(p1);
  assert.equal(p1.active_order.order_number, '14453');
  assert.equal(p1.active_order.stage, 'EM_PREPARO');
  assert.equal(p1.active_order.date_key, '2026-12-20');

  const ts2 = '2026-12-20T22:18:00.000Z';
  const p2 = applyPdvKdsMessageToCustomerProfile(
    p1,
    '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\n*Pedido N°:* 14453\n*Informações do Entregador*\n*Nome:* Leonardo De Jesus Rocha\n*Seu pedido chegará em* 20 minutos',
    ts2
  );
  assert.ok(p2);
  assert.equal(p2.active_order.stage, 'SAIU_PARA_ENTREGA');
  assert.equal(p2.active_order.prep_started_at, ts1); // preserves prep_started_at!
  assert.equal(p2.active_order.total_formatted, 'R$ 86,00'); // preserves coupon total!
  assert.equal(p2.active_order.courier_short_name, 'Leonardo');
  assert.equal(p2.active_order.eta_minutes, 20);

  const courierProf = applyPdvKdsMessageToCustomerProfile(
    null,
    'Pedido 20 aguardando retirada!',
    ts2
  );
  assert.ok(courierProf);
  assert.equal(courierProf.courier_profile.is_courier, true);
  assert.equal(courierProf.courier_profile.last_kds_seq, 20);
  assert.equal(courierProf.courier_profile.active_shift_date, '2026-12-20');
});

test('extractWhatsAppLocationData extracts coordinates from locationMessage, liveLocationMessage, ephemeral wrappers, msg.payload, and text fallbacks', () => {
  // 1. Standard Baileys locationMessage in raw_payload (when msg.text is just "📍 Localização")
  const loc1 = extractWhatsAppLocationData({
    mediaType: 'location',
    text: '📍 Localização',
    raw_payload: {
      message: {
        locationMessage: {
          degreesLatitude: -23.600974,
          degreesLongitude: -46.765252,
          name: 'Condomínio Magnólias',
          address: 'Rua Das Magnólias, 193 - Taboão da Serra'
        }
      }
    }
  });
  assert.ok(loc1);
  assert.equal(loc1.hasCoordinates, true);
  assert.equal(loc1.latitude, -23.600974);
  assert.equal(loc1.longitude, -46.765252);
  assert.equal(loc1.name, 'Condomínio Magnólias');
  assert.equal(loc1.address, 'Rua Das Magnólias, 193 - Taboão da Serra');
  assert.equal(loc1.mapsUrl, 'https://www.google.com/maps?q=-23.600974,-46.765252');
  assert.equal(loc1.hasNativeLocationPayload, true);

  // 2. Historical liveLocationMessage stored in msg.payload (as mapped by chatStore) inside ephemeralMessage wrapper
  const liveLoc = extractWhatsAppLocationData({
    mediaType: 'text',
    text: '📎 Mensagem não suportada',
    payload: {
      message: {
        ephemeralMessage: {
          message: {
            liveLocationMessage: {
              degreesLatitude: -23.446479,
              degreesLongitude: -46.451393,
              caption: 'Tô no portão cinza!'
            }
          }
        }
      }
    }
  });
  assert.ok(liveLoc);
  assert.equal(liveLoc.hasCoordinates, true);
  assert.equal(liveLoc.isLiveLocation, true);
  assert.equal(liveLoc.hasNativeLocationPayload, true);
  assert.equal(liveLoc.caption, 'Tô no portão cinza!');
  assert.equal(liveLoc.mapsUrl, 'https://www.google.com/maps?q=-23.446479,-46.451393');

  // 3. Fallback coordinate pair in msg.text without raw_payload (must NOT get polluted by house numbers or CEP!)
  const textFallback = extractWhatsAppLocationData({
    mediaType: 'location',
    text: '📍 Localização (-23.600974, -46.765252) - Rua Das Magnólias, 193, CEP 06754-000'
  });
  assert.ok(textFallback);
  assert.equal(textFallback.hasCoordinates, true);
  assert.equal(textFallback.latitude, -23.600974);
  assert.equal(textFallback.longitude, -46.765252);
  assert.equal(textFallback.mapsUrl, 'https://www.google.com/maps?q=-23.600974,-46.765252');

  // 4. Fallback Google Maps URL inside msg.text
  const urlFallback = extractWhatsAppLocationData({
    mediaType: 'location',
    text: 'Minha localização: https://www.google.com/maps?q=-23.55052,-46.633308'
  });
  assert.ok(urlFallback);
  assert.equal(urlFallback.hasCoordinates, true);
  assert.equal(urlFallback.mapsUrl, 'https://www.google.com/maps?q=-23.55052,-46.633308');

  // 5. Empty "📍 Localização" with no coordinates anywhere -> never produces an empty query= URL!
  const emptyLoc = extractWhatsAppLocationData({
    mediaType: 'location',
    text: '📍 Localização'
  });
  assert.ok(emptyLoc);
  assert.equal(emptyLoc.hasCoordinates, false);
  assert.equal(emptyLoc.mapsUrl, null);
  assert.equal(formatCourierShortName('Leonardo De Jesus Rocha'), 'Leonardo');
});

test('multi-order same-day progression and mergeIncomingCustomerProfile preserve newest live state without regressing', () => {
  const now = new Date('2026-12-20T23:10:00.000Z'); // 20:10 America/Sao_Paulo

  // Lunch order #14410 completed at 12:50 BRT (15:50Z), then new dinner order #14480 placed at 20:02 BRT (23:02Z)
  const repeatCustomer = {
    id: 'repeat_inst1',
    name: 'Cliente Fiel',
    messages: [
      {
        id: 'l1',
        sender: 'automation',
        timestamp: new Date('2026-12-20T15:00:00.000Z'),
        text: '⭐*Segue seu pedido*⭐\n*Pedido N°*: 14410\n*End*: Rua A, 10'
      },
      {
        id: 'l2',
        sender: 'automation',
        timestamp: new Date('2026-12-20T15:30:00.000Z'),
        text: '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\n*Pedido N°:* 14410\n*Informações do Entregador*\n*Nome:* Marcella Burguer'
      },
      {
        id: 'l3',
        sender: 'automation',
        timestamp: new Date('2026-12-20T15:50:00.000Z'),
        text: '🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉'
      },
      {
        id: 'd1',
        sender: 'automation',
        timestamp: new Date('2026-12-20T23:02:00.000Z'),
        text: '⭐*Segue seu pedido*⭐\n*Pedido N°*: 14480\n*End*: Rua A, 10\n*Total: R$ 94,00*'
      }
    ]
  };

  const dinnerBadge = resolveOrderLifecycleBadge(repeatCustomer, { now });
  assert.ok(dinnerBadge);
  assert.equal(dinnerBadge.state, 'preparing');
  assert.equal(dinnerBadge.details.orderNumber, '14480');
  assert.equal(dinnerBadge.details.courierName, null); // must not leak lunch courier!
  assert.equal(dinnerBadge.details.elapsedMinutes, 8);

  // mergeIncomingCustomerProfile preserves newer local realtime active_order if slightly older DB snapshot arrives
  const localNewer = {
    active_order: {
      order_number: '14480',
      stage: 'SAIU_PARA_ENTREGA',
      date_key: '2026-12-20',
      courier_name: 'Leonardo De Jesus Rocha',
      updated_at: '2026-12-20T23:08:00.000Z'
    }
  };
  const dbOlder = {
    loyalty_tier: 'vip',
    active_order: {
      order_number: '14480',
      stage: 'EM_PREPARO',
      date_key: '2026-12-20',
      courier_phone: '5511987690289',
      updated_at: '2026-12-20T23:02:00.000Z'
    }
  };
  const merged = mergeIncomingCustomerProfile(localNewer, dbOlder);
  assert.ok(merged);
  assert.equal(merged.loyalty_tier, 'vip');
  assert.equal(merged.active_order.stage, 'SAIU_PARA_ENTREGA');
  assert.equal(merged.active_order.courier_phone, '5511987690289');
});


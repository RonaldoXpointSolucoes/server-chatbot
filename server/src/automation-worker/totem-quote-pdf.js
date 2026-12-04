import PDFDocument from 'pdfkit';
import { formatBrlFromCents } from './totem-pro-integration.js';

function cleanStr(val = '') {
    return String(val || '').replace(/\s+/g, ' ').trim();
}

function formatCnpjCpf(raw = '') {
    const d = String(raw || '').replace(/\D/g, '');
    if (d.length === 14) {
        return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
    }
    if (d.length === 11) {
        return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
    }
    return cleanStr(raw);
}

function formatCep(raw = '') {
    const d = String(raw || '').replace(/\D/g, '');
    return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : cleanStr(raw);
}

/**
 * Gera um PDF executivo oficial de orçamento Totem Pro usando `pdfkit`,
 * aceitando exclusivamente dados e valores já validados ao vivo na API.
 */
export async function generateTotemQuotePdfBuffer({
    quoteNumber = '',
    title = 'Orçamento Oficial Totem Pro',
    companyName = 'X-Point Soluções — Totem Pro',
    companyCnpj = '',
    siteUrl = 'https://totem.xpointsolucoes.com.br',
    shareUrl = '',
    shareCode = '',
    customer = null,
    deliveryAddress = null,
    items = [],
    selectedShipping = null,
    shippingQuotes = [],
    pricing = {},
    appliedCoupon = null,
    notes = '',
    validDays = 5
} = {}) {
    const now = new Date();
    const refNumber = cleanStr(quoteNumber) || `ORC-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const issuedDateStr = now.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

    const doc = new PDFDocument({ size: 'A4', margin: 42, bufferPages: true });
    const chunks = [];
    const bufferPromise = new Promise((resolve, reject) => {
        doc.on('data', (chunk) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    const pageWidth = doc.page.width;
    const contentWidth = pageWidth - 84;

    // 1. Cabeçalho Corporativo
    doc.save();
    doc.rect(0, 0, pageWidth, 86).fill('#0f172a');
    doc.fillColor('#38bdf8').font('Helvetica-Bold').fontSize(10).text('X-POINT SOLUÇÕES • TOTEM PRO', 42, 22);
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(18).text(cleanStr(title) || 'Orçamento Comercial Validado', 42, 38, { width: 340 });
    doc.fillColor('#cbd5e1').font('Helvetica').fontSize(9).text(cleanStr(siteUrl) + (companyCnpj ? ` • CNPJ: ${formatCnpjCpf(companyCnpj)}` : ''), 42, 62);

    doc.fillColor('#94a3b8').font('Helvetica-Bold').fontSize(8).text('REFERÊNCIA', 410, 22, { width: 140, align: 'right' });
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(12).text(refNumber, 410, 34, { width: 140, align: 'right' });
    doc.fillColor('#cbd5e1').font('Helvetica').fontSize(8.5).text(`Emissão: ${issuedDateStr} • Validade: ${validDays} dias úteis`, 370, 54, { width: 180, align: 'right' });
    doc.restore();

    let y = 104;

    // 2. Bloco Cliente / Destinatário (quando houver dados)
    const hasCustomer = Boolean(customer?.name || customer?.document || customer?.whatsapp || customer?.email || deliveryAddress?.cep || deliveryAddress?.city);
    if (hasCustomer) {
        const boxStartY = y;
        doc.save();
        doc.roundedRect(42, boxStartY, contentWidth, 68, 6).fillAndStroke('#f8fafc', '#cbd5e1');
        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('DADOS DO CLIENTE E ENTREGA', 54, boxStartY + 10);

        const line1Parts = [
            customer?.name ? `Cliente/Empresa: ${cleanStr(customer.name)}` : '',
            customer?.document ? `CPF/CNPJ: ${formatCnpjCpf(customer.document)}` : ''
        ].filter(Boolean);
        const line2Parts = [
            customer?.whatsapp ? `WhatsApp: ${cleanStr(customer.whatsapp)}` : '',
            customer?.email && !String(customer.email).endsWith('@cliente.totempro.com.br') ? `E-mail: ${cleanStr(customer.email)}` : ''
        ].filter(Boolean);
        const addrStr = [
            deliveryAddress?.street ? `${cleanStr(deliveryAddress.street)}${deliveryAddress.number ? `, ${cleanStr(deliveryAddress.number)}` : ''}` : '',
            deliveryAddress?.neighborhood ? cleanStr(deliveryAddress.neighborhood) : '',
            deliveryAddress?.city ? `${cleanStr(deliveryAddress.city)}/${cleanStr(deliveryAddress.state || '')}` : '',
            deliveryAddress?.cep ? `CEP ${formatCep(deliveryAddress.cep)}` : ''
        ].filter(Boolean).join(' • ');

        doc.fillColor('#334155').font('Helvetica').fontSize(9);
        doc.text(line1Parts.join('   |   ') || 'Cadastro em preenchimento', 54, boxStartY + 25, { width: contentWidth - 24 });
        if (line2Parts.length > 0) {
            doc.text(line2Parts.join('   |   '), 54, boxStartY + 38, { width: contentWidth - 24 });
        }
        if (addrStr) {
            doc.text(`Entrega: ${addrStr}`, 54, boxStartY + 51, { width: contentWidth - 24 });
        }
        doc.restore();
        y += 80;
    }

    // 3. Itens do Orçamento
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10.5).text('ESPECIFICAÇÃO DOS EQUIPAMENTOS E ESTRUTURAS CNC', 42, y);
    y += 18;

    const normalizedItems = Array.isArray(items) && items.length > 0 ? items : [];
    for (let i = 0; i < normalizedItems.length; i++) {
        const it = normalizedItems[i];
        const qty = Math.max(1, Number(it.quantity || 1));
        const unitFormatted = it.unitPixFormatted || formatBrlFromCents(it.unitPixCents || 0);
        const subFormatted = it.subtotalPixFormatted || formatBrlFromCents(it.subtotalPixCents || (it.unitPixCents || 0) * qty);
        const modeDesc = !it.isKit
            ? 'Apenas Gabinete CNC sob medida (furação gratuita exata — não inclui tela/eletrônicos)'
            : it.includeAssemblyService
            ? 'Kit Completo de Hardware + Montagem e Testes de Bancada na Fábrica (Plug & Play)'
            : 'Kit Completo de Hardware enviado DESMONTADO em caixas lacradas c/ guia de montagem';

        const specLines = [
            `Modalidade: ${modeDesc}`,
            it.monitorName ? `Conjunto/Tela: ${cleanStr(it.monitorName)}` : '',
            it.cutoutMonitorName ? `Recorte CNC p/ Monitor do Cliente: ${cleanStr(it.cutoutMonitorName)} (Cortesia R$ 0,00)` : '',
            it.printerName ? `Impressora Térmica: ${cleanStr(it.printerName)}` : '',
            it.readerName ? `Leitor QR/2D: ${cleanStr(it.readerName)}` : ''
        ].filter(Boolean);

        const rowHeight = 32 + specLines.length * 13;
        if (y + rowHeight > doc.page.height - 140) {
            doc.addPage();
            y = 48;
        }

        doc.save();
        doc.roundedRect(42, y, contentWidth, rowHeight, 5).fillAndStroke('#ffffff', '#e2e8f0');
        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10)
            .text(`${qty}x ${cleanStr(it.modelName || 'Totem Pro')} — ${cleanStr(it.colorName || 'Branco TX')}`, 54, y + 10, { width: 325 });
        doc.fillColor('#0369a1').font('Helvetica-Bold').fontSize(10)
            .text(`${subFormatted}`, 380, y + 10, { width: 162, align: 'right' });
        doc.fillColor('#64748b').font('Helvetica').fontSize(8)
            .text(`(${qty} un. × ${unitFormatted} no PIX)`, 380, y + 23, { width: 162, align: 'right' });

        let specY = y + 26;
        doc.fillColor('#475569').font('Helvetica').fontSize(8.5);
        for (const sLine of specLines) {
            doc.text(`• ${sLine}`, 56, specY, { width: 320 });
            specY += 13;
        }
        doc.restore();
        y += rowHeight + 8;
    }

    // 4. Frete & Cupom
    if (y + 150 > doc.page.height - 60) {
        doc.addPage();
        y = 48;
    }

    const shipOption = selectedShipping || (Array.isArray(shippingQuotes) && shippingQuotes[0]) || null;
    doc.save();
    doc.roundedRect(42, y, contentWidth, 46, 5).fillAndStroke('#f1f5f9', '#cbd5e1');
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text('FRETE E PRAZO LOGÍSTICO', 54, y + 8);
    if (shipOption) {
        const shipDays = shipOption.deliveryDaysMin && shipOption.deliveryDaysMax
            ? `${shipOption.deliveryDaysMin} a ${shipOption.deliveryDaysMax} dias úteis`
            : 'Prazo padrão nacional';
        const shipVal = shipOption.priceFormatted || formatBrlFromCents(shipOption.priceCents || 0);
        doc.fillColor('#334155').font('Helvetica').fontSize(9)
            .text(`${cleanStr(shipOption.carrier)} — ${cleanStr(shipOption.name)} • ${shipVal} (${shipDays})`, 54, y + 23, { width: contentWidth - 24 });
    } else {
        doc.fillColor('#475569').font('Helvetica').fontSize(9)
            .text('Frete a calcular mediante confirmação do CEP de destino (opções Correios, Transportadora ou Retirada em Taboão da Serra/SP).', 54, y + 23, { width: contentWidth - 24 });
    }
    doc.restore();
    y += 56;

    // 5. Resumo Financeiro Oficial (PIX vs Cartão 10x)
    const totalPix = pricing.totalPixWithShippingFormatted || pricing.subtotalPixFormatted || formatBrlFromCents(pricing.totalPixWithShippingCents || pricing.subtotalPixCents || 0);
    const card1x = pricing.totalCard1xWithShippingFormatted || pricing.subtotalCard1xFormatted || formatBrlFromCents(pricing.totalCard1xWithShippingCents || pricing.subtotalCard1xCents || 0);
    const parcel10x = pricing.totalCard10xInstallmentFormatted || pricing.subtotalCard10xInstallmentFormatted || formatBrlFromCents(pricing.totalCard10xInstallmentCents || pricing.subtotalCard10xInstallmentCents || 0);
    const card10xTotal = pricing.totalCard10xTotalWithShippingFormatted || pricing.subtotalCard10xTotalFormatted || formatBrlFromCents(pricing.totalCard10xTotalWithShippingCents || pricing.subtotalCard10xTotalCents || 0);
    const discountStr = Number(pricing.discountCents || 0) > 0 ? (pricing.discountFormatted || formatBrlFromCents(pricing.discountCents)) : null;

    doc.save();
    doc.roundedRect(42, y, contentWidth, discountStr ? 96 : 82, 6).fillAndStroke('#ecfeff', '#06b6d4');
    doc.fillColor('#0e7490').font('Helvetica-Bold').fontSize(9.5).text('CONDIÇÕES DE PAGAMENTO OFICIAIS (VALIDADAS NA API)', 54, y + 10);

    let payY = y + 27;
    if (discountStr && appliedCoupon?.code) {
        doc.fillColor('#047857').font('Helvetica-Bold').fontSize(9)
            .text(`Cupom aplicado (${appliedCoupon.code}): desconto de -${discountStr} nos gabinetes`, 54, payY);
        payY += 14;
    }

    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(13)
        .text(`À vista no PIX: ${totalPix}`, 54, payY);
    payY += 18;
    doc.fillColor('#334155').font('Helvetica').fontSize(9.5)
        .text(`Cartão de Crédito 1x à vista: ${card1x}   •   Parcelado em até 10x: 10x de ${parcel10x} (Total ${card10xTotal})`, 54, payY);
    doc.restore();
    y += (discountStr ? 106 : 92);

    // 6. Link de Carrinho Pronto & Observações
    if (shareUrl) {
        doc.save();
        doc.roundedRect(42, y, contentWidth, 44, 5).fillAndStroke('#eff6ff', '#3b82f6');
        doc.fillColor('#1d4ed8').font('Helvetica-Bold').fontSize(9)
            .text(`CARRINHO PRONTO NO SITE${shareCode ? ` (CÓDIGO ${shareCode})` : ''}:`, 54, y + 8);
        doc.fillColor('#1e40af').font('Helvetica').fontSize(9)
            .text(shareUrl, 54, y + 22, { link: shareUrl, underline: true, width: contentWidth - 24 });
        doc.restore();
        y += 54;
    }

    if (cleanStr(notes)) {
        doc.fillColor('#334155').font('Helvetica-Bold').fontSize(8.5).text('OBSERVAÇÕES TÉCNICAS:', 42, y);
        doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(cleanStr(notes), 42, y + 12, { width: contentWidth });
        y += 32;
    }

    // Rodapé Corporativo Seguro
    const footerY = Math.max(y + 12, doc.page.height - 62);
    doc.fillColor('#64748b').font('Helvetica').fontSize(7.8)
        .text(
            `${cleanStr(companyName)} • Os valores acima foram validados ao vivo na plataforma oficial ${cleanStr(siteUrl)}. O pagamento via PIX (QR Code / Copia e Cola) ou Cartão é gerado exclusivamente no fechamento do pedido oficial.`,
            42,
            footerY,
            { width: contentWidth, align: 'center' }
        );

    doc.end();
    return await bufferPromise;
}

/**
 * Faz upload do PDF para o bucket `chat_media`, envia o documento via Baileys no WhatsApp
 * e registra a mensagem outbound no Supabase + Realtime do ChatBoot CRM.
 */
export async function dispatchTotemQuotePdfOnWhatsapp({
    sock = null,
    supabase = null,
    realtime = null,
    tenantId = null,
    instanceId = null,
    conversationId = null,
    jid = null,
    botSettings = null,
    pdfBuffer,
    fileName = 'Orcamento-TotemPro.pdf',
    caption = ''
} = {}) {
    if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
        throw new Error('Buffer PDF vazio para envio.');
    }

    let mediaUrl = null;
    if (supabase && tenantId && instanceId && conversationId) {
        try {
            const safeName = String(fileName || 'Orcamento-TotemPro.pdf').replace(/[^a-zA-Z0-9.\-_]/g, '_');
            const storagePath = `tenant_${tenantId}/instance_${instanceId}/${conversationId}/quote_${Date.now()}_${safeName}`;
            const { error: uploadErr } = await supabase.storage
                .from('chat_media')
                .upload(storagePath, pdfBuffer, {
                    contentType: 'application/pdf',
                    upsert: true
                });
            if (!uploadErr) {
                const { data: pubData } = supabase.storage.from('chat_media').getPublicUrl(storagePath);
                mediaUrl = pubData?.publicUrl || null;
            }
        } catch (upErr) {
            console.warn('[TotemQuotePDF] Aviso ao subir PDF para chat_media:', upErr?.message || upErr);
        }
    }

    let msgResult = null;
    const sendFn = sock?.sendMessage || sock?.originalSendMessage;
    if (sock && typeof sendFn === 'function' && jid) {
        msgResult = await sendFn(
            jid,
            {
                document: pdfBuffer,
                mimetype: 'application/pdf',
                fileName,
                ...(caption ? { caption } : {})
            },
            {
                isBot: true,
                botName: botSettings?.name || 'Luna IA',
                botId: botSettings?.id
            }
        );
    }

    if (supabase && msgResult?.key?.id && tenantId && conversationId) {
        try {
            const mediaMetadata = {
                mime_type: 'application/pdf',
                file_name: fileName,
                file_size: pdfBuffer.length,
                generated_by: 'totem_quote_pdf'
            };
            const botPayload = {
                ...msgResult,
                bot_name: botSettings?.name || 'Luna IA',
                bot_id: botSettings?.id || null
            };
            const { data: savedMsg } = await supabase
                .from('messages')
                .insert({
                    tenant_id: tenantId,
                    instance_id: instanceId,
                    conversation_id: conversationId,
                    direction: 'outbound',
                    message_type: 'document',
                    status: 'sent',
                    text_content: caption || fileName,
                    media_url: mediaUrl,
                    media_metadata: mediaMetadata,
                    whatsapp_message_id: msgResult.key.id,
                    sender_type: 'bot',
                    raw_payload: botPayload
                })
                .select('*')
                .maybeSingle();

            await supabase
                .from('conversations')
                .update({
                    updated_at: new Date().toISOString(),
                    last_message_at: new Date().toISOString(),
                    last_message_preview: `📄 ${fileName}`.slice(0, 50)
                })
                .eq('id', conversationId);

            if (savedMsg && realtime?.publishInboxEvent) {
                await realtime.publishInboxEvent(tenantId, 'message.new', {
                    message: savedMsg,
                    contact_phone: String(jid).split('@')[0],
                    conversation_id: conversationId
                }).catch(() => {});
            }
        } catch (dbErr) {
            console.warn('[TotemQuotePDF] Aviso ao gravar PDF enviado no histórico:', dbErr?.message || dbErr);
        }
    }

    return {
        sentToWhatsapp: Boolean(msgResult?.key?.id),
        whatsappMessageId: msgResult?.key?.id || null,
        mediaUrl,
        fileName,
        fileSize: pdfBuffer.length
    };
}

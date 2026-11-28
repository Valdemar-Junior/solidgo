import { PDFDocument, rgb, StandardFonts, degrees } from 'pdf-lib';
import type { Route, RouteOrder, Order, DriverWithUser, Vehicle } from '../../types/database';
import { sanitizePdfText, wrapTextSafe, fitTextSafe } from './pdfTextSanitizer';

export interface DeliverySheetData {
  route: Route;
  routeOrders: RouteOrder[];
  driver: DriverWithUser;
  vehicle?: Vehicle;
  orders: Order[];
  generatedAt: string;
  printScope?: 'all' | 'full' | 'carrier' | 'normal';
  assemblyPrioritiesByOrder?: Record<string, 'baixa' | 'media' | 'alta' | null | undefined>;
  assemblyInstallerName?: string;
  assemblyVehicleModel?: string;
  assemblyVehiclePlate?: string;
  teamName?: string;
  helperName?: string;
  pickupResponsibleName?: string;
  pickupRegisteredByName?: string;
  pickupWithdrawnAt?: string;
  pickupObservations?: string;
}

export class DeliverySheetGenerator {
  private static isLegacyPickupRouteName(value: any): boolean {
    return String(value || '').trim().toUpperCase().startsWith('RETIRADA');
  }

  static async generateDeliverySheet(data: DeliverySheetData, title: string = 'Romaneio de Entrega'): Promise<Uint8Array> {
    const pdfDoc = await PDFDocument.create();
    let page = pdfDoc.addPage([595.28, 841.89]);
    const { width, height } = page.getSize();
    const fontSize = 11;
    const margin = 32;
    let y = height - margin;

    // Load fonts
    const helveticaFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const helveticaBoldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    const isAssemblySheet = String(title || '').toLowerCase().includes('montagem');
    const isPickupSheet = String(title || '').toLowerCase().includes('retirada');
    // Volumes no fim da descrição do produto, nos romaneios de entrega e de montagem (pedido do
    // dono em 28/11/2026, no lugar da coluna Vol desfeita em 19/11). Mesmo número da conferência:
    // quantidade_volumes do ERP, gravado em quantity. Retirada não mostra.
    // Os volumes saem em negrito e itálico (pedido do dono em 28/11/2026). Ficam sempre juntos,
    // no fim da última linha da descrição, ou numa linha própria se não couberem nela.
    const helveticaBoldObliqueFont = await pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique);
    const volumesTag = (item: any): string | null => {
      if (isPickupSheet) return null;
      const raw = item?.quantity ?? item?.volumes_per_unit;
      const volumes = Number(raw);
      if (raw == null || raw === '' || !Number.isFinite(volumes) || volumes <= 0) return null;
      return `${volumes} VOL`;
    };
    const productCell = (description: string, item: any, maxWidth: number) => {
      const lines = this.wrapText(description, maxWidth, helveticaFont, 9);
      const tag = volumesTag(item);
      if (!tag) return { lines, tag: null as string | null, tagOnOwnLine: false };
      const last = lines.length ? lines[lines.length - 1] : '';
      const lastWidth = last ? this.textWidth(`${last} - `, helveticaFont, 9) : 0;
      const tagWidth = this.textWidth(tag, helveticaBoldObliqueFont, 9);
      const tagOnOwnLine = !!last && lastWidth + tagWidth > maxWidth;
      return { lines: tagOnOwnLine || !lines.length ? [...lines, ''] : lines, tag, tagOnOwnLine };
    };
    const isAssemblyItem = (it: any): boolean => {
      const v1 = String(it?.has_assembly ?? '').toLowerCase();
      const v2 = String(it?.possui_montagem ?? '').toLowerCase();
      const v3 = String((it as any)?.raw_json?.tem_montagem ?? '').toLowerCase();
      return v1 === 'true' || v1 === 'sim' || v2 === 'true' || v2 === 'sim' || v3 === 'true' || v3 === 'sim';
    };

    // Header brand and title
    const envLogo = (import.meta as any).env?.VITE_PDF_LOGO_URL as string | undefined;
    const origin = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : '';
    const baseTag = (typeof document !== 'undefined') ? document.querySelector('base') as HTMLBaseElement | null : null;
    const baseHref = (baseTag && baseTag.getAttribute('href')) || (import.meta as any).env?.BASE_URL || '/';
    const withBase = (p: string) => {
      try { return new URL(p.replace(/^\/?/, ''), origin + (baseHref || '/')).toString(); } catch { return p; }
    };
    const candidates = [
      envLogo,
      withBase('logo.png'), withBase('logo.jpg'), withBase('logo.jpeg'),
      origin ? origin + '/logo.png' : undefined,
      '/LOGONEW.png', '/LOGONEW .png'
    ].filter(Boolean) as string[];
    let drawnLogoHeight = 0;
    let logoOk = false;
    for (const url of candidates) {
      try {
        const resp = await fetch(url, { cache: 'no-store' });
        if (!resp.ok) continue;
        const logoBytes = await resp.arrayBuffer();
        let logoImg: any = null;
        try {
          logoImg = await pdfDoc.embedPng(logoBytes);
        } catch {
          try { logoImg = await pdfDoc.embedJpg(logoBytes); } catch { logoImg = null; }
        }
        if (!logoImg) continue;
        const logoW = 140;
        const logoH = (logoImg.height / logoImg.width) * logoW;
        page.drawImage(logoImg, { x: margin, y: y - logoH + 4, width: logoW, height: logoH });
        drawnLogoHeight = logoH;
        logoOk = true;
        break;
      } catch { }
    }
    if (!logoOk) {
      this.drawText(page, 'Lojão dos Móveis', margin, y, { font: helveticaBoldFont, size: 16, color: { r: 0, g: 0, b: 0 } });
    }
    y -= drawnLogoHeight ? drawnLogoHeight + 18 : 36;
    this.drawText(page, title, margin, y, { font: helveticaBoldFont, size: 14, color: { r: 0, g: 0, b: 0 } });
    this.drawText(page, `Data e Hora da impressão: ${new Date(data.generatedAt).toLocaleString('pt-BR')}`, margin, y - 16, { font: helveticaFont, size: 9, color: { r: 0, g: 0, b: 0 } });
    y -= 26;
    page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 1, color: rgb(0, 0, 0) });
    y -= 12;

    // Romaneio overview grid - NEW LAYOUT with 3 rows
    const gridY = y;

    let nextRowY = gridY - 32;

    if (isPickupSheet) {
      this.drawText(page, 'Conferente', margin, gridY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, 'Data e Hora da Retirada', margin + 260, gridY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, String(data.pickupResponsibleName || data.helperName || '-').substring(0, 32), margin, gridY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, new Date(data.pickupWithdrawnAt || data.generatedAt).toLocaleString('pt-BR'), margin + 260, gridY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });

      this.drawText(page, 'Registrado por', margin, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, 'ObservaÃ§Ãµes', margin + 260, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, String(data.pickupRegisteredByName || (data.route as any)?.conferente || '-').substring(0, 32), margin, nextRowY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
      const pickupObservationLines = this.wrapText(data.pickupObservations || '-', width - (margin + 260) - margin, helveticaFont, 11);
      this.drawText(page, pickupObservationLines[0] || '-', margin + 260, nextRowY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
      if (pickupObservationLines.length > 1) {
        this.drawText(page, pickupObservationLines[1], margin + 260, nextRowY - 26, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
      }
      y = nextRowY - (pickupObservationLines.length > 1 ? 42 : 30);
    } else {
    // Row 1: ID do Romaneio | Nome da Rota
    this.drawText(page, `ID do Romaneio`, margin, gridY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
    this.drawText(page, `Nome da Rota`, margin + 180, gridY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });

    const routeCodeText = (data.route as any).route_code || data.route.id || '-';
    const routeNameText = data.route.name || '-';

    // Ensure routeID is not overlapping
    this.drawText(page, String(routeCodeText).substring(0, 25), margin, gridY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
    this.drawText(page, String(routeNameText).substring(0, 35), margin + 180, gridY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
    // Row 2: Equipe | Motorista | Ajudante (ONLY display for Delivery)
    if (!isAssemblySheet) {
      this.drawText(page, 'Equipe', margin, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, 'Motorista', margin + 180, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, 'Ajudante', margin + 360, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });

      const teamText = data.teamName || 'Não informada';
      const driverText = data.driver?.user?.name || data.driver?.name || 'Não informado';
      const helperText = data.helperName || 'Não informado';

      this.drawText(page, teamText, margin, nextRowY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, driverText, margin + 180, nextRowY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, helperText, margin + 360, nextRowY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });

      nextRowY -= 32;
    }

    // Row 3 (or 2 for assembly): Conferente/Montador | Veículo | Placa
    this.drawText(page, isAssemblySheet ? `Montador` : `Conferente`, margin, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
    this.drawText(page, `Veículo`, margin + 180, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
    this.drawText(page, `Placa`, margin + 360, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });

    const vehicleText = isAssemblySheet ? (data.assemblyVehicleModel || '') : (data.vehicle ? `${data.vehicle.model}` : '');
    const plateText = isAssemblySheet ? (data.assemblyVehiclePlate || '') : (data.vehicle ? `${data.vehicle.plate}` : '');
    const installerText = isAssemblySheet ? (data.assemblyInstallerName || '') : (data.route as any)?.conferente || '';

    this.drawText(page, installerText, margin, nextRowY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
    this.drawText(page, vehicleText, margin + 180, nextRowY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
    this.drawText(page, plateText, margin + 360, nextRowY - 14, { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });

    if (isAssemblySheet) {
      nextRowY -= 32;
      this.drawText(page, 'Observação', margin, nextRowY, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      const obsText = data.route.observations || '-';
      const obsLines = this.wrapText(obsText, width - margin * 2, helveticaFont, 11);

      // Print up to 2 lines of observations to avoid layout breaking, or standard wrap
      for (let i = 0; i < obsLines.length; i++) {
        this.drawText(page, obsLines[i], margin, nextRowY - 14 - (i * 12), { font: helveticaFont, size: 11, color: { r: 0, g: 0, b: 0 } });
      }
      // Adjust spacing based on number of lines
      y = nextRowY - 14 - (obsLines.length * 12) - 10;
    } else {
      y = nextRowY - 30;
    }
    }
    page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 1, color: rgb(0, 0, 0) });
    y -= 10;

    // Per-order blocks (deduplicated by order_id)
    const printedOrderIds = new Set<string>();
    let itemIndex = 0;
    for (let i = 0; i < data.routeOrders.length; i++) {
      const ro = data.routeOrders[i];
      const oid = String(ro.order_id);
      if (printedOrderIds.has(oid)) continue;
      printedOrderIds.add(oid);
      const order = data.orders.find(o => String(o.id) === oid);
      if (!order) continue;
      itemIndex++;

      // Precompute dynamic heights to ensure the whole block fits including signatures
      const addr = order.address_json || { street: '', neighborhood: '', city: '', zip: '', complement: '' };
      const addressValuePre = `${addr.street}, ${addr.neighborhood}, ${addr.city} - CEP: ${addr.zip}${addr.complement ? ' • ' + addr.complement : ''}`;
      const endLabelPre = 'Endereço: ';
      const endWPre = helveticaBoldFont.widthOfTextAtSize(endLabelPre, 10);
      const addressLinesPre = this.wrapText(addressValuePre, width - margin * 2 - endWPre, helveticaFont, 10);
      const obsPublicPre = (order as any).observacoes_publicas
        ?? (order as any).raw_json?.observacoes_publicas
        ?? (order as any).raw_json?.observacoes
        ?? '';
      const obsLabelPre = 'Observação: ';
      const obsWPre = helveticaBoldFont.widthOfTextAtSize(obsLabelPre, 10);
      const obsPublicLinesPre = obsPublicPre ? this.wrapText(String(obsPublicPre), width - margin * 2 - obsWPre, helveticaFont, 10) : [];
      const obsInternalPre = (order as any).observacoes_internas ?? (order as any).raw_json?.observacoes_internas ?? '';
      const obsILabelPre = 'Observação Interna: ';
      const obsIWPre = helveticaBoldFont.widthOfTextAtSize(obsILabelPre, 10);
      const obsInternalLinesPre = obsInternalPre ? this.wrapText(String(obsInternalPre), width - margin * 2 - obsIWPre, helveticaFont, 10) : [];

      // Table config & height estimation
      const headersPre = ['Código', 'Produto', 'Local', 'Data', 'Qtde', 'Marca'];
      const colsPre = [38, 240, 92, 58, 24, 79];
      const itemsAll = Array.isArray(order.items_json) && order.items_json.length > 0 ? order.items_json : [];
      const itemsPre = isAssemblySheet ? itemsAll.filter(isAssemblyItem) : itemsAll;
      let contentHeightPre = 16; // header row height
      const normPre = (s: any) => String(s ?? '').toLowerCase().trim();
      const prodLocPre = (order as any).raw_json?.produtos_locais;
      for (const it of (itemsPre.length ? itemsPre : [{} as any])) {
        const produtoNomePre = String((it as any).name || '');
        const colorStrPre = String((it as any).color || '');
        const produtoFmtPre = colorStrPre ? `${produtoNomePre} - ${colorStrPre}` : produtoNomePre;
        const productLinesPre = productCell(produtoFmtPre, it, colsPre[1] - 8).lines;

        // local (precompute same as render)
        let localPre = String(it?.location || '');
        if (!localPre && Array.isArray(prodLocPre)) {
          const byCode = prodLocPre.find((p: any) => normPre(p?.codigo_produto) === normPre(it?.sku));
          if (byCode?.local_estocagem) localPre = String(byCode.local_estocagem);
          else {
            const byName = prodLocPre.find((p: any) => normPre(p?.nome_produto) === normPre(it?.name));
            if (byName?.local_estocagem) localPre = String(byName.local_estocagem);
          }
        }
        const localLinesPre = this.wrapText(localPre, colsPre[2] - 8, helveticaFont, 9);

        // marca
        const marcaPre = String(it?.brand || '');
        const marcaLinesPre = this.wrapText(marcaPre, colsPre[5] - 8, helveticaFont, 9);
        const lineHPre = 11;
        const rowHPre = Math.max(11, productLinesPre.length * lineHPre, localLinesPre.length * lineHPre, marcaLinesPre.length * lineHPre);
        contentHeightPre += rowHPre + 4;
      }
      const tableHeightPre = contentHeightPre + 14;

      const signaturesHeight = 34 + 36 + 10; // date line spacing + two lines + bottom separator
      // Precompute blank assembly notes area height (fixed)
      let notesHeightPre = 0;
      if (isAssemblySheet) {
        const notesHeaderH = 14;
        const linesCount = 3;
        const perLine = 14;
        notesHeightPre = notesHeaderH + (linesCount * perLine) + 8; // header + lines + gap
      }
      const staticTopHeights = 16 + 14 + 14 + 14; // Item/Vendedor, Romaneio/Telefone, Cliente/Pedido, Data Venda/Previsão (ambos têm a linha agora)
      const observacaoInternaLabel = 10; // "Observação Interna:" label spacing
      const afterTableSpacing = 24; // gap after table before date
      const totalBlockHeight = staticTopHeights
        + addressLinesPre.length * 12
        + obsPublicLinesPre.length * 12
        + obsInternalLinesPre.length * 12
        + 14 + tableHeightPre + afterTableSpacing
        + notesHeightPre
        + signaturesHeight;

      if (y - totalBlockHeight < margin) {
        page = pdfDoc.addPage([595.28, 841.89]);
        y = height - margin;
        this.drawText(page, title, margin, y, { font: helveticaBoldFont, size: 14, color: { r: 0, g: 0, b: 0 } });
        y -= 16;
        page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 1, color: rgb(0, 0, 0) });
        y -= 18; // extra breathing between header line and first item
      }

      if (this.hasFreteFull(order)) {
        const watermarkY = Math.max(margin + 48, y - (totalBlockHeight * 0.86));
        page.drawText('FULL', {
          x: width - margin - 180,
          y: watermarkY,
          size: 78,
          font: helveticaBoldFont,
          color: rgb(0.86, 0.1, 0.1),
          opacity: 0.22,
          rotate: degrees(35),
        });
      }

      const deliveryServiceType = this.getDeliveryServiceWatermark(order);
      if (!isAssemblySheet && deliveryServiceType) {
        const watermarkY = Math.max(margin + 48, y - (totalBlockHeight * 0.62));
        page.drawText(deliveryServiceType, {
          x: width - margin - (deliveryServiceType === 'ASSISTENCIA' ? 250 : 170),
          y: watermarkY,
          size: deliveryServiceType === 'ASSISTENCIA' ? 30 : 38,
          font: helveticaBoldFont,
          color: deliveryServiceType === 'TROCA' ? rgb(0.84, 0.42, 0.05) : rgb(0.1, 0.4, 0.78),
          opacity: 0.18,
          rotate: degrees(35),
        });
      }

      const assemblyPriority = data.assemblyPrioritiesByOrder?.[oid] || null;
      if (isAssemblySheet && assemblyPriority) {
        const watermarkY = Math.max(margin + 48, y - (totalBlockHeight * 0.58));
        page.drawText(this.getAssemblyPriorityWatermarkText(assemblyPriority), {
          x: width - margin - 250,
          y: watermarkY,
          size: assemblyPriority === 'alta' ? 36 : 30,
          font: helveticaBoldFont,
          color: this.getAssemblyPriorityWatermarkColor(assemblyPriority),
          opacity: assemblyPriority === 'alta' ? 0.18 : 0.14,
          rotate: degrees(35),
        });
      }

      if (data.printScope === 'carrier' && Boolean((order as any).is_carrier_delivery)) {
        const watermarkY = Math.max(margin + 48, y - (totalBlockHeight * 0.7));
        page.drawText('TRANSPORTADORA', {
          x: width - margin - 290,
          y: watermarkY,
          size: 34,
          font: helveticaBoldFont,
          color: rgb(0.8, 0.45, 0.05),
          opacity: 0.18,
          rotate: degrees(35),
        });
      }

      this.drawText(page, `Item: ${itemIndex}`, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      const vendedorNome = String((order as any).vendedor_nome || (order as any).raw_json?.nome_vendedor || (order as any).raw_json?.vendedor || (order as any).raw_json?.vendedor_nome || '').trim();
      const rightColX = margin + 280;
      const vendLabel = 'Vendedor: ';
      const vendLabelW = helveticaBoldFont.widthOfTextAtSize(vendLabel, 10);
      this.drawText(page, vendLabel, rightColX, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, vendedorNome, rightColX + vendLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      y -= 16;
      const romLabel = isPickupSheet ? 'Cliente: ' : 'ID Romaneio: ';
      const romLabelW = helveticaBoldFont.widthOfTextAtSize(romLabel, 10);
      this.drawText(page, romLabel, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, isPickupSheet ? String(order.customer_name || '') : String((data.route as any).route_code || data.route.id), margin + romLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      const telLabel = 'Telefone: ';
      const telLabelW = helveticaBoldFont.widthOfTextAtSize(telLabel, 10);
      this.drawText(page, telLabel, rightColX, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, String(order.phone || ''), rightColX + telLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      y -= 14;
      const cliLabel = isPickupSheet ? 'Nº Pedido: ' : 'Cliente: ';
      const cliLabelW = helveticaBoldFont.widthOfTextAtSize(cliLabel, 10);
      this.drawText(page, cliLabel, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, isPickupSheet ? String(order.order_id_erp || '') : String(order.customer_name || ''), margin + cliLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      const pedLabel = isPickupSheet ? 'Data Retirada: ' : 'Nº Pedido: ';
      const pedLabelW = helveticaBoldFont.widthOfTextAtSize(pedLabel, 10);
      this.drawText(page, pedLabel, rightColX, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, isPickupSheet ? new Date(data.pickupWithdrawnAt || data.generatedAt).toLocaleString('pt-BR') : String(order.order_id_erp || ''), rightColX + pedLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      y -= 14;
      // Data de Venda e Previsão na mesma linha
      if (isAssemblySheet) {
        // Data de Venda
        const dataVenda = DeliverySheetGenerator.resolveSaleDateRaw(order);
        const dataVendaFormatted = DeliverySheetGenerator.formatDateBR(dataVenda);
        const dataVendaLabel = 'Data Venda: ';
        const dataVendaLabelW = helveticaBoldFont.widthOfTextAtSize(dataVendaLabel, 10);
        this.drawText(page, dataVendaLabel, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        this.drawText(page, dataVendaFormatted || '-', margin + dataVendaLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });

        // Previsão de Montagem (na mesma linha, à direita)
        const prevMontagem = (order as any).previsao_montagem
          || (order as any).previsao_entrega
          || (order as any).raw_json?.previsao_montagem
          || (order as any).raw_json?.previsao_entrega
          || '';
        const prevMontagemFormatted = DeliverySheetGenerator.formatDateBR(prevMontagem);
        const prevLabel = 'Prev. Montagem: ';
        const prevLabelW = helveticaBoldFont.widthOfTextAtSize(prevLabel, 10);
        this.drawText(page, prevLabel, rightColX, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        this.drawText(page, prevMontagemFormatted || '-', rightColX + prevLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= 14;
      } else {
        // Romaneio de Entrega: Data de Venda e Previsão de Entrega
        const dataVenda = DeliverySheetGenerator.resolveSaleDateRaw(order);
        const dataVendaFormatted = DeliverySheetGenerator.formatDateBR(dataVenda);
        const dataVendaLabel = 'Data Venda: ';
        const dataVendaLabelW = helveticaBoldFont.widthOfTextAtSize(dataVendaLabel, 10);
        this.drawText(page, dataVendaLabel, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        this.drawText(page, dataVendaFormatted || '-', margin + dataVendaLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });

        // Previsão de Entrega (na mesma linha, à direita)
        const prevEntrega = (order as any).previsao_entrega
          || (order as any).raw_json?.previsao_entrega
          || '';
        const prevEntregaFormatted = DeliverySheetGenerator.formatDateBR(prevEntrega);
        const prevLabel = 'Prev. Entrega: ';
        const prevLabelW = helveticaBoldFont.widthOfTextAtSize(prevLabel, 10);
        this.drawText(page, prevLabel, rightColX, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        this.drawText(page, prevEntregaFormatted || '-', rightColX + prevLabelW, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= 14;
      }
      // Endereço com label em negrito
      const labelEnd = 'Endereço: ';
      const lew = helveticaBoldFont.widthOfTextAtSize(labelEnd, 10);
      this.drawText(page, labelEnd, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      this.drawText(page, addressLinesPre[0] || '', margin + lew, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      y -= 12;
      for (let iLine = 1; iLine < addressLinesPre.length; iLine++) {
        this.drawText(page, addressLinesPre[iLine], margin + lew, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= 12;
      }
      y -= 6;
      const labelObs = 'Observação: ';
      const low = helveticaBoldFont.widthOfTextAtSize(labelObs, 10);
      if (obsPublicLinesPre.length > 0) {
        this.drawText(page, labelObs, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        this.drawText(page, obsPublicLinesPre[0], margin + low, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= 12;
        for (let i = 1; i < obsPublicLinesPre.length; i++) { this.drawText(page, obsPublicLinesPre[i], margin + low, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } }); y -= 12; }
      } else {
        this.drawText(page, labelObs, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= 12;
      }
      y -= 6;
      const labelObsI = 'Observação Interna: ';
      const loi = helveticaBoldFont.widthOfTextAtSize(labelObsI, 10);
      if (obsInternalLinesPre.length > 0) {
        this.drawText(page, labelObsI, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        this.drawText(page, obsInternalLinesPre[0], margin + loi, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= 12;
        for (let i = 1; i < obsInternalLinesPre.length; i++) { this.drawText(page, obsInternalLinesPre[i], margin + loi, y, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } }); y -= 12; }
      } else {
        this.drawText(page, labelObsI, margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= 12;
      }

      // Items table (multi-itens) - ordem: Código, Produto(+Cor), Local, Data, Qtde, Marca (sem Filial)
      const tableTop = y - 14;
      const tableWidth = width - margin * 2;
      const headers = headersPre;
      const cols = colsPre;

      const items = itemsPre;
      const filial = (order as any).raw_json?.filial_entrega || (order as any).raw_json?.filial_venda || '';
      const saleDateRaw = DeliverySheetGenerator.resolveSaleDateRaw(order);
      const dataStr = DeliverySheetGenerator.formatDateBR(saleDateRaw);

      // Calculate total height
      let contentHeight = contentHeightPre;
      let tableHeight = tableHeightPre;
      page.drawRectangle({ x: margin, y: tableTop - tableHeight, width: tableWidth, height: tableHeight, borderColor: rgb(0, 0, 0), borderWidth: 1 });

      // Header
      let x = margin + 2; let hy = tableTop - 12;
      headers.forEach((h, idx) => { this.drawText(page, h, x, hy, { font: helveticaBoldFont, size: 9, color: { r: 0, g: 0, b: 0 } }); x += cols[idx]; });

      // Rows
      hy -= 14; x = margin + 2;
      const rowsCount = items.length ? items.length : 1;
      for (let rIdx = 0; rIdx < rowsCount; rIdx++) {
        const it = items[rIdx] || {} as any;
        const qtde = (it.purchased_quantity ?? it.quantity ?? 1);
        const codigo = it.sku ?? '';
        const marca = it.brand ?? '';
        const color = it.color ?? '';
        const norm = (s: any) => String(s ?? '').toLowerCase().trim();
        const resolveLocal = (): string => {
          // priority: item.location > match by codigo > match by nome > same index > first entry
          if (it.location) return String(it.location);
          const prodLoc = (order as any).raw_json?.produtos_locais;
          if (Array.isArray(prodLoc)) {
            const byCode = prodLoc.find((p: any) => norm(p?.codigo_produto) === norm(codigo));
            if (byCode?.local_estocagem) return String(byCode.local_estocagem);
            const byName = prodLoc.find((p: any) => norm(p?.nome_produto) === norm(it?.name));
            if (byName?.local_estocagem) return String(byName.local_estocagem);
            if (prodLoc[rIdx]?.local_estocagem) return String(prodLoc[rIdx].local_estocagem);
            if (prodLoc[0]?.local_estocagem) return String(prodLoc[0].local_estocagem);
          }
          return '';
        };
        const local = resolveLocal();
        const produto = String(it.name ?? '');
        const produtoFmt = color ? `${produto} - ${color}` : produto;
        const productCellData = productCell(produtoFmt, it, cols[1] - 8);
        const productLines = productCellData.lines;
        const localLines = this.wrapText(String(local || ''), cols[2] - 8, helveticaFont, 9);
        const marcaLines = this.wrapText(String(marca || ''), cols[5] - 8, helveticaFont, 9);
        const lineH = 11;
        const rowHeight = Math.max(11, productLines.length * lineH, localLines.length * lineH, marcaLines.length * lineH);

        // Colunas na ordem: Código | Produto(+Cor) | Local | Data | Qtde | Marca
        let xx = margin + 2;
        this.drawText(page, String(codigo), xx, hy, { font: helveticaFont, size: 9, color: { r: 0, g: 0, b: 0 } });
        xx += cols[0];

        productLines.forEach((pl, pi) => { this.drawText(page, pl, xx, hy - pi * lineH, { font: helveticaFont, size: 9, color: { r: 0, g: 0, b: 0 } }); });
        if (productCellData.tag) {
          const tagLine = productLines.length - 1;
          const before = productCellData.tagOnOwnLine || !productLines[tagLine] ? '' : `${productLines[tagLine]} - `;
          const tagX = xx + (before ? this.textWidth(before, helveticaFont, 9) : 0);
          if (before) this.drawText(page, ' - ', tagX - this.textWidth(' - ', helveticaFont, 9), hy - tagLine * lineH, { font: helveticaFont, size: 9, color: { r: 0, g: 0, b: 0 } });
          this.drawText(page, productCellData.tag, tagX, hy - tagLine * lineH, { font: helveticaBoldObliqueFont, size: 9, color: { r: 0, g: 0, b: 0 } });
        }
        xx += cols[1];

        localLines.forEach((ll, li) => { this.drawText(page, ll, xx, hy - li * lineH, { font: helveticaFont, size: 9, color: { r: 0, g: 0, b: 0 } }); });
        xx += cols[2];

        this.drawText(page, dataStr, xx, hy, { font: helveticaFont, size: 9, color: { r: 0, g: 0, b: 0 } });
        xx += cols[3];

        this.drawText(page, String(qtde), xx, hy, { font: helveticaFont, size: 9, color: { r: 0, g: 0, b: 0 } });
        xx += cols[4];

        marcaLines.forEach((ml, mi) => { this.drawText(page, ml, xx, hy - mi * lineH, { font: helveticaFont, size: 9, color: { r: 0, g: 0, b: 0 } }); });

        hy -= (rowHeight + 4);
      }

      y = tableTop - tableHeight - 26; // small extra gap after table

      // Observações da Montagem (campo em branco para preenchimento manual)
      if (isAssemblySheet) {
        this.drawText(page, 'Observações da Montagem:', margin, y, { font: helveticaBoldFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= 14;
        const linesCount = 3;
        for (let li = 0; li < linesCount; li++) {
          page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 1, color: rgb(0, 0, 0) });
          y -= 14;
        }
        y -= 8;
      }

      // Declaration and signatures
      const declarationText = isAssemblySheet
        ? 'Confirmo o recebimento da montagem do(s) produto(s), realizada com sucesso e sem pendências.'
        : isPickupSheet
          ? 'Declaro que retirei o produto em perfeitas condições na data: ____/____/______'
          : 'Declaro que recebi o produto em perfeitas condições na data: ____/____/______';
      const declLines = DeliverySheetGenerator.wrapText(declarationText, width - margin * 2, helveticaFont, 10);
      for (let i = 0; i < declLines.length; i++) {
        this.drawText(page, declLines[i], margin, y - i * 12, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
      }
      if (isAssemblySheet) {
        const dateLine = 'Data: ____/____/______';
        const gap = 10;
        const offsetY = y - (declLines.length * 12) - gap;
        this.drawText(page, dateLine, margin, offsetY, { font: helveticaFont, size: 10, color: { r: 0, g: 0, b: 0 } });
        y -= (34 + Math.max(0, (declLines.length) * 12) + gap);
      } else {
        y -= (34 + Math.max(0, (declLines.length - 1) * 12));
      }
      const half = (width - margin * 2) / 2;
      const leftLineEnd = margin + half - 20;
      const rightLineStart = margin + half + 20;
      const rightLineEnd = width - margin;
      page.drawLine({ start: { x: margin, y }, end: { x: leftLineEnd, y }, thickness: 1, color: rgb(0, 0, 0) });
      this.drawText(page, 'Ass. do Recebedor', margin, y - 14, { font: helveticaFont, size: 8, color: { r: 0, g: 0, b: 0 } });
      page.drawLine({ start: { x: rightLineStart, y }, end: { x: rightLineEnd, y }, thickness: 1, color: rgb(0, 0, 0) });
      this.drawText(page, isAssemblySheet ? 'Ass. Resp pela Montagem' : isPickupSheet ? 'Ass. Conferente' : 'Ass. Resp. pela Entrega', rightLineStart, y - 14, { font: helveticaFont, size: 8, color: { r: 0, g: 0, b: 0 } });
      y -= 40; // extra bottom breathing before next item or page footer
      page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 1, color: rgb(0, 0, 0) });
      y -= 20; // extra gap before next item on same page
    }

    // End footer

    // Footer
    const footerY = 40;
    const footerText = isAssemblySheet
      ? 'Este documento é válido como comprovante de montagem'
      : isPickupSheet
        ? 'Este documento é válido como comprovante de retirada'
        : 'Este documento é válido como comprovante de entrega';

    this.drawText(page, footerText, margin, footerY, {
      font: helveticaFont,
      size: 10,
      color: { r: 0.5, g: 0.5, b: 0.5 },
    });

    // Add Watermark if route is completed
    if (data.route.status === 'completed') {
      const pages = pdfDoc.getPages();
      // Determine watermark text based on route type
      const isPickupRoute = this.isLegacyPickupRouteName(data.route.name);
      const watermarkText = isPickupRoute ? 'PEDIDO RETIRADO' : 'ROTA FINALIZADA';

      for (const p of pages) {
        const { width, height } = p.getSize();
        p.drawText(watermarkText, {
          x: margin + 40,
          y: height / 2 - 50,
          size: 55,
          font: helveticaBoldFont,
          color: rgb(0.8, 0, 0),
          opacity: 0.25,
          rotate: degrees(45),
        });
      }
    }

    return await pdfDoc.save();
  }

  private static drawText(
    page: any,
    text: string,
    x: number,
    y: number,
    options: {
      font: any;
      size: number;
      color: { r: number; g: number; b: number };
    }
  ): void {
    page.drawText(sanitizePdfText(this.normalizeLegacyText(text)), {
      x,
      y,
      font: options.font,
      size: options.size,
      color: rgb(options.color.r, options.color.g, options.color.b),
    });
  }

  private static truncateText(text: string, maxLength: number): string {
    return text.length > maxLength ? text.substring(0, maxLength - 3) + '...' : text;
  }

  // Use centralized sanitization from pdfTextSanitizer.ts
  private static fitText(text: string, maxWidth: number, font: any, size: number): string {
    return fitTextSafe(this.normalizeLegacyText(text), maxWidth, font, size);
  }

  private static textWidth(text: string, font: any, size: number): number {
    return font.widthOfTextAtSize(sanitizePdfText(this.normalizeLegacyText(text)), size);
  }

  // Use centralized sanitization from pdfTextSanitizer.ts
  private static wrapText(text: string, maxWidth: number, font: any, size: number): string[] {
    return wrapTextSafe(this.normalizeLegacyText(text), maxWidth, font, size);
  }

  private static normalizeLegacyText(text: string | null | undefined): string {
    const value = String(text ?? '');
    if (!value || !/[ÃÂâ]/.test(value)) return value;

    try {
      const bytes = Uint8Array.from(Array.from(value).map((char) => char.charCodeAt(0) & 0xff));
      const decoded = new TextDecoder('utf-8').decode(bytes);
      return decoded || value;
    } catch {
      return value
        .replace(/â€¢/g, '•')
        .replace(/Ã§/g, 'ç')
        .replace(/Ã£/g, 'ã')
        .replace(/Ã¡/g, 'á')
        .replace(/Ã©/g, 'é')
        .replace(/Ãª/g, 'ê')
        .replace(/Ã­/g, 'í')
        .replace(/Ã³/g, 'ó')
        .replace(/Ãµ/g, 'õ')
        .replace(/Ãº/g, 'ú');
    }
  }

  private static getAssemblyPriorityWatermarkText(priority: 'baixa' | 'media' | 'alta'): string {
    if (priority === 'alta') return 'PRIORIDADE ALTA';
    if (priority === 'media') return 'PRIORIDADE MEDIA';
    return 'PRIORIDADE BAIXA';
  }

  private static getAssemblyPriorityWatermarkColor(priority: 'baixa' | 'media' | 'alta') {
    if (priority === 'alta') return rgb(0.78, 0.15, 0.15);
    if (priority === 'media') return rgb(0.8, 0.5, 0.08);
    return rgb(0.1, 0.45, 0.75);
  }

  private static resolveSaleDateRaw(order: any): any {
    return (order as any)?.data_venda
      || (order as any)?.sale_date
      || (order as any)?.raw_json?.data_venda
      || (order as any)?.raw_json?.data_emissao
      || '';
  }

  private static hasFreteFull(order: any): boolean {
    const normalize = (value: any) => String(value ?? '').trim().toLowerCase();
    const isTrueFlag = (value: any) => ['true', '1', 'sim', 's', 'y', 'yes', 't'].includes(normalize(value));
    const raw = (order as any)?.raw_json || {};

    if (isTrueFlag((order as any)?.tem_frete_full) || isTrueFlag(raw?.tem_frete_full)) {
      return true;
    }

    const obsInternas = normalize((order as any)?.observacoes_internas || raw?.observacoes_internas);
    return obsInternas.includes('*frete full*');
  }

  private static getDeliveryServiceWatermark(order: any): 'TROCA' | 'ASSISTENCIA' | null {
    const serviceType = String((order as any)?.service_type || '').trim().toLowerCase();
    if (serviceType === 'troca') return 'TROCA';
    if (serviceType === 'assistencia') return 'ASSISTENCIA';

    const orderIdErp = String((order as any)?.order_id_erp || '').trim();
    if (/\-t(?:-\d+)?$/i.test(orderIdErp)) return 'TROCA';
    if (/\-a(?:-\d+)?$/i.test(orderIdErp)) return 'ASSISTENCIA';

    return null;
  }

  private static formatDateBR(input: any): string {
    if (!input) return '';
    try {
      const s = String(input);
      // ISO or YYYY-MM-DD
      if (/^\d{4}-\d{2}-\d{2}/.test(s) || /T\d{2}:\d{2}:\d{2}/.test(s)) {
        const d = new Date(s);
        if (!isNaN(d.getTime())) return d.toLocaleDateString('pt-BR');
      }
      // Epoch milliseconds
      if (/^\d{10,}$/.test(s)) {
        const d = new Date(Number(s));
        if (!isNaN(d.getTime())) return d.toLocaleDateString('pt-BR');
      }
      // dd/MM/yyyy
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
      const d = new Date(s);
      return !isNaN(d.getTime()) ? d.toLocaleDateString('pt-BR') : '';
    } catch {
      return '';
    }
  }

  static async generateDeliverySheetWithSignature(
    data: DeliverySheetData,
    signatures: Map<string, string> // order_id -> base64 signature
  ): Promise<Uint8Array> {
    const pdfDoc = await PDFDocument.load(await this.generateDeliverySheet(data));

    // Add signatures to the PDF
    // This is a simplified version - in a real implementation,
    // you would need to properly position the signatures on each order's signature box

    return await pdfDoc.save();
  }

  static downloadPDF(pdfBytes: Uint8Array, filename: string): void {
    const blob = new Blob([pdfBytes as any], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();

    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  static openPDFInNewTab(pdfBytes: Uint8Array): void {
    const blob = new Blob([pdfBytes as any], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (!w) {
      const link = document.createElement('a');
      link.href = url;
      link.download = 'romaneio.pdf';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
    setTimeout(() => URL.revokeObjectURL(url), 600000);
  }
}


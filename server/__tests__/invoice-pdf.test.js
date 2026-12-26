const zlib = require('zlib');
const { generateInvoice, COMPANY_INFO } = require('../services/pdfService');

const buildOrder = (itemsCount = 1) => ({
  orderNumber: 'ORD-2026-0001',
  createdAt: new Date('2026-12-25T10:00:00Z'),
  items: Array.from({ length: itemsCount }, (_, i) => ({
    name: `Producto de demostración número ${i + 1}`,
    quantity: 1 + (i % 3),
    price: 19.99
  })),
  itemsPrice: 100,
  taxPrice: 21,
  shippingPrice: 0,
  discountAmount: 0,
  totalPrice: 100,
  paymentStatus: 'pagado',
  paymentMethod: 'tarjeta',
  shippingAddress: {
    fullName: 'Cliente Demo',
    address: 'Calle Ficticia 000',
    postalCode: '00000',
    city: 'Ciudad de Ejemplo',
    country: 'España',
    phone: '600 000 000',
    email: 'cliente@example.com'
  }
});

const inflateStreams = (buffer) => {
  const content = buffer.toString('latin1');
  const streams = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = re.exec(content)) !== null) {
    const raw = Buffer.from(match[1], 'latin1');
    try {
      streams.push(zlib.inflateSync(raw).toString('latin1'));
    } catch {
      // No es un flujo comprimido de contenido
    }
  }
  return streams;
};

const decodeStreamText = (stream) => {
  const parts = [];
  const re = /<([0-9a-fA-F]+)>/g;
  let match;
  while ((match = re.exec(stream)) !== null) {
    parts.push(Buffer.from(match[1], 'hex').toString('latin1'));
  }
  return parts.join('');
};

const extractTextRuns = (stream) => {
  const runs = [];
  let font = null;
  const re = /\/F(\d+)\s+[\d.]+\s+Tf|\[([^\]]*)\]\s*TJ/g;
  let match;
  while ((match = re.exec(stream)) !== null) {
    if (match[1]) {
      font = `/F${match[1]}`;
    } else {
      const text = [...match[2].matchAll(/<([0-9a-fA-F]+)>/g)]
        .map((piece) => Buffer.from(piece[1], 'hex').toString('latin1'))
        .join('');
      runs.push({ font, text });
    }
  }
  return runs;
};

const countPages = (buffer) => {
  const content = buffer.toString('latin1');
  return (content.match(/\/Type\s*\/Page(?!s)/g) || []).length;
};

describe('Factura PDF de demostración', () => {
  test('lleva la marca de demostración y datos ficticios', async () => {
    const pdf = await generateInvoice(buildOrder(1));
    const text = inflateStreams(pdf).map(decodeStreamText).join('\n');
    const raw = pdf.toString('latin1');

    expect(raw.startsWith('%PDF-')).toBe(true);
    expect(text).toContain('ElectroMart');
    expect(text).toContain('DEMOSTRACI');
    expect(text).toContain('SIN VALIDEZ');
    expect(text).toContain(COMPANY_INFO.cif);
    expect(text).toContain('example.com');
    expect(text).not.toContain('B12345678');
    expect(text).not.toContain('electromartinez.com');
    expect(countPages(pdf)).toBe(1);
  });

  test('en varias páginas mantiene la marca en todas y no crea páginas en blanco', async () => {
    const pdf = await generateInvoice(buildOrder(60));
    const streams = inflateStreams(pdf);
    const pages = countPages(pdf);
    const decoded = streams.map(decodeStreamText);
    const streamsWithMark = decoded.filter((text) => text.includes('SIN VALIDEZ'));
    const streamsWithContent = decoded.filter((text) => text.trim().length > 0);

    expect(pages).toBeGreaterThan(1);
    expect(streamsWithMark).toHaveLength(pages);
    expect(streamsWithContent).toHaveLength(pages);
  });

  test('las filas de productos y los totales usan la misma fuente en todas las páginas', async () => {
    const pdf = await generateInvoice(buildOrder(22));
    const pageRuns = inflateStreams(pdf).map(extractTextRuns);
    expect(pageRuns).toHaveLength(2);

    const allRuns = pageRuns.flat();
    const productRows = allRuns.filter((run) => run.text.includes('Producto de demostraci'));
    expect(productRows).toHaveLength(22);
    expect(productRows.every((run) => run.font === '/F1')).toBe(true);

    const totalsLabels = allRuns.filter((run) =>
      ['Subtotal:', 'Gastos de envío:', 'Base imponible:', 'IVA (21%):'].some((label) => run.text.startsWith(label))
    );
    expect(totalsLabels).toHaveLength(4);
    expect(totalsLabels.every((run) => run.font === '/F1')).toBe(true);

    const longPdf = await generateInvoice(buildOrder(60));
    const longRuns = inflateStreams(longPdf).map(extractTextRuns).flat();
    const longTotalsLabels = longRuns.filter((run) =>
      ['Subtotal:', 'Gastos de envío:', 'Base imponible:', 'IVA (21%):'].some((label) => run.text.startsWith(label))
    );
    expect(longTotalsLabels).toHaveLength(4);
    expect(longTotalsLabels.every((run) => run.font === '/F1')).toBe(true);
  });

  test('usa el número de factura correlativo guardado y conserva el formato antiguo si no existe', async () => {
    const conNumero = await generateInvoice({
      ...buildOrder(1),
      invoiceNumber: 'FAC-2026-000042'
    });
    expect(inflateStreams(conNumero).map(decodeStreamText).join('\n')).toContain('FAC-2026-000042');

    const antiguo = await generateInvoice(buildOrder(1));
    expect(inflateStreams(antiguo).map(decodeStreamText).join('\n')).toContain('FAC-2026-0001');
  });

  test('el pedido nuevo desglosa el IVA incluido y conserva el total guardado', async () => {
    const pedidoNuevo = {
      ...buildOrder(1),
      pricingVersion: 2,
      itemsPrice: 100,
      taxPrice: 17.36,
      totalPrice: 100
    };
    const pdf = await generateInvoice(pedidoNuevo);
    const text = inflateStreams(pdf).map(decodeStreamText).join('\n');

    expect(text).toContain('IVA (21% incluido):');
    expect(text).toContain('17.36');
    expect(text).toContain('82.64');
    expect(text).toContain('100.00');
  });
});

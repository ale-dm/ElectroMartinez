const PDFDocument = require('pdfkit');

// Información de la empresa (datos ficticios: es una demostración)
const COMPANY_INFO = {
    name: 'ElectroMartínez Demo S.L.',
    cif: 'DEMO-FICTICIO-0000',
    address: 'Calle Ficticia 000 (dirección ficticia)',
    city: '00000 Ciudad de Ejemplo',
    country: 'España',
    phone: '644 956 908',
    email: 'info@example.com',
    web: 'www.example.com'
};

// Colores
const COLORS = {
    primary: '#1a1a2e',
    secondary: '#f5a623',
    text: '#333333',
    lightGray: '#f8f9fa',
    gray: '#6c757d'
};

/**
 * Genera una factura PDF para un pedido
 * @param {Object} order - Pedido con todos los datos
 * @returns {Promise<Buffer>} - Buffer del PDF generado
 */
const DEMO_BANNER_TEXT = 'DEMOSTRACIÓN — SIN VALIDEZ · Documento de ejemplo, no es una factura real';
const CONTENT_BOTTOM = 720;
const ROW_HEIGHT = 25;
const TABLE_HEADERS = ['Producto', 'Cant.', 'Precio Unit.', 'Total'];
const COL_WIDTHS = [250, 50, 90, 90];
const COL_X = [50, 300, 360, 455];

const drawPageFooter = (doc) => {
    const footerY = 733;
    doc.moveTo(50, footerY)
       .lineTo(545, footerY)
       .strokeColor(COLORS.gray)
       .lineWidth(0.5)
       .stroke();

    doc.fontSize(9)
       .fillColor('#c0392b')
       .font('Helvetica-Bold')
       .text(DEMO_BANNER_TEXT, 50, footerY + 6, { align: 'center', width: 495 });

    doc.fontSize(7)
       .fillColor(COLORS.gray)
       .font('Helvetica')
       .text(
           `${COMPANY_INFO.name} | CIF: ${COMPANY_INFO.cif} | ${COMPANY_INFO.address}, ${COMPANY_INFO.city}`,
           50, footerY + 20,
           { align: 'center', width: 495 }
       )
       .text(
           `Tel: ${COMPANY_INFO.phone} | Email: ${COMPANY_INFO.email} | ${COMPANY_INFO.web}`,
           50, footerY + 31,
           { align: 'center', width: 495 }
       );
};

const drawTableHeader = (doc, top) => {
    doc.rect(50, top, 495, 25)
       .fillColor(COLORS.primary)
       .fill();

    doc.fillColor('#ffffff')
       .fontSize(10)
       .font('Helvetica-Bold');

    TABLE_HEADERS.forEach((header, i) => {
        doc.text(header, COL_X[i] + 5, top + 8, {
            width: COL_WIDTHS[i] - 10,
            align: i > 0 ? 'right' : 'left'
        });
    });
};

const drawContinuationHeader = (doc, invoiceNumber, withTableHeader) => {
    doc.fontSize(12)
       .fillColor(COLORS.primary)
       .font('Helvetica-Bold')
       .text('FACTURA (continuación)', 50, 50);

    doc.fontSize(9)
       .fillColor('#c0392b')
       .font('Helvetica-Bold')
       .text('DEMOSTRACIÓN — SIN VALIDEZ', 50, 66);

    doc.fontSize(9)
       .fillColor(COLORS.text)
       .font('Helvetica')
       .text(`Nº: ${invoiceNumber}`, 400, 50, { align: 'right' });

    doc.moveTo(50, 82)
       .lineTo(545, 82)
       .strokeColor(COLORS.secondary)
       .lineWidth(2)
       .stroke();

    if (!withTableHeader) return 92;

    drawTableHeader(doc, 92);
    return 92 + 25;
};

/**
 * Genera una factura PDF de demostración para un pedido (sin validez)
 * @param {Object} order - Pedido con todos los datos
 * @returns {Promise<Buffer>} - Buffer del PDF generado
 */
const generateInvoice = (order) => {
    return new Promise((resolve, reject) => {
        try {
            const doc = new PDFDocument({
                size: 'A4',
                margin: 50,
                info: {
                    Title: `Factura de demostración ${order.orderNumber}`,
                    Author: COMPANY_INFO.name,
                    Subject: `Factura de demostración del pedido ${order.orderNumber} (sin validez)`,
                    Creator: 'ElectroMartínez (demostración)'
                }
            });

            const buffers = [];
            doc.on('data', buffers.push.bind(buffers));
            doc.on('end', () => {
                const pdfBuffer = Buffer.concat(buffers);
                resolve(pdfBuffer);
            });
            doc.on('error', reject);

            // Marca de demostración en todas las páginas
            doc.on('pageAdded', () => drawPageFooter(doc));
            drawPageFooter(doc);

            // === CABECERA ===
            doc.fontSize(24)
               .fillColor(COLORS.primary)
               .font('Helvetica-Bold')
               .text('⚡ ElectroMartínez', 50, 50);

            // Datos de la empresa (ficticios)
            doc.fontSize(9)
               .fillColor(COLORS.gray)
               .font('Helvetica')
               .text(COMPANY_INFO.name, 50, 80)
               .text(`CIF: ${COMPANY_INFO.cif}`, 50, 92)
               .text(COMPANY_INFO.address, 50, 104)
               .text(COMPANY_INFO.city, 50, 116);

            doc.fontSize(9)
               .fillColor('#c0392b')
               .font('Helvetica-Bold')
               .text('DEMOSTRACIÓN — SIN VALIDEZ', 50, 132);

            // Número de factura y fecha (derecha)
            const invoiceNumber = order.invoiceNumber || `FAC-${order.orderNumber.replace('ORD-', '')}`;
            const invoiceDate = new Date(order.createdAt).toLocaleDateString('es-ES', {
                year: 'numeric',
                month: 'long',
                day: 'numeric'
            });

            doc.fontSize(18)
               .fillColor(COLORS.secondary)
               .font('Helvetica-Bold')
               .text('FACTURA', 400, 50, { align: 'right' });

            doc.fontSize(10)
               .fillColor(COLORS.text)
               .font('Helvetica')
               .text(`Nº: ${invoiceNumber}`, 400, 75, { align: 'right' })
               .text(`Fecha: ${invoiceDate}`, 400, 90, { align: 'right' })
               .text(`Pedido: ${order.orderNumber}`, 400, 105, { align: 'right' });

            // Línea separadora
            doc.moveTo(50, 145)
               .lineTo(545, 145)
               .strokeColor(COLORS.secondary)
               .lineWidth(2)
               .stroke();

            // === DATOS DEL CLIENTE ===
            doc.fontSize(12)
               .fillColor(COLORS.primary)
               .font('Helvetica-Bold')
               .text('FACTURAR A:', 50, 165);

            const shipping = order.shippingAddress;
            doc.fontSize(10)
               .fillColor(COLORS.text)
               .font('Helvetica')
               .text(shipping.fullName, 50, 185)
               .text(shipping.address, 50, 200)
               .text(`${shipping.postalCode} ${shipping.city}`, 50, 215)
               .text(shipping.country, 50, 230)
               .text(`Tel: ${shipping.phone}`, 50, 245)
               .text(`Email: ${shipping.email}`, 50, 260);

            // Estado de pago
            const paymentStatusText = order.paymentStatus === 'pagado' ? 'PAGADO' :
                                      order.paymentStatus === 'pendiente' ? 'PENDIENTE' :
                                      order.paymentStatus.toUpperCase();
            const paymentStatusColor = order.paymentStatus === 'pagado' ? '#28a745' : '#dc3545';

            doc.fontSize(12)
               .fillColor(COLORS.primary)
               .font('Helvetica-Bold')
               .text('ESTADO:', 400, 165);

            doc.fontSize(14)
               .fillColor(paymentStatusColor)
               .font('Helvetica-Bold')
               .text(paymentStatusText, 400, 185);

            // Método de pago
            const paymentMethods = {
                'tarjeta': 'Tarjeta de crédito/débito',
                'card': 'Tarjeta',
                'paypal': 'PayPal',
                'stripe': 'Pago con tarjeta',
                'revolut_pay': 'Revolut Pay',
                'apple_pay': 'Apple Pay',
                'google_pay': 'Google Pay',
                'transferencia': 'Transferencia bancaria',
                'contrareembolso': 'Contra reembolso'
            };

            doc.fontSize(10)
               .fillColor(COLORS.text)
               .font('Helvetica')
               .text(`Método: ${paymentMethods[order.paymentMethod] || order.paymentMethod}`, 400, 210);

            // === TABLA DE PRODUCTOS ===
            const tableTop = 300;
            drawTableHeader(doc, tableTop);

            let yPos = tableTop + 25;
            doc.fillColor(COLORS.text).font('Helvetica');

            order.items.forEach((item, index) => {
                if (yPos + ROW_HEIGHT > CONTENT_BOTTOM) {
                    doc.addPage();
                    yPos = drawContinuationHeader(doc, invoiceNumber, true);
                }

                // Fondo alternado
                if (index % 2 === 0) {
                    doc.rect(50, yPos, 495, ROW_HEIGHT)
                       .fillColor(COLORS.lightGray)
                       .fill();
                }

                doc.fillColor(COLORS.text).font('Helvetica').fontSize(9);

                // Nombre del producto (truncado si es muy largo)
                const productName = item.name.length > 45 ? item.name.substring(0, 42) + '...' : item.name;
                doc.text(productName, COL_X[0] + 5, yPos + 8, { width: COL_WIDTHS[0] - 10 });

                // Cantidad
                doc.text(item.quantity.toString(), COL_X[1] + 5, yPos + 8, {
                    width: COL_WIDTHS[1] - 10,
                    align: 'right'
                });

                // Precio unitario
                doc.text(`${item.price.toFixed(2)}€`, COL_X[2] + 5, yPos + 8, {
                    width: COL_WIDTHS[2] - 10,
                    align: 'right'
                });

                // Total línea
                const lineTotal = item.price * item.quantity;
                doc.text(`${lineTotal.toFixed(2)}€`, COL_X[3] + 5, yPos + 8, {
                    width: COL_WIDTHS[3] - 10,
                    align: 'right'
                });

                yPos += ROW_HEIGHT;
            });

            // Línea final de tabla
            doc.moveTo(50, yPos)
               .lineTo(545, yPos)
               .strokeColor(COLORS.primary)
               .lineWidth(1)
               .stroke();

            // === TOTALES ===
            const hasDiscount = order.discountAmount > 0;
            const hasCoupon = hasDiscount && order.coupon && order.coupon.code;
            const totalsNeeded = 20 + 18 + (hasDiscount ? 18 + (hasCoupon ? 15 : 0) : 0) + 18 + 18 + 25 + 30;

            if (yPos + totalsNeeded > CONTENT_BOTTOM) {
                doc.addPage();
                drawContinuationHeader(doc, invoiceNumber, false);
                yPos = 95;
            }

            yPos += 20;
            const totalsX = 360;
            const valuesX = 455;

            // Subtotal
            doc.fontSize(10).fillColor(COLORS.text).font('Helvetica');
            doc.text('Subtotal:', totalsX, yPos);
            doc.text(`${order.itemsPrice.toFixed(2)}€`, valuesX, yPos, { align: 'right', width: 90 });
            yPos += 18;

            // Descuento (si aplica)
            if (order.discountAmount > 0) {
                doc.fillColor('#28a745');
                doc.text('Descuento:', totalsX, yPos);
                doc.text(`-${order.discountAmount.toFixed(2)}€`, valuesX, yPos, { align: 'right', width: 90 });
                yPos += 18;
                doc.fillColor(COLORS.text);

                // Cupón usado
                if (order.coupon && order.coupon.code) {
                    doc.fontSize(8).fillColor(COLORS.gray).font('Helvetica');
                    doc.text(`Cupón: ${order.coupon.code}`, totalsX, yPos);
                    yPos += 15;
                    doc.fontSize(10).fillColor(COLORS.text).font('Helvetica');
                }
            }

            // Envío
            doc.text('Gastos de envío:', totalsX, yPos);
            const shippingText = order.shippingPrice === 0 ? 'GRATIS' : `${order.shippingPrice.toFixed(2)}€`;
            doc.text(shippingText, valuesX, yPos, { align: 'right', width: 90 });
            yPos += 18;

            // Base imponible
            const taxIncluded = Number(order.pricingVersion) >= 2;
            const baseImponible = order.totalPrice - order.taxPrice;
            doc.text('Base imponible:', totalsX, yPos);
            doc.text(`${baseImponible.toFixed(2)}€`, valuesX, yPos, { align: 'right', width: 90 });
            yPos += 18;

            // IVA (en pedidos nuevos está incluido en los precios; en los antiguos se sumaba)
            doc.text(taxIncluded ? 'IVA (21% incluido):' : 'IVA (21%):', totalsX, yPos);
            doc.text(`${order.taxPrice.toFixed(2)}€`, valuesX, yPos, { align: 'right', width: 90 });
            yPos += 25;

            // Total final
            doc.rect(totalsX - 10, yPos - 5, 205, 30)
               .fillColor(COLORS.secondary)
               .fill();

            doc.fillColor(COLORS.primary)
               .fontSize(14)
               .font('Helvetica-Bold')
               .text('TOTAL:', totalsX, yPos + 3)
               .text(`${order.totalPrice.toFixed(2)}€`, valuesX, yPos + 3, { align: 'right', width: 90 });

            // Finalizar documento
            doc.end();

        } catch (error) {
            reject(error);
        }
    });
};

/**
 * Genera un documento de devolución
 * @param {Object} returnRequest - Solicitud de devolución
 * @returns {Promise<Buffer>} - Buffer del PDF generado
 */
const generateReturnLabel = (returnRequest) => {
    return new Promise((resolve, reject) => {
        try {
            const doc = new PDFDocument({ 
                size: 'A4', 
                margin: 50,
                info: {
                    Title: `Devolución ${returnRequest.returnNumber}`,
                    Author: COMPANY_INFO.name
                }
            });
            
            const buffers = [];
            doc.on('data', buffers.push.bind(buffers));
            doc.on('end', () => {
                const pdfBuffer = Buffer.concat(buffers);
                resolve(pdfBuffer);
            });
            doc.on('error', reject);

            // Cabecera
            doc.fontSize(20)
               .fillColor(COLORS.primary)
               .font('Helvetica-Bold')
               .text('ETIQUETA DE DEVOLUCIÓN', { align: 'center' });

            doc.moveDown();
            doc.fontSize(14)
               .fillColor(COLORS.secondary)
               .text(`Devolución: ${returnRequest.returnNumber}`, { align: 'center' });

            doc.moveDown(2);

            // Instrucciones
            doc.fontSize(11)
               .fillColor(COLORS.text)
               .font('Helvetica')
               .text('Por favor, sigue estos pasos para completar tu devolución:', { align: 'left' });

            doc.moveDown();
            doc.list([
                'Empaqueta los productos de forma segura en su embalaje original si es posible.',
                'Incluye este documento dentro del paquete.',
                'Lleva el paquete a cualquier oficina de correos.',
                'Guarda el resguardo de envío.',
                'Te notificaremos cuando recibamos los productos.'
            ], { bulletRadius: 3, indent: 20 });

            doc.moveDown(2);

            // Dirección de devolución
            doc.rect(50, doc.y, 495, 100)
               .fillColor(COLORS.lightGray)
               .fill();

            doc.fillColor(COLORS.primary)
               .fontSize(12)
               .font('Helvetica-Bold')
               .text('ENVIAR A:', 70, doc.y - 90);

            doc.fontSize(11)
               .font('Helvetica')
               .text('ElectroMartínez Demo - Devoluciones', 70, doc.y + 15)
               .text('Calle Ficticia 000 (dirección ficticia)', 70, doc.y + 5)
               .text('00000 Ciudad de Ejemplo', 70, doc.y + 5)
               .text('España (demostración)', 70, doc.y + 5);

            doc.moveDown(4);

            // Productos a devolver
            doc.fillColor(COLORS.primary)
               .fontSize(12)
               .font('Helvetica-Bold')
               .text('PRODUCTOS A DEVOLVER:');

            doc.moveDown();

            returnRequest.items.forEach(item => {
                doc.fontSize(10)
                   .font('Helvetica')
                   .fillColor(COLORS.text)
                   .text(`• ${item.name} (x${item.quantity})`, { indent: 20 });
            });

            doc.moveDown(2);

            // Código de barras simulado (rectángulo con número)
            const barcodeY = doc.y;
            doc.rect(150, barcodeY, 250, 60)
               .stroke();

            doc.fontSize(24)
               .fillColor(COLORS.primary)
               .font('Helvetica-Bold')
               .text(returnRequest.returnNumber, 150, barcodeY + 20, { 
                   width: 250, 
                   align: 'center' 
               });

            // Pie
            doc.fontSize(8)
               .fillColor(COLORS.gray)
               .font('Helvetica')
               .text(
                   `Fecha de solicitud: ${new Date(returnRequest.createdAt).toLocaleDateString('es-ES')} | ` +
                   `Pedido original: ${returnRequest.order?.orderNumber || 'N/A'} | Documento de demostración sin validez`,
                   50, 750,
                   { align: 'center', width: 495 }
               );

            doc.end();
        } catch (error) {
            reject(error);
        }
    });
};

module.exports = {
    generateInvoice,
    generateReturnLabel,
    COMPANY_INFO
};

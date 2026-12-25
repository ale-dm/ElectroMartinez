const Counter = require('../models/Counter');

// Reserva el siguiente número de factura de forma atómica en la base.
// El contador es por año: FAC-AAAA-000001, FAC-AAAA-000002...
const nextInvoiceNumber = async (now = new Date()) => {
    const year = now.getFullYear();
    const key = `invoice-${year}`;
    let counter = null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
            counter = await Counter.findOneAndUpdate(
                { _id: key },
                { $inc: { seq: 1 } },
                { new: true, upsert: true, setDefaultsOnInsert: true }
            );
            break;
        } catch (error) {
            // Si dos peticiones crean el contador a la vez, una recibe E11000; se reintenta.
            if (error && error.code === 11000) continue;
            throw error;
        }
    }

    if (!counter) {
        throw new Error('No se ha podido asignar el número de factura');
    }

    return `FAC-${year}-${String(counter.seq).padStart(6, '0')}`;
};

module.exports = {
    nextInvoiceNumber
};

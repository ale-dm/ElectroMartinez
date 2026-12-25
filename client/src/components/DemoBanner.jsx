import React from 'react';

const DemoBanner = () => (
    <div
        role='note'
        aria-label='Aviso de demostración'
        className='w-full bg-yellow-100 border-b-2 border-primary text-secondary'
    >
        <div className='max-w-7xl mx-auto px-3 py-2 text-center text-sm sm:text-base'>
            <strong>Demostración:</strong> esta web no vende ni cobra. No introduzcas datos reales.
        </div>
    </div>
);

export default DemoBanner;

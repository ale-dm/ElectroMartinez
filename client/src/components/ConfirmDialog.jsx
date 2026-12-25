import React, { useEffect, useId, useRef } from 'react';

const ConfirmDialog = ({ open, title, message, confirmLabel, onConfirm, onClose }) => {
    const dialogRef = useRef(null);
    const cancelRef = useRef(null);
    const confirmingRef = useRef(false);
    const titleId = useId();
    const messageId = useId();

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        if (open && !dialog.open) {
            confirmingRef.current = false;
            dialog.showModal();
            cancelRef.current?.focus();
        } else if (!open && dialog.open) {
            dialog.close();
        }
    }, [open]);

    const handleCancel = () => {
        if (confirmingRef.current) return;
        onClose();
    };

    const handleConfirm = () => {
        if (confirmingRef.current) return;
        confirmingRef.current = true;

        try {
            const result = onConfirm();
            if (result && typeof result.then === 'function') {
                result.catch((error) => console.error('Error al confirmar:', error));
            }
        } catch (error) {
            console.error('Error al confirmar:', error);
        }

        onClose();
    };

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby={titleId}
            aria-describedby={messageId}
            onCancel={(event) => {
                event.preventDefault();
                handleCancel();
            }}
            className='fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-lg bg-white p-5 sm:p-6 text-left text-secondary shadow-2xl backdrop:bg-black/50'
        >
            <h2 id={titleId} className='text-lg sm:text-xl font-bold text-secondary mb-2 break-words'>
                {title}
            </h2>
            <p id={messageId} className='text-sm sm:text-base text-gray-600 mb-6 break-words'>
                {message}
            </p>

            <div className='flex flex-col sm:flex-row sm:justify-end gap-3'>
                <button
                    ref={cancelRef}
                    type='button'
                    onClick={handleCancel}
                    autoFocus
                    className='w-full sm:w-auto bg-gray-200 hover:bg-gray-300 text-secondary font-bold py-3 px-5 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-secondary focus:ring-offset-2'
                >
                    Cancelar
                </button>
                <button
                    type='button'
                    onClick={handleConfirm}
                    className='w-full sm:w-auto bg-red-600 hover:bg-red-700 text-white font-bold py-3 px-5 rounded-lg transition-colors break-words focus:outline-none focus:ring-2 focus:ring-red-600 focus:ring-offset-2'
                >
                    {confirmLabel}
                </button>
            </div>
        </dialog>
    );
};

export default ConfirmDialog;

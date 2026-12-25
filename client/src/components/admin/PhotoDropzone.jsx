import React, { useEffect, useState } from 'react';
import { useDropzone } from 'react-dropzone';

const ACCEPTED_IMAGE_TYPES = {
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/png': ['.png'],
    'image/gif': ['.gif'],
    'image/webp': ['.webp']
};

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const EMPTY_FILES = [];
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const ALLOWED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp'];

const fileKey = (file) => `${file.name}-${file.size}-${file.lastModified}`;

const validateImageFile = (file) => {
    const type = (file.type || '').toLowerCase();
    const extension = (file.name || '').toLowerCase().split('.').pop();
    if (!ALLOWED_MIME_TYPES.includes(type) || !ALLOWED_EXTENSIONS.includes(extension)) {
        return { code: 'file-invalid-type', message: 'Solo se permiten imágenes JPG, PNG, GIF o WEBP.' };
    }
    return null;
};

const PhotoDropzone = ({
    files = EMPTY_FILES,
    onFilesChange,
    existingImages = [],
    onRemoveExisting,
    multiple = false,
    maxFiles = 1,
    disabled = false,
    objectFit = 'cover',
    hint
}) => {
    const filesList = Array.isArray(files) ? files : EMPTY_FILES;
    const [previews, setPreviews] = useState([]);
    const [error, setError] = useState('');

    useEffect(() => {
        const entries = filesList.map((file) => ({
            file,
            url: URL.createObjectURL(file)
        }));
        setPreviews(entries);

        return () => {
            entries.forEach(({ url }) => URL.revokeObjectURL(url));
        };
    }, [filesList]);

    const handleDrop = (acceptedFiles, fileRejections) => {
        const messages = [];
        fileRejections.forEach(({ errors }) => {
            errors.forEach((fileError) => {
                if (!messages.includes(fileError.message)) {
                    messages.push(fileError.message);
                }
            });
        });

        if (!multiple) {
            let incoming = acceptedFiles;
            if (incoming.length > 1) {
                incoming = incoming.slice(0, 1);
                messages.push('Solo se puede subir una imagen; se ha usado la primera.');
            }
            if (incoming.length > 0) {
                const nextFile = incoming[0];
                if (filesList.length === 1 && fileKey(filesList[0]) === fileKey(nextFile)) {
                    messages.push(`«${nextFile.name}» ya está seleccionada.`);
                } else {
                    onFilesChange?.([nextFile]);
                }
            }
            setError([...new Set(messages)].join(' '));
            return;
        }

        const remaining = Math.max(0, maxFiles - filesList.length);
        const seenKeys = new Set(filesList.map(fileKey));
        const uniqueFiles = [];
        let duplicates = 0;

        acceptedFiles.forEach((file) => {
            const key = fileKey(file);
            if (seenKeys.has(key)) {
                duplicates += 1;
                return;
            }
            seenKeys.add(key);
            uniqueFiles.push(file);
        });

        if (duplicates === 1) {
            messages.push('Esa imagen ya está seleccionada.');
        } else if (duplicates > 1) {
            messages.push('Algunas imágenes ya estaban seleccionadas.');
        }

        let filesToAdd = uniqueFiles;
        if (filesToAdd.length > remaining) {
            filesToAdd = filesToAdd.slice(0, remaining);
            if (remaining === 0) {
                messages.push(`Ya has seleccionado el máximo de ${maxFiles} imágenes.`);
            } else {
                messages.push(`Solo puedes añadir ${remaining} ${remaining === 1 ? 'imagen' : 'imágenes'} más (máximo ${maxFiles}).`);
            }
        }

        if (filesToAdd.length > 0) {
            onFilesChange?.([...filesList, ...filesToAdd]);
        }
        setError([...new Set(messages)].join(' '));
    };

    const rejectionMessage = (fileError) => {
        switch (fileError.code) {
            case 'file-invalid-type':
                return 'Solo se permiten imágenes JPG, PNG, GIF o WEBP.';
            case 'file-too-large':
                return 'Cada imagen puede ocupar como máximo 5 MB.';
            case 'too-many-files':
                return multiple ? `Máximo ${maxFiles} imágenes por guardado.` : 'Solo se puede subir una imagen.';
            default:
                return 'No se pudo añadir el archivo.';
        }
    };

    const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
        accept: ACCEPTED_IMAGE_TYPES,
        multiple,
        maxFiles: multiple ? maxFiles : 0,
        maxSize: MAX_IMAGE_SIZE,
        disabled,
        noClick: true,
        noKeyboard: true,
        validator: validateImageFile,
        onDrop: handleDrop,
        getErrorMessage: rejectionMessage
    });

    const removeSelected = (index) => {
        setError('');
        onFilesChange?.(filesList.filter((_, fileIndex) => fileIndex !== index));
    };

    const removeExisting = (image) => {
        setError('');
        onRemoveExisting?.(image.id, image);
    };

    const showExisting = existingImages.length > 0 && (multiple || previews.length === 0);
    const visibleSelected = multiple ? previews : previews.slice(0, 1);
    const previewHeight = multiple ? 'h-32' : 'h-48';
    const fitClass = objectFit === 'contain' ? 'object-contain bg-gray-50' : 'object-cover';

    return (
        <div className='space-y-3 min-w-0'>
            {showExisting && (
                <div>
                    {multiple && (
                        <p className='text-sm text-gray-600 mb-2'>Imágenes actuales:</p>
                    )}
                    <div className={multiple ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3' : 'grid grid-cols-1'}>
                        {existingImages.map((image) => (
                            <div key={image.id || image.url} className='relative min-w-0'>
                                <img
                                    src={image.url}
                                    alt={image.alt || 'Imagen actual'}
                                    className={`w-full ${previewHeight} ${fitClass} rounded-lg border-2 border-gray-300`}
                                />
                                {onRemoveExisting && (
                                    <button
                                        type='button'
                                        onClick={() => removeExisting(image)}
                                        aria-label={`Quitar ${image.alt || 'imagen actual'}`}
                                        title='Quitar imagen'
                                        className='absolute top-2 right-2 bg-red-500 hover:bg-red-600 text-white rounded-full p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center shadow transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2'
                                    >
                                        <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>close</span>
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {visibleSelected.length > 0 && (
                <div>
                    <p className='text-sm text-gray-600 mb-2'>
                        {multiple ? 'Nuevas imágenes a subir:' : 'Imagen seleccionada:'}
                    </p>
                    <div className={multiple ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3' : 'grid grid-cols-1'}>
                        {visibleSelected.map((preview, index) => (
                            <div key={`${fileKey(preview.file)}-${index}`} className='relative min-w-0'>
                                <img
                                    src={preview.url}
                                    alt={`Vista previa de ${preview.file.name}`}
                                    className={`w-full ${previewHeight} ${fitClass} rounded-lg border-2 border-green-300`}
                                />
                                <button
                                    type='button'
                                    onClick={() => removeSelected(index)}
                                    aria-label={`Quitar ${preview.file.name}`}
                                    title='Quitar imagen'
                                    className='absolute top-2 right-2 bg-red-500 hover:bg-red-600 text-white rounded-full p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center shadow transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2'
                                >
                                    <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>close</span>
                                </button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <div
                {...getRootProps({
                    className: `border-2 border-dashed rounded-lg p-4 sm:p-6 text-center transition-colors min-w-0 ${
                        isDragActive ? 'border-primary bg-yellow-50' : 'border-gray-300'
                    } ${disabled ? 'opacity-60' : ''}`
                })}
            >
                <input
                    {...getInputProps({
                        'aria-label': multiple ? 'Elegir imágenes para subir' : 'Elegir imagen para subir'
                    })}
                />
                <span className='material-symbols-outlined text-gray-400' style={{ fontSize: '40px' }}>
                    add_photo_alternate
                </span>
                <p className='mt-2 text-sm text-gray-600 break-words'>
                    {isDragActive
                        ? 'Suelta aquí para añadir'
                        : (multiple
                            ? 'Arrastra una o varias imágenes aquí'
                            : 'Arrastra una imagen aquí')}
                </p>
                <button
                    type='button'
                    onClick={open}
                    disabled={disabled}
                    className='mt-3 px-4 py-2 bg-primary hover:bg-yellow-600 text-white rounded-lg transition-colors min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2'
                >
                    Elegir {multiple ? 'imágenes' : 'imagen'}
                </button>
                <p className='mt-2 text-xs sm:text-sm text-gray-500 break-words'>
                    {hint || `Formatos: JPG, PNG, GIF o WEBP. Máximo 5 MB por imagen.${multiple ? ` Hasta ${maxFiles} imágenes por guardado.` : ''}`}
                </p>
            </div>

            {error && (
                <p role='alert' className='text-sm text-red-600 break-words'>
                    {error}
                </p>
            )}
        </div>
    );
};

export default PhotoDropzone;

import React, { useEffect, useId, useRef, useState } from 'react';
import {
    flexRender,
    getCoreRowModel,
    getFilteredRowModel,
    getPaginationRowModel,
    getSortedRowModel,
    useReactTable
} from '@tanstack/react-table';

const normalizeText = (value) =>
    String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

export const sortingFns = {
    text: (rowA, rowB, columnId) =>
        String(rowA.getValue(columnId) ?? '').localeCompare(
            String(rowB.getValue(columnId) ?? ''),
            'es',
            { sensitivity: 'base', numeric: true }
        ),
    number: (rowA, rowB, columnId) => {
        const a = rowA.getValue(columnId);
        const b = rowB.getValue(columnId);
        const aMissing = a === null || a === undefined || Number.isNaN(a);
        const bMissing = b === null || b === undefined || Number.isNaN(b);
        if (aMissing && bMissing) return 0;
        if (aMissing) return 1;
        if (bMissing) return -1;
        return a - b;
    }
};

const defaultPageSize = 10;
const pageSizeOptions = [10, 25, 50];

const AdminTable = ({
    data,
    columns,
    getSearchText = () => '',
    searchPlaceholder = 'Buscar...',
    itemLabel = 'registros',
    totalCount,
    initialSorting = [],
    hiddenColumnIds = [],
    emptyMessage = 'No hay datos para mostrar',
    emptySearchMessage = 'No hay resultados para la búsqueda',
    emptyFilteredMessage,
    emptyIcon,
    emptyAction,
    error = false,
    errorMessage = 'No se pudieron cargar los datos.',
    onRetry,
    loading = false,
    loadingText = 'Cargando...',
    filters = null,
    toolbarActions = null,
    resetKey,
    resetSearchKey
}) => {
    const safeData = Array.isArray(data) ? data : [];
    const [sorting, setSorting] = useState(initialSorting);
    const [globalFilter, setGlobalFilter] = useState('');
    const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: defaultPageSize });
    const [columnVisibility, setColumnVisibility] = useState(() =>
        hiddenColumnIds.reduce((acc, id) => ({ ...acc, [id]: false }), {})
    );
    const lastResetKeyRef = useRef(resetKey);
    const lastResetSearchKeyRef = useRef(resetSearchKey);
    const searchId = useId();
    const pageSizeId = useId();

    const table = useReactTable({
        data: safeData,
        columns,
        state: { sorting, globalFilter, pagination, columnVisibility },
        onSortingChange: (updater) => {
            setSorting(updater);
            setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
        },
        onPaginationChange: setPagination,
        onColumnVisibilityChange: setColumnVisibility,
        globalFilterFn: (row, _columnId, filterValue) => {
            const term = normalizeText(filterValue).trim();
            if (!term) return true;
            return normalizeText(getSearchText(row.original)).includes(term);
        },
        getRowId: (row, index) => String(row?._id ?? row?.id ?? index),
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
        getFilteredRowModel: getFilteredRowModel(),
        getPaginationRowModel: getPaginationRowModel(),
        autoResetPageIndex: false,
        enableSortingRemoval: false
    });

    const rawPageCount = table.getPageCount();
    const pageCount = Math.max(1, rawPageCount);
    const pageIndex = Math.min(pagination.pageIndex, pageCount - 1);

    useEffect(() => {
        if (rawPageCount > 0 && pagination.pageIndex > rawPageCount - 1) {
            setPagination((prev) => ({ ...prev, pageIndex: rawPageCount - 1 }));
        } else if (rawPageCount === 0 && pagination.pageIndex !== 0) {
            setPagination((prev) => ({ ...prev, pageIndex: 0 }));
        }
    }, [rawPageCount, pagination.pageIndex]);

    useEffect(() => {
        if (lastResetKeyRef.current !== resetKey) {
            lastResetKeyRef.current = resetKey;
            setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
        }
    }, [resetKey]);

    useEffect(() => {
        if (lastResetSearchKeyRef.current !== resetSearchKey) {
            lastResetSearchKeyRef.current = resetSearchKey;
            setGlobalFilter('');
            setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
        }
    }, [resetSearchKey]);

    if (loading) {
        return (
            <div className='text-center py-16' role='status'>
                <span className='material-symbols-outlined animate-spin text-primary' style={{ fontSize: '48px' }}>
                    progress_activity
                </span>
                <p className='text-gray-600 mt-3'>{loadingText}</p>
            </div>
        );
    }

    if (error) {
        return (
            <div className='border border-red-200 bg-red-50 rounded-lg p-6 text-center' role='alert'>
                <p className='text-red-700'>{errorMessage}</p>
                {onRetry && (
                    <button
                        type='button'
                        onClick={onRetry}
                        className='mt-4 px-4 py-2 bg-secondary hover:bg-dark text-white rounded-lg transition-colors min-h-[44px]'
                    >
                        Reintentar
                    </button>
                )}
            </div>
        );
    }

    const filteredCount = table.getPrePaginationRowModel().rows.length;
    const total = typeof totalCount === 'number' ? totalCount : safeData.length;
    const hasSearch = String(globalFilter ?? '').trim().length > 0;
    const noRecords = total === 0;
    const emptyText = hasSearch
        ? emptySearchMessage
        : noRecords
            ? emptyMessage
            : (emptyFilteredMessage || emptySearchMessage);
    const showEmptyAction = !hasSearch && noRecords && emptyAction;
    const rows = table.getRowModel().rows;
    const visibleColumns = table.getVisibleLeafColumns();
    const columnCount = Math.max(visibleColumns.length, 1);
    const from = filteredCount === 0 ? 0 : pageIndex * pagination.pageSize + 1;
    const to = Math.min((pageIndex + 1) * pagination.pageSize, filteredCount);

    const handleSearchChange = (value) => {
        setGlobalFilter(value);
        setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
    };

    const columnClass = (column, extra = '') => {
        const isActions = column.columnDef.meta?.isActions;
        return [
            'py-3 text-left font-medium uppercase',
            isActions
                ? 'px-2 sm:px-6 text-xs sm:text-sm tracking-normal sm:tracking-wider sticky right-0 bg-secondary z-10 shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.25)]'
                : 'px-4 sm:px-6 text-sm tracking-wider',
            extra
        ].filter(Boolean).join(' ');
    };

    const cellClass = (cell, extra = '') => {
        const isActions = cell.column.columnDef.meta?.isActions;
        return [
            'py-4',
            isActions
                ? 'px-2 sm:px-6 sticky right-0 bg-white group-hover:bg-gray-50 z-10 shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.15)]'
                : 'px-4 sm:px-6',
            extra
        ].filter(Boolean).join(' ');
    };

    return (
        <div>
            <div className='mb-6'>
                <label htmlFor={searchId} className='sr-only'>
                    Buscar
                </label>
                <div className='relative'>
                    <input
                        id={searchId}
                        type='text'
                        value={globalFilter}
                        onChange={(e) => handleSearchChange(e.target.value)}
                        placeholder={searchPlaceholder}
                        className='w-full px-4 py-2 pr-10 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary'
                    />
                    {hasSearch && (
                        <button
                            type='button'
                            onClick={() => handleSearchChange('')}
                            aria-label='Limpiar búsqueda'
                            title='Limpiar búsqueda'
                            className='absolute right-1 top-1/2 -translate-y-1/2 p-2 text-gray-500 hover:text-gray-700 min-w-[40px] min-h-[40px] flex items-center justify-center'
                        >
                            <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>
                                close
                            </span>
                        </button>
                    )}
                </div>
            </div>

            {filters && <div className='mb-4'>{filters}</div>}

            <div className='flex flex-wrap justify-between items-center gap-3 mb-4'>
                <p className='text-sm text-gray-600'>
                    Mostrando {filteredCount} de {total} {itemLabel}
                </p>
                {toolbarActions}
            </div>

            <div className='overflow-x-auto'>
                <table className='min-w-full'>
                    <thead className='bg-secondary text-white'>
                        {table.getHeaderGroups().map((headerGroup) => (
                            <tr key={headerGroup.id}>
                                {headerGroup.headers.map((header) => {
                                    const sorted = header.column.getIsSorted();
                                    const canSort = header.column.getCanSort();
                                    const isActions = header.column.columnDef.meta?.isActions;
                                    const label = typeof header.column.columnDef.header === 'string'
                                        ? header.column.columnDef.header
                                        : header.column.id;
                                    return (
                                        <th
                                            key={header.id}
                                            scope='col'
                                            className={columnClass(header.column, 'whitespace-nowrap')}
                                            aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                                        >
                                            {header.isPlaceholder ? null : canSort ? (
                                                <button
                                                    type='button'
                                                    onClick={header.column.getToggleSortingHandler()}
                                                    className='w-auto sm:w-full flex items-center gap-1 text-left uppercase tracking-wider hover:text-primary transition-colors'
                                                    title={`Ordenar por ${label}`}
                                                >
                                                    <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                                                    <span
                                                        className={`material-symbols-outlined ${sorted ? 'text-primary' : 'text-gray-400'}`}
                                                        style={{ fontSize: '18px' }}
                                                        aria-hidden='true'
                                                    >
                                                        {sorted === 'asc'
                                                            ? 'arrow_upward'
                                                            : sorted === 'desc'
                                                                ? 'arrow_downward'
                                                                : 'unfold_more'}
                                                    </span>
                                                </button>
                                            ) : isActions ? (
                                                <>
                                                    <span className='material-symbols-outlined sm:hidden' style={{ fontSize: '18px' }} aria-hidden='true'>
                                                        more_horiz
                                                    </span>
                                                    <span className='hidden sm:inline'>{label}</span>
                                                    <span className='sr-only sm:hidden'>{label}</span>
                                                </>
                                            ) : (
                                                flexRender(header.column.columnDef.header, header.getContext())
                                            )}
                                        </th>
                                    );
                                })}
                            </tr>
                        ))}
                    </thead>
                    <tbody className='divide-y divide-gray-200'>
                        {rows.length === 0 ? (
                            <tr>
                                <td colSpan={columnCount} className='px-6 py-12 text-center text-gray-500'>
                                    <div className='flex flex-col items-center gap-2'>
                                        {emptyIcon && (
                                            <span className='material-symbols-outlined text-gray-400' style={{ fontSize: '64px' }}>
                                                {emptyIcon}
                                            </span>
                                        )}
                                        <p className='text-lg text-gray-600'>{emptyText}</p>
                                        {showEmptyAction}
                                    </div>
                                </td>
                            </tr>
                        ) : (
                            rows.map((row) => (
                                <tr key={row.id} className='group hover:bg-gray-50'>
                                    {row.getVisibleCells().map((cell) => (
                                        <td key={cell.id} className={cellClass(cell)}>
                                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                        </td>
                                    ))}
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            <div className='flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mt-4 text-sm text-gray-600'>
                <div className='flex items-center gap-2'>
                    <label htmlFor={pageSizeId}>Filas por página</label>
                    <select
                        id={pageSizeId}
                        value={pagination.pageSize}
                        onChange={(e) => {
                            const size = Number(e.target.value);
                            setPagination({ pageIndex: 0, pageSize: size });
                        }}
                        className='px-2 py-1 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                    >
                        {pageSizeOptions.map((size) => (
                            <option key={size} value={size}>{size}</option>
                        ))}
                    </select>
                </div>
                <div className='flex items-center justify-between sm:justify-end gap-3'>
                    <span>
                        {filteredCount === 0 ? '0 resultados' : `${from}–${to} de ${filteredCount}`}
                    </span>
                    <div className='flex items-center gap-2'>
                        <button
                            type='button'
                            onClick={() => table.previousPage()}
                            disabled={pageIndex === 0}
                            aria-label='Página anterior'
                            className='p-2 border border-gray-300 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-100 min-w-[44px] min-h-[44px] flex items-center justify-center'
                        >
                            <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>
                                chevron_left
                            </span>
                        </button>
                        <span className='whitespace-nowrap'>
                            Página {pageIndex + 1} de {pageCount}
                        </span>
                        <button
                            type='button'
                            onClick={() => table.nextPage()}
                            disabled={pageIndex >= pageCount - 1}
                            aria-label='Página siguiente'
                            className='p-2 border border-gray-300 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-100 min-w-[44px] min-h-[44px] flex items-center justify-center'
                        >
                            <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>
                                chevron_right
                            </span>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default AdminTable;

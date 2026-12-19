"use client";

import { useEffect, useState } from "react";

import { keepPreviousData, useQuery, type QueryKey } from "@tanstack/react-query";

interface PaginatedData {
  pagination: { total: number };
}

interface UseHistoryPaginationOptions<TData extends PaginatedData> {
  defaultPageSize?: number;
  keepPrevious?: boolean;
  queryFn: (query: { limit: number; offset: number }) => Promise<TData>;
  queryKey: (query: { limit: number; offset: number }) => QueryKey;
  refetchInterval?: (data: TData | undefined) => number | false;
}

export function useHistoryPagination<TData extends PaginatedData>({
  defaultPageSize = 20,
  keepPrevious = true,
  queryFn,
  queryKey,
  refetchInterval,
}: UseHistoryPaginationOptions<TData>) {
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const pageQuery = { limit: pageSize, offset: (currentPage - 1) * pageSize };

  const query = useQuery({
    queryKey: queryKey(pageQuery),
    queryFn: () => queryFn(pageQuery),
    placeholderData: keepPrevious ? keepPreviousData : undefined,
    refetchInterval: refetchInterval ? (state) => refetchInterval(state.state.data) : undefined,
  });

  const totalCount = query.data?.pagination.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const resolvedTotalPages = !query.isPlaceholderData && !query.isFetching && !query.isError && query.data
    ? totalPages
    : undefined;

  useEffect(() => {
    if (resolvedTotalPages === undefined || currentPage <= resolvedTotalPages) return;
    const timer = setTimeout(() => setCurrentPage(resolvedTotalPages), 0);
    return () => clearTimeout(timer);
  }, [currentPage, resolvedTotalPages]);

  const showPagination = totalCount > 0 && (totalPages > 1 || totalCount > 10 || pageSize !== defaultPageSize);
  const paginationProps = {
    currentPage: Math.min(currentPage, totalPages),
    totalPages,
    totalCount,
    pageSize,
    isFetching: query.isFetching,
    onPageChange: setCurrentPage,
    onPageSizeChange: (size: number) => {
      setPageSize(size);
      setCurrentPage(1);
    },
  };

  return { ...query, currentPage, setCurrentPage, totalCount, showPagination, paginationProps };
}
